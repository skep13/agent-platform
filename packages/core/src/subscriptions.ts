import { StringDecoder } from "node:string_decoder";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, win32 } from "node:path";
import { commandProcessor, delegateEnv, findOnPath, resolveLaunch, type Launch } from "./delegates.js";
import { containerName, removeContainer, runArgs, type JobContainer } from "./containers.js";
import { watchGitFilesDuring } from "./git-hardening.js";
import { jail, jailAvailable, NO_JAIL } from "./jail.js";
import { SUBSCRIPTION_IDS, TASK_PLACEHOLDER, type SubscriptionConfig, type SubscriptionId } from "./subscription-config.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SWITCH_POLL_MS = 25;
const RUNTIME_CONNECTION_ENV = ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY", "CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINERS_CONF", "XDG_RUNTIME_DIR"];

export interface SubscriptionUsage {
  enabled: boolean;
  available: boolean;
  hour: number;
  day: number;
  runsPerHour: number;
  runsPerDay: number;
  maxRunTimeMs: number;
  resetsAt: string | null;
  reason: string | null;
}

export interface SubscriptionRunOptions {
  root: string;
  signal: AbortSignal;
  container?: JobContainer;
  jailAvailable?: () => boolean;
  onStarted?: (usage: SubscriptionUsage, isolation: "container" | "jail" | "unsandboxed") => void;
}

export class SubscriptionRefusedError extends Error {}

export function subscriptionId(model: string): SubscriptionId | undefined {
  return SUBSCRIPTION_IDS.find((id) => model === `${SUBSCRIPTION_MODEL_PREFIX}${id}`);
}

export function namesSubscription(model: string): boolean {
  return model.startsWith(SUBSCRIPTION_MODEL_PREFIX);
}
const SUBSCRIPTION_MODEL_PREFIX = "subscription/";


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

function killTree(child: ChildProcess, env: NodeJS.ProcessEnv): Promise<void> {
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
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") return Promise.reject(error);
  }
  return Promise.resolve();
}

export class SubscriptionWorkers {
  private runs: Record<SubscriptionId, number[]> = { "claude-code": [], "codex-cli": [] };
  private active = new Map<SubscriptionId, Set<AbortController>>();
  private file: string;

  constructor(readonly settings: SubscriptionConfig, dataDir: string, private now: () => number = Date.now) {
    this.file = join(dataDir, "subscription-usage.json");
    if (!existsSync(this.file)) return;
    const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid subscription usage ledger");
    for (const id of SUBSCRIPTION_IDS) {
      const entries = (parsed as Record<string, unknown>)[id];
      if (!Array.isArray(entries) || entries.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new Error("Invalid subscription usage ledger");
      this.runs[id] = entries;
    }
  }

  setEnabled(id: SubscriptionId, enabled: boolean): void {
    this.settings[id].enabled = enabled;
    if (!enabled) for (const controller of this.active.get(id) ?? []) controller.abort();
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
    const reason = !settings.enabled ? "Subscription worker is disabled" : hourly || daily ? `Subscription ${hourly ? "hourly" : "daily"} run limit reached; next capacity at ${resetsAt}` : null;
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
    renameSync(temporary, this.file);
    this.runs = next;
  }

  async run(id: SubscriptionId, instruction: string, options: SubscriptionRunOptions): Promise<string> {
    if (options.signal.aborted) throw new Error("Subscription worker stopped");
    const status = this.status(id);
    if (!status.available) throw new SubscriptionRefusedError(status.reason!);
    const settings = this.settings[id];
    const taskOnStdin = !settings.args.some((arg) => arg.includes(TASK_PLACEHOLDER));
    let env = delegateEnv(process.env);
    const args = settings.args.map((arg) => arg.split(TASK_PLACEHOLDER).join(instruction));
    let command = settings.command;
    let launchArgs = args;
    let windowsVerbatimArguments = false;
    let isolation: "container" | "jail" | "unsandboxed";
    let done: (() => void) | undefined;
    let container: { job: JobContainer; name: string } | undefined;
    if (options.container) {
      isolation = "container";
      const job = options.container;
      const name = containerName(job.taskId);
      command = job.runtime.command;
      env = containerRuntimeEnv(process.env);
      launchArgs = runArgs(job, realpathSync(options.root), name, [settings.command, ...args], taskOnStdin);
      done = watchGitFilesDuring(options.root).finish;
      container = { job, name };
    } else {
      const launch = hostLaunch(command, args, env);
      command = launch.command;
      launchArgs = launch.args;
      windowsVerbatimArguments = launch.windowsVerbatimArguments;
      if ((options.jailAvailable ?? jailAvailable)()) {
        isolation = "jail";
        const jailed = jail(command, launchArgs, options.root, { readable: [command] });
        command = jailed.file;
        launchArgs = jailed.args;
        Object.assign(env, jailed.env);
        done = jailed.done;
      } else if (settings.allowUnsandboxed) {
        isolation = "unsandboxed";
        done = watchGitFilesDuring(options.root).finish;
      } else throw new SubscriptionRefusedError(NO_JAIL);
    }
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
        const answerStream = child.stdout!;
        const diagnosticStream = child.stderr!;
        const stop = (error: Error) => {
          failure ??= error;
          answerStream.destroy();
          diagnosticStream.destroy();
          stopping ??= killTree(child, env).catch((error: unknown) => { failure = error instanceof Error ? error : new Error("Could not stop subscription worker"); });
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
          child.stdin.end(instruction);
        }
        child.on("error", () => { failure ??= new Error("Could not start subscription worker; check its command and installation"); });
        child.on("exit", () => {
          if (process.platform !== "win32") stopping ??= killTree(child, env).catch((error: unknown) => { failure = error instanceof Error ? error : new Error("Could not stop subscription children"); });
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
