import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { evalCommand } from "./eval-command.js";
import { parseInvocation, USAGE, type Command } from "./args.js";
import type { TypedLines } from "./ask.js";
import { chatSession } from "./chatsession.js";
import { setupTunnel } from "./tunnel.js";
import { Client, type BrowserAccess, type FetchFn, type StartOptions, type UploadBody } from "./client.js";
import { RequestError, UsageError } from "./errors.js";
import { defaultServiceHost, installService, uninstallService, type ServiceHost } from "./install.js";
import { installSystemService, uninstallSystemService } from "./system-service.js";
import { printable } from "./printable.js";
import { runCommand } from "./runs-view.js";
import { secretCommand } from "./secret-command.js";
import { networkCommand } from "./network-command.js";
import { phoneCommand } from "./phone-command.js";
import { shareCommand, sharesCommand, unshareCommand } from "./share-command.js";
import { renderActions, renderPullRequest, renderQueue, renderDiff, renderEvent, renderList, renderProject, renderProjects, renderTokens, renderOutcome, renderTask, shortId } from "./render.js";
import { spawn } from "node:child_process";
import { clearTokenWarning, isLoopbackServer, readTextFileIfPresent, resolveToken, sendsTokenInClear, type ReadTextFile } from "./token.js";
import type { Task, TaskEvent } from "./types.js";
import { watchTask, type WatchOptions } from "./watch.js";

export const EXIT_OK = 0;
export const EXIT_REQUEST_FAILED = 1;
export const EXIT_USAGE = 2;

export interface Io {
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
  fetch?: FetchFn;
  cwd?: string;
  readTextFile?: ReadTextFile;
  reconnectDelayMs?: number;
  /** Asks one question and returns the answer. Absent when there is no one to ask. */
  ask?: (question: string, signal?: AbortSignal) => Promise<string>;
  /** Lines typed while no question was waiting, in a chat. */
  typed?: TypedLines;
  readSecret?: (question: string) => Promise<string>;
  askOnce?: (question: string) => Promise<string>;
  /** Aborted when the person presses Ctrl-C. */
  signal?: AbortSignal;
  /** A fresh signal for each chat turn, aborted by Ctrl-C. */
  turnSignal?: () => AbortSignal;
  /** The folder `annex chat` works in when --repo is not given. Only for a server on this machine. */
  folder?: string;
  /** Writes text with no newline added. */
  write?: (text: string) => void;
  serviceHost?: ServiceHost;
  /** Opens an address in the person's browser (annex open). */
  openUrl?: (url: string) => unknown;
}

const BROWSER_WAIT_MS = 5_000;
const MACOS_OPEN_WAIT_MS = 60_000;

/** The app's address, signed in when the token can travel in the fragment (never sent over the network). */
export function openAddress(server: string, token: string | undefined): string {
  const url = new URL(server);
  url.pathname = "/";
  url.search = "";
  url.hash = token !== undefined && isLoopbackServer(server) ? `login=${encodeURIComponent(token)}` : "";
  return url.toString();
}

export function startsWell(command: string, args: string[], waitMs: number): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    const stillRuns = setTimeout(() => done(true), waitMs);
    const ended = (worked: boolean) => {
      clearTimeout(stillRuns);
      done(worked);
    };
    child.once("error", () => ended(false)).once("exit", (code) => ended(code === 0));
    child.unref();
  });
}

export function browserCommand(platform: NodeJS.Platform, url: string): { program: string; args: string[]; waitMs: number } {
  if (platform === "darwin") return { program: "open", args: [url], waitMs: MACOS_OPEN_WAIT_MS };
  if (platform === "win32") return { program: "rundll32", args: ["url.dll,FileProtocolHandler", url], waitMs: BROWSER_WAIT_MS };
  return { program: "xdg-open", args: [url], waitMs: BROWSER_WAIT_MS };
}

async function openInBrowser(url: string): Promise<boolean> {
  const { program, args, waitMs } = browserCommand(process.platform, url);
  const startedWell = await startsWell(program, args, waitMs);
  const exitCodeSaysNothing = process.platform === "win32";
  return startedWell || exitCodeSaysNothing;
}

