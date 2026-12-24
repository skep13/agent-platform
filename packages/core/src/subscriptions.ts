import { StringDecoder } from "node:string_decoder";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, win32 } from "node:path";
import type { SubscriptionUsage } from "@agent-platform/registry";
import { commandProcessor, delegateEnv, findOnPath, resolveLaunch, type Launch } from "./delegates.js";
import { containerName, removeContainer, runArgs, startRuntime, type JobContainer } from "./containers.js";
import { watchGitFilesDuring } from "./git-hardening.js";
import { commandsNeedShield, holdsAStore, jail, jailAvailable, jailName, NO_JAIL, NO_SHIELD, storeListProblem } from "./jail.js";
import { endWorkerProcesses, WORKER_MARK } from "./process-tree.js";
import { replaceFile } from "./replace-file.js";
import { noteUnshielded } from "./running.js";
import { SUBSCRIPTION_IDS, TASK_PLACEHOLDER, type SubscriptionConfig, type SubscriptionId } from "./subscription-config.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SWITCH_POLL_MS = 25;
const CLOCK_SKEW_MS = 5 * 60_000;
/** Files a repository could plant to change a CLI's permissions, hooks, plugins or MCP servers. */
const PROJECT_CONFIG_FOLDERS: Record<SubscriptionId, string[]> = { "claude-code": [], "codex-cli": [".codex"], opencode: ["opencode.json", "opencode.jsonc", ".opencode"], artycode: [".arty"] };
const ROUTES_ADDED_LATER: readonly SubscriptionId[] = ["opencode", "artycode"];
/** opencode reads its settings from every folder above the one it starts in, up to the top of the disk. */
const READS_FOLDERS_ABOVE = new Set<SubscriptionId>(["opencode"]);
const READS_LEADING_MARKS_AS_COMMANDS = new Set<SubscriptionId>(["artycode"]);
const RETRIES_WITHOUT_NETWORK = new Set<SubscriptionId>(["opencode"]);
const untilTheCoreExits = (): Promise<never> => new Promise(() => undefined);
const LEADING_MARK = /^[/!#?=]/;
const LONGEST_WINDOWS_COMMAND_LINE = 28_000;
const LONGEST_ARGUMENT_BYTES = 128 * 1024 - 1;
const NO_SANDBOX_HERE = "This route cannot run here: this machine has no sandbox and the route's allowUnsandboxed setting is off";
const RUNTIME_CONNECTION_ENV = ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY", "CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINERS_CONF", "XDG_RUNTIME_DIR"];

export type { SubscriptionUsage };

export interface SubscriptionRunOptions {
  root: string;
  signal: AbortSignal;
  container?: JobContainer;
  jailAvailable?: () => boolean;
  onStarted?: (usage: SubscriptionUsage, isolation: "container" | "jail" | "unsandboxed") => void;
}

export class SubscriptionRefusedError extends Error {}

const SUBSCRIPTION_MODEL_PREFIX = "subscription/";

export function subscriptionId(model: string): SubscriptionId | undefined {
  return SUBSCRIPTION_IDS.find((id) => model === `${SUBSCRIPTION_MODEL_PREFIX}${id}`);
}

export function namesSubscription(model: string): boolean {
  return model.startsWith(SUBSCRIPTION_MODEL_PREFIX);
}

function containerRuntimeEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env = delegateEnv(source);
  for (const key of RUNTIME_CONNECTION_ENV) if (source[key]) env[key] = source[key]!;
  return env;
}

export function hostLaunch(command: string, args: string[], env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform, comspec: string = commandProcessor(env)): Launch {
  const located = isAbsolute(command) ? command : findOnPath(command, env.PATH ?? "", platform, env.PATHEXT);
  if (!located || !isAbsolute(located)) throw new SubscriptionRefusedError(`The subscription CLI "${command}" is not installed on this machine's PATH`);
  return resolveLaunch(located, args, platform, comspec);
}