type Print = (text: string) => void;

const MAX_UPLOAD_MB = 4;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

const failureOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

function readUpload(path: string, cwd: string): UploadBody {
  const full = resolve(cwd, path);
  let info;
  try {
    info = statSync(full);
  } catch (e) {
    throw new UsageError(`Cannot read --file ${path}: ${failureOf(e)}`);
  }
  if (!info.isFile()) throw new UsageError(`--file ${path} is not a regular file`);
  if (info.size > MAX_UPLOAD_BYTES) throw new UsageError(`--file ${path} is over ${MAX_UPLOAD_MB} MB, the most one upload can be`);
  try {
    return { name: basename(path), data: readFileSync(full).toString("base64") };
  } catch (e) {
    throw new UsageError(`Cannot read --file ${path}: ${failureOf(e)}`);
  }
}

function readFiles(paths: string[] | undefined, cwd: string): { files?: UploadBody[] } {
  if (!paths?.length) return {};
  return { files: paths.map((path) => readUpload(path, cwd)) };
}

const wasOnlyRevision = (task: Task) => task.status === "awaiting_approval";

const stoppedLabel = (task: Task) => (wasOnlyRevision(task) ? `${shortId(task.id)} (revision only, earlier answer kept)` : shortId(task.id));

async function follow(client: Client, id: string, json: boolean, print: Print, options: WatchOptions): Promise<void> {
  const task = await watchTask(client, id, (event) => print(json ? JSON.stringify(event) : renderEvent(event)), options);
  if (!json) renderOutcome(task).forEach(print);
}

const codeKey = (answer: string) => answer.trim().toLowerCase();

function appliedText(task: Task): string {
  const applied = task.events.findLast((e) => e.type === "applied");
  if (applied?.type !== "applied" || !applied.merged) return `Approved task ${shortId(task.id)}. There was nothing to merge.`;
  const target = applied.target ?? "the checked-out branch";
  return applied.mode === "ff"
    ? `Applied task ${shortId(task.id)}. ${target} on the server was fast-forwarded to its branch.`
    : `Applied task ${shortId(task.id)}. Its branch was merged into ${target} on the server.`;
}

/**
 * `annex code`: starts a coding task on the server, shows each step, puts commands outside the
 * allowed list to you, then asks what to do with the result. Everything runs on the server's
 * machine; this side only shows and answers. Plain lines only.
 */
export async function codeSession(client: Client, request: string, options: { repo?: string; model?: string; container?: boolean; tier?: StartOptions["tier"]; priority?: StartOptions["priority"]; project?: string; browser?: BrowserAccess; files?: UploadBody[] }, print: Print, io: Pick<Io, "ask" | "signal">, watchOptions: WatchOptions): Promise<void> {
  const task = await client.start(request, { ...(options.files?.length ? { files: options.files } : {}), ...(options.repo ? { repo: options.repo } : {}), ...(options.project ? { project: options.project } : {}), ...(options.model ? { model: options.model } : {}), ...(options.container ? { container: true } : {}), ...(options.tier ? { tier: options.tier } : {}), ...(options.priority ? { priority: options.priority } : {}), ...(options.browser ? { browser: options.browser } : {}), skill: "code", interactive: io.ask !== undefined, review: false });
  print(`Started task ${shortId(task.id)}${options.repo ? ` on ${options.repo}` : ""}. It runs on the server; ${io.ask ? "you will be asked about anything it needs." : "nothing can be asked here, so commands outside the allowed list are refused, and a command that reaches the network or publishes waits up to 10 minutes for an answer on the web page or by phone, then is refused."}`);
  io.signal?.addEventListener("abort", () => void client.stop(task.id).catch(() => undefined), { once: true });

  const shown = new Set<string>();
  let answering: Promise<void> = Promise.resolve();
  const show = (event: TaskEvent) => {
    const key = JSON.stringify(event);
    if (shown.has(key)) return;
    shown.add(key);
    print(renderEvent(event));
    if (event.type === "approval" && io.ask) {
      const ask = io.ask;
      answering = answering.then(async () => {
        const said = await ask(`  Run "${event.command}"? [y]es once, [a]lways this program, [n]o: `).catch(() => null);
        if (said === null) return print("No answer given here. The task waits; answer it in the app.");
        const answer = codeKey(said);
        const decision = answer === "a" || answer === "always" ? "always" : answer === "y" || answer === "yes" ? "once" : "deny";
        await client.answerApproval(task.id, event.id, decision).catch((e) => print(`Could not send your answer: ${e instanceof Error ? e.message : String(e)}`));
      });
    }
  };

  for (;;) {
    const current = await watchTask(client, task.id, show, watchOptions);
    await answering;
    if (current.status === "failed") throw new RequestError(`Task ${shortId(current.id)} failed.`);
    if (current.status !== "awaiting_approval") {
      print(`Task ${shortId(current.id)} ${current.status}.`);
      return;
    }
    const diff = current.events.findLast((e) => e.type === "diff");
    if (current.result) print(`\n${current.result.split("\n```diff")[0]!.trimEnd()}`);
    if (diff?.type === "diff") print(diff.files.length ? `\n${diff.patch}` : "\nNo files were changed.");
    if (!io.ask) {
      print(`\nWaiting for you. Run "annex apply ${shortId(current.id)}" to merge it, "annex message ${shortId(current.id)} \"<note>\"" to ask for changes, or "annex reject ${shortId(current.id)}" to discard it.`);
      return;
    }
    const answer = (await io.ask("\n[a]pply, [r]evise with a note, [x] reject, [k]eep for later: ")).trim();
    const key = codeKey(answer);
    if (key.startsWith("a")) {
      const done = await client.apply(current.id);
      print(done.events.findLast((e) => e.type === "applied")?.type === "applied" ? "Applied. The branch was merged into the repository on the server." : "Applied.");
      return;
    }
    if (key.startsWith("x")) {
      await client.reject(current.id);
      print("Rejected. The copy was removed.");
      return;
    }
    if (key.startsWith("k")) {
      print(`Kept. Come back to it with "annex show ${shortId(current.id)}".`);
      return;
    }
    if (key.startsWith("r")) {
      const note = answer.replace(/^r(evise)?\s*/i, "").trim() || (await io.ask("What should change? ")).trim();
      if (!note) continue;
      await client.message(current.id, note);
      print("");
      continue;
    }
    print("Choose a, r, x or k.");
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function reviewSession(client: Client, id: string, json: boolean, print: Print, io: Pick<Io, "ask">): Promise<void> {
  const preview = await client.reviewComments(id);
  if (json) return print(JSON.stringify(preview, null, 2));
  const { comments, ignored } = preview;
  if (ignored) print(`${plural(ignored, "comment")} from people who are not the owner or a collaborator ${ignored === 1 ? "was" : "were"} left out.`);
  if (!comments.length) return print("No new review comments from the owner or a collaborator.");
  print(comments.map((c) => `- ${c.author} (${c.association})${c.where ? ` on ${c.where}` : ""}: ${c.body}`).join("\n"));
  if (!io.ask) return print("Nothing was sent: run annex reviews in a terminal to confirm.");
  const answer = (await io.ask(`Send these ${plural(comments.length, "comment")} to the worker? [y/N] `)).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") return print("Nothing was sent.");
  const { task, sent } = await client.sendReviewComments(id, comments);
  print(`Sent ${sent} new review ${sent === 1 ? "comment" : "comments"} to the worker; watch it with annex watch ${shortId(task.id)}.`);
}

async function execute(command: Command, client: Client, json: boolean, print: Print, watchOptions: WatchOptions, io: Pick<Io, "ask" | "typed" | "askOnce" | "signal" | "readSecret" | "turnSignal" | "write" | "folder" | "cwd"> = {}): Promise<void> {
  const cwd = io.cwd ?? process.cwd();
  const printTask = (task: Task, text: string) => print(json ? JSON.stringify(task, null, 2) : text);
  switch (command.name) {
    case "help":
      print(USAGE);
      return;
    case "start": {
      const task = await client.start(command.request, { ...(command.tier ? { tier: command.tier } : {}), ...(command.priority ? { priority: command.priority } : {}), ...(command.project ? { project: command.project } : {}), ...readFiles(command.files, cwd) });
      if (command.watch) {
        print(json ? JSON.stringify({ taskId: task.id }) : `Started task ${task.id}`);
        await follow(client, task.id, json, print, { ...watchOptions, idleSeconds: command.idleSeconds });
        return;
      }
      printTask(task, `Started task ${task.id}`);
      return;
    }
    case "eval":
      await evalCommand(client, { models: command.models, all: command.all, max: command.max, skill: command.skill }, command.yes, print, json, io);
      return;
    case "code":
      await codeSession(client, command.request, { repo: command.repo, model: command.model, container: command.container, tier: command.tier, priority: command.priority, project: command.project, browser: command.browser, ...readFiles(command.files, cwd) }, print, io, watchOptions);
      return;
    case "chat":
      await chatSession(client, { repo: command.repo, model: command.model, resume: command.resume, plan: command.plan, folder: io.folder, project: command.project, coding: command.coding === true }, print, { ask: io.ask ? async (q, signal) => io.ask!(q, signal).catch(() => null) : undefined, typed: io.typed, turnSignal: io.turnSignal, write: io.write ?? ((t) => print(t)) });
      return;
    case "runList":
    case "runStart":
    case "runTrack":
    case "runShow":
    case "runStop":
    case "runRestart":
    case "runCompare":
    case "alerts":
    case "watchers":
    case "watcherCheck":
      return runCommand(client, command, print, json);
    case "doctor": {
      const { checks } = await client.doctor();
      if (json) return print(JSON.stringify({ checks }, null, 2));
      print(checks.map((c) => `${c.ok === true ? "ok  " : c.ok === false ? "FIX " : "    "} ${c.name.padEnd(9)} ${c.detail}`).join("\n"));
      if (checks.some((c) => c.ok === false)) process.exitCode = 1;
      return;
    }
    case "repos": {
      const repos = await client.repos();
      print(json ? JSON.stringify({ repos }, null, 2) : repos.length ? repos.map((r) => `${r.name}  ${r.path}`).join("\n") : "The server has no repositories set (tasks.workspace).");
      return;
    }
    case "list": {
      const tasks = await client.tasks(command.project);
      print(json ? JSON.stringify({ tasks }, null, 2) : renderList(tasks));
      return;
    }
    case "share":
      return shareCommand(client, command, print, json, io);
    case "network":
      return networkCommand(client, command, print, json, io.readSecret);
    case "phone":
      return phoneCommand(client, command, print, json);
    case "shares":
      return sharesCommand(client, print, json);
    case "secrets":
    case "secretSet":
    case "secretRemove":
    case "secretRepair":
      return secretCommand(client, command, print, json, io.readSecret, io.askOnce);
    case "unshare":
      return unshareCommand(client, command.id, print, json);
    case "show": {
      const task = await client.task(await client.resolveId(command.id));
      printTask(task, renderTask(task));
      return;
    }
    case "watch":
      await follow(client, await client.resolveId(command.id), json, print, { ...watchOptions, idleSeconds: command.idleSeconds });
      return;
    case "approve": {
      const task = await client.approve(await client.resolveId(command.id));
      printTask(task, `Approved task ${shortId(task.id)}`);
      return;
    }
    case "pr": {
      const task = await client.pullRequest(await client.resolveId(command.id), { base: command.base, title: command.title, draft: command.draft });
      const made = task.events.findLast((e) => e.type === "pull_request");
      print(json ? JSON.stringify(task, null, 2) : made ? renderEvent(made) : "Nothing was sent.");
      return;
    }
    case "checks": {
      const pr = await client.pullRequestStatus(await client.resolveId(command.id));
      print(json ? JSON.stringify(pr, null, 2) : renderPullRequest(pr));
      return;
    }
    case "reviews":
      return reviewSession(client, await client.resolveId(command.id), json, print, io);
    case "log": {
      const actions = await client.actions(await client.resolveId(command.id));
      print(json ? JSON.stringify({ actions }, null, 2) : renderActions(actions));
      return;
    }
    case "diff": {
      const diff = await client.diff(await client.resolveId(command.id));
      print(json ? JSON.stringify(diff, null, 2) : renderDiff(diff));
      return;
    }
    case "apply": {
      const task = await client.apply(await client.resolveId(command.id), { ...(command.mode ? { mode: command.mode } : {}), ...(command.target ? { target: command.target } : {}) });
      const hasPatch = task.patch !== undefined && task.patch.trim() !== "";
      if (!json && hasPatch && io.write) return io.write(task.patch!);
      printTask(task, task.patch !== undefined ? task.patch.trimEnd() || "Nothing to put in a patch." : appliedText(task));
      return;
    }
    case "reject": {
      const task = await client.reject(await client.resolveId(command.id));
      printTask(task, `Rejected task ${shortId(task.id)}`);
      return;
    }
    case "message": {
      const { files } = readFiles(command.files, cwd);
      const task = await client.message(await client.resolveId(command.id), command.note, files);
      printTask(task, `Sent your note to task ${shortId(task.id)}. It is revising its answer. Follow it with "annex watch ${shortId(task.id)}".`);
      return;
    }
    case "cancel": {
      const task = await client.cancel(await client.resolveId(command.id));
      printTask(task, `Cancelled task ${shortId(task.id)} before it started`);
      return;
    }
    case "queue": {
      const queue = await client.queue();
      print(json ? JSON.stringify(queue, null, 2) : renderQueue(queue));
      return;
    }
    case "stop": {
      const task = await client.stop(await client.resolveId(command.id));
      printTask(task, wasOnlyRevision(task) ? `Stopped the revision of task ${shortId(task.id)}. Its earlier answer still waits for your approval.` : `Stopped task ${shortId(task.id)}`);
      return;
    }
    case "tokenInfo": {
      const { ownerTokenFile } = await client.tokens();
      print(json ? JSON.stringify({ ownerTokenFile }) : `The owner token is stored in ${ownerTokenFile}`);
      return;
    }
    case "tokenNew": {
      const made = await client.createToken(command.tokenName);
      print(json ? JSON.stringify(made, null, 2) : `Made token "${made.name}". It is shown only now, copy it:\n${made.token}`);
      return;
    }
    case "tokenList": {
      const { tokens } = await client.tokens();
      const text = tokens.length ? renderTokens(tokens) : 'No named tokens. Make one with "annex token new <name>".';
      print(json ? JSON.stringify({ tokens }, null, 2) : text);
      return;
    }
    case "tokenRevoke": {
      await client.revokeToken(command.tokenName);
      print(json ? JSON.stringify({ revoked: command.tokenName }) : `Revoked token "${command.tokenName}"`);
      return;
    }
    case "projectList": {
      const projects = await client.projects();
      print(json ? JSON.stringify({ projects }, null, 2) : renderProjects(projects));
      return;
    }
    case "projectShow": {
      const project = await client.project(command.id);
      print(json ? JSON.stringify(project, null, 2) : renderProject(project));
      return;
    }
    case "projectNew": {
      const made = await client.createProject({ id: command.id, ...command.settings });
      print(json ? JSON.stringify(made, null, 2) : `Made project "${made.id}".\n${renderProject(made)}`);
      return;
    }
    case "projectSet": {
      const changed = await client.updateProject(command.id, command.settings);
      print(json ? JSON.stringify(changed, null, 2) : renderProject(changed));
      return;
    }
    case "projectRule": {
      const changed = await client.updateProject(command.id, { approvals: { [command.action]: command.who } });
      print(json ? JSON.stringify(changed, null, 2) : renderProject(changed));
      return;
    }
    case "projectGrant": {
      const changed = await client.grantProject(command.id, command.tokenName);
      print(json ? JSON.stringify(changed, null, 2) : `Token "${command.tokenName}" may now see and use project "${changed.id}".`);
      return;
    }
    case "projectRevoke": {
      const changed = await client.revokeProject(command.id, command.tokenName);
      print(json ? JSON.stringify(changed, null, 2) : `Token "${command.tokenName}" no longer has project "${changed.id}". It still sees the tasks and chats it made there.`);
      return;
    }
    case "projectRemove": {
      const gone = await client.removeProject(command.id);
      print(json ? JSON.stringify(gone, null, 2) : `Removed project "${gone.removed}". Its notes are kept in ${gone.memory}; its finished tasks stay, and the id cannot be used again.`);
      return;
    }
    case "stopAll": {
      const stopped = await client.stopAll();
      const text = stopped.length
        ? `Stopped ${stopped.length} ${stopped.length === 1 ? "task" : "tasks"}: ${stopped.map(stoppedLabel).join(", ")}`
        : "No tasks were running.";
      print(json ? JSON.stringify({ stopped }, null, 2) : text);
      return;
    }
  }
}

function runServiceCommand(host: ServiceHost, command: Extract<Command, { name: "install" | "uninstall" }>): Promise<string[]> {
  if (command.name === "install") return command.system ? installSystemService(host, command) : installService(host, command);
  return command.system ? uninstallSystemService(host, command) : uninstallService(host);
}

/** The folder with links resolved, as the server names it (on macOS /tmp is /private/tmp, and Windows has short names such as RUNNER~1). */
function realFolder(dir: string | undefined): string | undefined {
  if (dir === undefined) return undefined;
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  try {
    const { command, server, token: flag, json } = parseInvocation(argv, io.env);
    if (command.name === "install" || command.name === "uninstall") {
      const host = io.serviceHost ?? defaultServiceHost(io.env, io.cwd ?? process.cwd());
      const print = (text: string) => io.out(printable(text));
      const lines = await runServiceCommand(json ? host : { ...host, show: print }, command);
      if (!json) lines.forEach(print);
      if (json) io.out(JSON.stringify({ [command.name]: lines }, null, 2));
      return EXIT_OK;
    }
    const token = resolveToken({ flag, env: io.env, server, cwd: io.cwd ?? process.cwd(), readTextFile: io.readTextFile ?? readTextFileIfPresent });
    if (token !== undefined && sendsTokenInClear(server)) {
      io.err(printable(clearTokenWarning(server)));
    }
    const out = json ? io.out : (text: string) => io.out(printable(text));
    if (command.name === "open") {
      const signedIn = token !== undefined && isLoopbackServer(server);
      const opened = await (io.openUrl ?? openInBrowser)(openAddress(server, token));
      if (opened === false) throw new RequestError(`No browser could be opened here. Open ${new URL(server).origin} in one yourself and sign in with a token${isLoopbackServer(server) ? ": annex token says where the owner token is" : ""}.`);
      out(signedIn ? `Opened ${new URL(server).origin} in your browser, signed in.` : `Opened ${new URL(server).origin} in your browser. It is not on this machine, so sign in there with a token.`);
      return EXIT_OK;
    }
    if (command.name === "setup") {
      const client = new Client(server, io.fetch, token);
      const host = io.serviceHost ?? defaultServiceHost(io.env, io.cwd ?? process.cwd());
      return await setupTunnel(command, server, host, { auth: () => client.authMode(), isOwner: () => client.holdsOwnerToken(), allowHost: (name) => client.allowHost(name) }, (line) => io.out(printable(line)), io.ask);
    }
    await execute(command, new Client(server, io.fetch, token), json, out, { reconnectDelayMs: io.reconnectDelayMs }, { ask: io.ask, typed: io.typed, askOnce: io.askOnce, signal: io.signal, readSecret: io.readSecret, turnSignal: io.turnSignal, write: io.write, cwd: io.cwd, folder: ["127.0.0.1", "localhost", "[::1]"].includes(new URL(server).hostname) ? realFolder(io.cwd) : undefined });
    return EXIT_OK;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(printable(`annex: ${e.message}\nRun "annex --help" for usage.`));
      return EXIT_USAGE;
    }
    io.err(printable(`annex: ${e instanceof RequestError ? e.message : `unexpected error: ${e instanceof Error ? e.message : String(e)}`}`));
    return EXIT_REQUEST_FAILED;
  }
}