function killTree(child: ChildProcess, env: NodeJS.ProcessEnv, mark: string | undefined): Promise<void> {
  const pid = child.pid;
  if (!pid) return Promise.resolve();
  if (process.platform === "win32") {
    const taskkill = win32.join(env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    return new Promise((resolve, reject) => execFile(taskkill, ["/pid", String(pid), "/T", "/F"], { env, windowsHide: true, timeout: 5000 }, (error) => {
      if (error && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        reject(new Error("Could not stop the subscription process tree"));
      } else resolve();
    }));
  }
  try {
    endWorkerProcesses({ leader: pid, leaderExited: child.exitCode !== null || child.signalCode !== null, mark });
  } catch (error) {
    return Promise.reject(error);
  }
  return Promise.resolve();
}

function emptyRuns(): Record<SubscriptionId, number[]> {
  return { "claude-code": [], "codex-cli": [], opencode: [], artycode: [] };
}

function plantedProjectConfig(id: SubscriptionId, root: string): string | undefined {
  return PROJECT_CONFIG_FOLDERS[id].find((name) => lstatSync(join(root, name), { throwIfNoEntry: false }) !== undefined);
}

/** Settings planted above the worktree. The home folder is passed over: what is there is the owner's own. */
function configAbove(id: SubscriptionId, root: string): string | undefined {
  if (!READS_FOLDERS_ABOVE.has(id)) return undefined;
  const home = realpathSync.native(homedir());
  let folder = realpathSync.native(root);
  while (dirname(folder) !== folder) {
    folder = dirname(folder);
    const name = folder === home ? undefined : plantedProjectConfig(id, folder);
    if (name) return join(folder, name);
  }
  return undefined;
}

function refuseUnpassableArguments(args: string[], platform: NodeJS.Platform = process.platform): void {
  if (args.some((arg) => arg.includes("\0"))) throw new SubscriptionRefusedError("The task holds a NUL character, which cannot be passed to a CLI");
  const tooLong = platform === "win32" ? args.reduce((sum, arg) => sum + JSON.stringify(arg).length + 1, 0) > LONGEST_WINDOWS_COMMAND_LINE : args.some((arg) => Buffer.byteLength(arg) > LONGEST_ARGUMENT_BYTES);
  if (tooLong) throw new SubscriptionRefusedError("The task is too long to pass to this CLI as an argument");
}

function asPlainRequest(id: SubscriptionId, instruction: string): string {
  return READS_LEADING_MARKS_AS_COMMANDS.has(id) && LEADING_MARK.test(instruction) ? ` ${instruction}` : instruction;
}

function refuseEndlessRetries(id: SubscriptionId, place: string, remedy: string): void {
  if (RETRIES_WITHOUT_NETWORK.has(id)) throw new SubscriptionRefusedError(`opencode cannot reach a model from ${place}, which has no network, and would keep trying until the time limit, so it was not started. Choose another worker for this job, or ${remedy}`);
}

function launchOrRefuse(command: string, args: string[], env: NodeJS.ProcessEnv): Launch {
  try {
    return hostLaunch(command, args, env);
  } catch (error) {
    throw error instanceof SubscriptionRefusedError ? error : new SubscriptionRefusedError(error instanceof Error ? error.message : String(error));
  }
}

export class SubscriptionWorkers {
  private runs = emptyRuns();
  private active = new Map<SubscriptionId, Set<AbortController>>();
  private file: string;
  private underway = new Set<Promise<string>>();
  private ending = false;
  readonly ledgerProblem: string | null = null;
  private entryProblems: Partial<Record<SubscriptionId, string>> = {};

  constructor(readonly settings: SubscriptionConfig, dataDir: string, private now: () => number = Date.now, private hasJail: () => boolean = jailAvailable, private unknownProblems: string[] = []) {
    this.file = join(dataDir, "subscription-usage.json");
    try {
      this.runs = this.readLedger();
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      this.ledgerProblem = `Subscription workers are off: the usage file ${this.file} cannot be used (${cause}). Check it, or delete it to reset the run counts, then restart.`;
    }
  }

  private readLedger(): Record<SubscriptionId, number[]> {
    const runs = emptyRuns();
    if (!existsSync(this.file)) return runs;
    const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it is not a map of runs");
    const latest = this.now() + CLOCK_SKEW_MS;
    const predatesLaterRoutes = ROUTES_ADDED_LATER.every((id) => !(id in parsed));
    for (const id of SUBSCRIPTION_IDS) {
      const entries = (parsed as Record<string, unknown>)[id];
      const mayBeMissing = predatesLaterRoutes && ROUTES_ADDED_LATER.includes(id);
      if (entries === undefined && !mayBeMissing) throw new Error(`its ${id} runs are missing`);
      if (entries === undefined) continue; // a route added since the file was written has no runs yet
      if (!Array.isArray(entries) || entries.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new Error(`its ${id} runs are not a list of times`);
      if (entries.some((at: number) => at > latest)) throw new Error(`its ${id} runs include a time in the future`);
      runs[id] = entries;
    }
    return runs;
  }

  setEnabled(id: SubscriptionId, enabled: boolean): void {
    this.settings[id].enabled = enabled;
    if (!enabled) this.abortRuns(id);
  }

  switchTo(next: SubscriptionConfig, unknownProblems: string[]): void {
    this.unknownProblems = unknownProblems;
    for (const id of SUBSCRIPTION_IDS) {
      this.entryProblems[id] = next[id].problem;
      this.setEnabled(id, next[id].enabled);
      if (next[id].problem) this.abortRuns(id);
    }
  }

  problems(): string[] {
    const ofWorkers = SUBSCRIPTION_IDS.filter((id) => this.settings[id].enabled).map((id) => this.problemOf(id));
    return [...ofWorkers.filter((problem) => problem !== undefined), ...this.unknownProblems];
  }

  private problemOf(id: SubscriptionId): string | undefined {
    return this.entryProblems[id] ?? this.settings[id].problem;
  }

  private abortRuns(id: SubscriptionId): void {
    for (const controller of this.active.get(id) ?? []) controller.abort();
  }

  status(id: SubscriptionId): SubscriptionUsage {
    const settings = this.settings[id];
    const now = this.now();
    const day = this.runs[id].filter((at) => at > now - DAY_MS).sort((a, b) => a - b);
    const hour = day.filter((at) => at > now - HOUR_MS);
    const hourly = hour.length >= settings.runsPerHour;
    const daily = day.length >= settings.runsPerDay;
    const waits = [
      ...(hourly ? [Math.max(...hour.slice(0, hour.length - settings.runsPerHour + 1)) + HOUR_MS] : []),
      ...(daily ? [Math.max(...day.slice(0, day.length - settings.runsPerDay + 1)) + DAY_MS] : []),
    ];
    const resetsAt = waits.length ? new Date(Math.max(...waits)).toISOString() : null;
    const canLaunch = this.hasJail() || (settings.allowUnsandboxed && !commandsNeedShield());
    const reason = this.ledgerProblem ?? storeListProblem() ?? (!settings.enabled ? "Subscription worker is disabled" : this.problemOf(id) ?? (!canLaunch ? (commandsNeedShield() ? NO_SHIELD : NO_SANDBOX_HERE) : hourly || daily ? `Subscription ${hourly ? "hourly" : "daily"} run limit reached; next capacity at ${resetsAt}` : null));
    return { enabled: settings.enabled, available: reason === null, hour: hour.length, day: day.length, runsPerHour: settings.runsPerHour, runsPerDay: settings.runsPerDay, maxRunTimeMs: settings.maxRunTimeMs, resetsAt, reason };
  }

  private charge(id: SubscriptionId): void {
    const status = this.status(id);
    if (!status.available) throw new SubscriptionRefusedError(status.reason!);
    const now = this.now();
    const next = Object.fromEntries(SUBSCRIPTION_IDS.map((key) => [key, [...this.runs[key].filter((at) => at > now - DAY_MS), ...(key === id ? [now] : [])]])) as Record<SubscriptionId, number[]>;
    mkdirSync(join(this.file, ".."), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    replaceFile(temporary, this.file);
    this.runs = next;
  }

  async endAll(limitMs: number): Promise<boolean> {
    this.ending = true;
    for (const id of SUBSCRIPTION_IDS) this.abortRuns(id);
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), limitMs); });
    const ended = Promise.allSettled(this.underway).then(() => true);
    return Promise.race([ended, limit]).finally(() => clearTimeout(timer));
  }

  async run(id: SubscriptionId, instruction: string, options: SubscriptionRunOptions): Promise<string> {
    if (this.ending) return untilTheCoreExits();
    const work = this.launch(id, instruction, options);
    this.underway.add(work);
    try {
      return await work;
    } finally {
      this.underway.delete(work);
      if (this.ending) await untilTheCoreExits();
    }
  }

  private async launch(id: SubscriptionId, instruction: string, options: SubscriptionRunOptions): Promise<string> {
    if (options.signal.aborted) throw new Error("Subscription worker stopped");
    const status = this.status(id);
    if (!status.available) throw new SubscriptionRefusedError(status.reason!);
    const settings = this.settings[id];
    const planted = plantedProjectConfig(id, options.root);
    if (planted) throw new SubscriptionRefusedError(`The worktree has its own ${planted}, which could change the CLI's sandbox, approvals, hooks or MCP servers, so ${settings.routeLabel} was not started`);
    const above = options.container ? undefined : configAbove(id, options.root);
    if (above) throw new SubscriptionRefusedError(`${above} is in a folder above the worktree and could change the CLI's sandbox, approvals, plugins or MCP servers, so ${settings.routeLabel} was not started`);
    const taskOnStdin = !settings.args.some((arg) => arg.includes(TASK_PLACEHOLDER));
    let env: NodeJS.ProcessEnv = delegateEnv(process.env);
    const request = asPlainRequest(id, instruction);
    const args = settings.args.map((arg) => arg.split(TASK_PLACEHOLDER).join(request));
    refuseUnpassableArguments(args);
    let command = settings.command;
    let launchArgs = args;
    let windowsVerbatimArguments = false;
    let isolation: "container" | "jail" | "unsandboxed";
    let done: (() => void) | undefined;
    let container: { job: JobContainer; name: string } | undefined;
    if (options.container) {
      isolation = "container";
      const job = options.container;
      if (!job.settings.network) refuseEndlessRetries(id, "a task container", "set tasks.container.network to true, which goes for the containers of all jobs");
      const name = containerName(job.taskId);
      const start = startRuntime(job.runtime.command, runArgs(job, realpathSync(options.root), name, [settings.command, ...args], taskOnStdin), containerRuntimeEnv(process.env));
      command = start.file;
      launchArgs = start.args;
      env = start.env;
      const watch = watchGitFilesDuring(options.root);
      done = () => {
        watch.finish();
        start.done();
      };
      container = { job, name };
    } else {
      const launch = launchOrRefuse(command, args, env);
      command = launch.command;
      launchArgs = launch.args;
      windowsVerbatimArguments = launch.windowsVerbatimArguments;
      if ((options.jailAvailable ?? jailAvailable)()) {
        refuseEndlessRetries(id, jailName(), `set subscriptions.${id}.enabled to false on this machine`);
        isolation = "jail";
        const jailed = jail(command, launchArgs, options.root, { readable: [command] });
        command = jailed.file;
        launchArgs = jailed.args;
        Object.assign(env, jailed.env);
        done = jailed.done;
      } else if (commandsNeedShield()) throw new SubscriptionRefusedError(NO_SHIELD);
      else if (settings.allowUnsandboxed) {
        isolation = "unsandboxed";
        done = watchGitFilesDuring(options.root).finish;
      } else throw new SubscriptionRefusedError(NO_JAIL);
    }
    const mark = container ? undefined : randomUUID();
    if (mark) env[WORKER_MARK] = mark;
    const canReachAStore = !commandsNeedShield() && (isolation === "unsandboxed" || holdsAStore(options.root));
    const controller = new AbortController();
    const active = this.active.get(id) ?? new Set<AbortController>();
    this.active.set(id, active);
    active.add(controller);
    const onAbort = () => controller.abort();
    options.signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (options.signal.aborted) throw new Error("Subscription worker stopped");
      this.charge(id);
      options.onStarted?.(this.status(id), isolation);
      return await new Promise<string>((resolve, reject) => {
        let stdout = "";
        const decoder = new StringDecoder("utf8");
        let bytes = 0;
        let failure: Error | undefined;
        let stopping: Promise<void> | undefined;
        const child = spawn(command, launchArgs, { cwd: options.root, env, detached: process.platform !== "win32", windowsHide: true, windowsVerbatimArguments, stdio: [taskOnStdin ? "pipe" : "ignore", "pipe", "pipe"] });
        if (canReachAStore) noteUnshielded(settings.routeLabel, child);
        const answerStream = child.stdout!;
        const diagnosticStream = child.stderr!;
        const stop = (error: Error) => {
          failure ??= error;
          answerStream.destroy();
          diagnosticStream.destroy();
          stopping ??= killTree(child, env, mark).catch((error: unknown) => { failure = error instanceof Error ? error : new Error("Could not stop subscription worker"); });
        };
        const abort = () => stop(new Error(settings.enabled ? "Subscription worker stopped" : "Subscription worker disabled"));
        const timeout = setTimeout(() => stop(new Error("Subscription worker exceeded its time limit")), settings.maxRunTimeMs);
        const switchPoll = setInterval(() => { if (!settings.enabled) abort(); }, SWITCH_POLL_MS);
        controller.signal.addEventListener("abort", abort, { once: true });
        if (controller.signal.aborted) abort();
        const collect = (data: Buffer, answer: boolean) => {
          bytes += data.length;
          if (bytes > settings.maxOutputBytes) stop(new Error("Subscription worker exceeded its output limit"));
          else if (answer) stdout += decoder.write(data);
        };
        answerStream.on("data", (data: Buffer) => collect(data, true));
        diagnosticStream.on("data", (data: Buffer) => collect(data, false));
        if (child.stdin) {
          child.stdin.on("error", () => { failure ??= new Error("The subscription worker did not take the task on stdin"); });
          child.stdin.end(request);
        }
        child.on("error", () => { failure ??= new Error("Could not start subscription worker; check its command and installation"); });
        child.on("exit", () => {
          if (process.platform !== "win32") stopping ??= killTree(child, env, mark).catch((error: unknown) => { failure = error instanceof Error ? error : new Error("Could not stop subscription children"); });
        });
        child.on("close", async (code) => {
          clearTimeout(timeout);
          clearInterval(switchPoll);
          controller.signal.removeEventListener("abort", abort);
          await stopping;
          if (failure) reject(failure);
          else if (code !== 0) reject(new Error(`Subscription worker exited with code ${code ?? "unknown"}; check the CLI's own usage limits and login`));
          else resolve((stdout + decoder.end()).trim());
        });
      });
    } finally {
      options.signal.removeEventListener("abort", onAbort);
      active.delete(controller);
      if (container) await removeContainer(container.job.runtime, container.name);
      done?.();
    }
  }
}
