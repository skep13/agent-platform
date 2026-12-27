import { execFile, type ExecFileException } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { asShell, classifyCommand, clip, fail, headTail, int, isOrdinaryLine, ok, publishReason, splitCommand, str, type CommandClass, type Tool as LoopTool, type ToolContext as LoopToolContext, type ToolResult } from "@agent-platform/agents";
import type { Background } from "./background.js";
import { CONTAINER_PROGRAM, CONTAINER_SOCKET_FOLDER, containerName, NO_CONTAINER_GIT, removeContainer, runArgs, startRuntime, type JobContainer } from "./containers.js";
import { captureHardenedGit, holdGitIn, NO_SUBMODULE_RECURSION, watchGitFilesDuring, type GitRun, type HardenedGitOptions } from "./git-hardening.js";
import { commandsNeedShield, holdsAStore, isKeptFromCommands, jail, jailAvailable, NO_JAIL, NO_SHIELD, refuseWithoutStoreList, shield, ShieldRefused } from "./jail.js";
import type { CheckedProgram } from "./listed-program.js";
import { commandText, noteUnshielded } from "./running.js";
import { programName } from "./safety.js";
import { refuseRepositoriesInside } from "./sandbox.js";

export { classifyCommand, clip, fail, headTail, int, ok, str, type ToolResult };
export { DEFAULT_COMMAND_POLICY, describeCall, normalizeArgs, splitCommand, type ApproveFn, type CommandClass, type CommandPolicy } from "@agent-platform/agents";

export type ToolContext = LoopToolContext<JobContainer>;
export type Tool = LoopTool<JobContainer>;

export const READ_CHARS = 30_000;
/** A longer file shows its two ends first: a model at home takes minutes over a few long logs, and mostly needs a few lines of them. */
const WHOLE_CHARS = 16_000;
const START_CHARS = 9_000;
const END_CHARS = 2_000;
const WRITE_CHARS = 200_000;
const LIST_LIMIT = 300;
const OUTPUT_CHARS = 8_000;
export const HIDDEN_DIRS = new Set([".git", "node_modules"]);

function inside(root: string, abs: string): boolean {
  const rel = relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";
const isGitFolderName = (name: string | undefined): boolean => (NAMES_IGNORE_CASE ? name?.toLowerCase() : name) === ".git";
const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/**
 * Turns a path the model gave into an absolute path inside the worktree, or throws.
 * Rejects `..` escapes, absolute paths elsewhere, symlinks that lead outside, and anything in `.git`.
 */
export function resolveInside(root: string, given: string): string {
  if (given.includes("\0")) throw new Error("That path is not allowed.");
  const realRoot = realpathSync(root);
  const abs = resolve(realRoot, given || ".");
  if (!inside(realRoot, abs)) throw new Error(`"${given}" is outside the job's folder.`);
  // Follow symlinks on the part that exists, so a link inside the folder can't lead out of it.
  let probe = abs;
  while (!existsSync(probe) && probe !== realRoot) {
    if (isLink(probe)) throw new Error(`"${given}" is a link to something that does not exist.`);
    probe = dirname(probe);
  }
  const followed = join(realpathSync.native(probe), relative(probe, abs));
  if (!inside(realRoot, realpathSync(probe))) throw new Error(`"${given}" leads outside the job's folder.`);
  const first = relative(realRoot, abs).split(sep)[0];
  if (isKeptFromCommands(followed)) throw new Error("That folder is off limits.");
  if (isGitFolderName(first) || isGitFolderName(relative(realpathSync.native(root), followed).split(sep)[0])) throw new Error("The .git folder is off limits.");
  return abs;
}

/** A path for the model to read: relative to the job's folder, whatever symlinks the folder sits behind. */
const shown = (root: string, file: string): string => relative(realpathSync(root), file).split(sep).join("/") || ".";

// ---- Commands -------------------------------------------------------------------------

const HOST_ONLY_PROGRAMS = new Set(["git"]);

interface Launch {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  container?: { job: JobContainer; name: string };
  done?: () => void;
  hardenedGit?: boolean;
  canReachAStore?: boolean;
}

function hostEnv(): Record<string, string> {
  const env: Record<string, string> = { CI: "1", LANG: process.env.LANG ?? "C.UTF-8" };
  for (const key of ["PATH", "HOME", "TMPDIR", "SystemRoot"]) {
    const v = process.env[key];
    if (v) env[key] = v;
  }
  return env;
}

/** For a command the owner allowed outside any jail: it may use the keys their SSH agent holds, as in their own terminal. */
const ownersEnv = (): Record<string, string> => ({ ...hostEnv(), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) });

type Runner = { launch: Launch } | { refused: string };

export interface RunWithSecret {
  env: Record<string, string>;
  program?: CheckedProgram;
  socket?: { folder: string; name: string; env: string };
  isReadOnly: boolean;
  hasNetwork: boolean;
  timeoutMs?: number;
}

function startOrFinish<T>(watch: { finish(): void }, start: () => T): T {
  try {
    return start();
  } catch (e) {
    watch.finish();
    throw e;
  }
}

function containerLaunch(words: string[], ctx: ToolContext, job: JobContainer, given?: RunWithSecret): Launch {
  const name = containerName(job.taskId);
  const added = { ...given?.env, ...(given?.socket ? { [given.socket.env]: `${CONTAINER_SOCKET_FOLDER}/${given.socket.name}` } : {}) };
  const extras = given ? { envNames: Object.keys(added), isReadOnly: given.isReadOnly, hasNetwork: given.hasNetwork, ...(given.socket ? { socketFolder: given.socket.folder } : {}), ...(given.program ? { program: given.program.copy } : {}) } : undefined;
  const args = runArgs(job, realpathSync(ctx.root), name, given?.program ? [CONTAINER_PROGRAM, ...words.slice(1)] : words, false, extras);
  const watch = watchGitFilesDuring(ctx.root);
  const start = startOrFinish(watch, () => startRuntime(job.runtime.command, args, process.env, added));
  const done = (): void => {
    watch.finish();
    start.done();
  };
  return { file: start.file, args: start.args, env: start.env, container: { job, name }, done, canReachAStore: !commandsNeedShield() && holdsAStore(ctx.root) };
}

function pathWithout(root: string): string {
  const own = realpathSync(root);
  return (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder) && existsSync(folder) && !inside(own, realpathSync(folder))).join(delimiter);
}

function jailedWithSecret(words: string[], ctx: ToolContext, given: RunWithSecret): Launch {
  const { socket, program } = given;
  const jailed = jail(program?.path ?? words[0]!, words.slice(1), ctx.root, { isReadOnly: given.isReadOnly, hasNetwork: given.hasNetwork, ...(program ? { program } : {}), ...(socket ? { socketFolder: socket.folder } : {}) });
  const added = { ...given.env, ...(program ? { PATH: pathWithout(ctx.root) } : {}), ...(socket ? { [socket.env]: join(socket.folder, socket.name) } : {}) };
  return { file: jailed.file, args: jailed.args, env: { ...hostEnv(), ...jailed.env, ...added }, done: jailed.done };
}

function runnerFor(words: string[], ctx: ToolContext, given?: RunWithSecret): Runner {
  refuseWithoutStoreList();
  const job = ctx.container;
  const inContainer = job !== undefined && !HOST_ONLY_PROGRAMS.has(programName(words[0]!));
  if (inContainer) return { launch: containerLaunch(words, ctx, job, given) };
  if (given) return jailAvailable() ? { launch: jailedWithSecret(words, ctx, given) } : { refused: NO_JAIL };
  if (ctx.jail && jailAvailable()) {
    const jailed = jail(words[0]!, words.slice(1), ctx.root);
    return { launch: { file: jailed.file, args: jailed.args, env: { ...hostEnv(), ...jailed.env }, done: jailed.done, canReachAStore: !commandsNeedShield() && holdsAStore(ctx.root) } };
  }
  if (ctx.jail) return { refused: job ? NO_CONTAINER_GIT : NO_JAIL };
  if (commandsNeedShield() && !jailAvailable()) return { refused: NO_SHIELD };
  if (programName(words[0]!) === "git") return { launch: { file: words[0]!, args: words.slice(1), env: ownersEnv(), hardenedGit: true } };
  if (!commandsNeedShield()) return { launch: { file: words[0]!, args: words.slice(1), env: ownersEnv(), canReachAStore: true } };
  const shielded = shield(words[0]!, words.slice(1), ctx.root);
  return { launch: { ...shielded, env: { ...hostEnv(), ...shielded.env } } };
}

function runnerOrRefusal(words: string[], ctx: ToolContext, given?: RunWithSecret): Runner {
  try {
    return runnerFor(words, ctx, given);
  } catch (e) {
    if (e instanceof ShieldRefused) return { refused: e.message };
    throw e;
  }
}

const COMMAND_MAX_BUFFER = 4 * 1024 * 1024;
const REFUSED_CACHE_OF_APPLES_TOOLS = /^\S+: error: couldn't create cache file '\/var\/folders\/[^'\n]*\/xcrun_db-\w+' \(errno=Operation not permitted\)(\n|$)/gm;
const TOO_MUCH_OUTPUT = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";

function runHostGit(root: string, args: string[], options: HardenedGitOptions): Promise<GitRun> {
  return holdGitIn(root, async () => {
    refuseRepositoriesInside(root);
    return captureHardenedGit(root, args, options);
  });
}

export function runProgram(words: string[], ctx: ToolContext, given?: RunWithSecret, going?: { background: Background; inBackground: boolean }): Promise<ToolResult> {
  const runner = runnerOrRefusal(words, ctx, given);
  const timeoutMs = given?.timeoutMs ?? ctx.commandTimeoutMs;
  const hide = ctx.hide ?? ((text: string) => text);
  if ("refused" in runner) return Promise.resolve({ ...fail(runner.refused), ran: false });
  const { launch } = runner;
  if (going && !launch.container && !launch.hardenedGit) {
    return going.background.start(launch, {
      what: commandText(words),
      cwd: ctx.root,
      waitMs: Math.min(FOREGROUND_MS, timeoutMs),
      inBackground: going.inBackground,
      signal: ctx.signal,
      clean: (text) => hide(text.replace(REFUSED_CACHE_OF_APPLES_TOOLS, "").trim()),
      ...(launch.canReachAStore ? { onStart: (child, stop) => noteUnshielded(commandText(words), child, stop) } : {}),
    });
  }
  return new Promise<ToolResult>((resolveFinished) => {
    let cutShort = false;
    const resolveResult = (result: ToolResult) => {
      if (!launch.container || !cutShort) return resolveFinished(result);
      void removeContainer(launch.container.job.runtime, launch.container.name).then(() => resolveFinished(result));
    };
    const finish = (error: ExecFileException | null, stdout: string, stderr: string) => {
      if (given && error?.code as unknown === TOO_MUCH_OUTPUT) return resolveResult(fail("The command printed too much, so its output was dropped: a part cut off in the middle could hold a piece of the secret."));
      const said = [stdout, stderr].map((s) => s.replace(REFUSED_CACHE_OF_APPLES_TOOLS, ""));
      const text = headTail(hide(said.filter((s) => s.trim()).join("\n").trim()), OUTPUT_CHARS);
      if (!error) return resolveResult(ok(text || "(no output)"));
      const e = error;
      cutShort = ctx.signal?.aborted === true || e.killed === true;
      if (ctx.signal?.aborted) return resolveResult(fail("Stopped."));
      if (e.killed) return resolveResult(fail(`${text}\nThe command ran longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`.trim()));
      if (e.code === "ENOENT") return resolveResult({ ...fail(`"${words[0]}" is not installed on this machine.`), ran: false });
      resolveResult(fail(`${text}\nExit code ${typeof e.code === "number" ? e.code : "unknown"}.`.trim()));
    };
    if (launch.hardenedGit) {
      const options = { env: launch.env, signal: ctx.signal, timeoutMs: ctx.commandTimeoutMs, maxBuffer: COMMAND_MAX_BUFFER, killSignal: "SIGKILL" as const, settings: NO_SUBMODULE_RECURSION };
      runHostGit(ctx.root, launch.args, options).then(
        (run) => finish(run.error, run.stdout, run.stderr),
        (e: unknown) => resolveResult(fail(ctx.signal?.aborted ? "Stopped." : e instanceof Error ? e.message : String(e))),
      );
      return;
    }
    const child = execFile(launch.file, launch.args, { cwd: ctx.root, env: launch.env, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: COMMAND_MAX_BUFFER, signal: ctx.signal, windowsHide: true }, finish);
    if (launch.canReachAStore) noteUnshielded(commandText(words), child);
  }).finally(() => launch.done?.());
}

// ---- The tools -------------------------------------------------------------------------

const listFiles: Tool = {
  spec: {
    name: "list_files",
    description: "List the files and folders in a folder of the project. Folders end with /. Start with the project root (path \".\").",
    parameters: { type: "object", properties: { path: { type: "string", description: "Folder, relative to the project root. Default \".\"" } } },
  },
  async run(args, ctx) {
    const dir = resolveInside(ctx.root, str(args, "path", false) || ".");
    if (!statSync(dir).isDirectory()) return fail("That is a file, not a folder.");
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => !HIDDEN_DIRS.has(e.name))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
    const shown = entries.slice(0, LIST_LIMIT);
    return ok(shown.join("\n") + (entries.length > shown.length ? `\n[${entries.length - shown.length} more not shown]` : "") || "(empty folder)");
  },
};

function ends(text: string): string {
  if (text.length <= WHOLE_CHARS) return text;
  const lines = text.split("\n");
  const total = text.endsWith("\n") ? lines.length - 1 : lines.length;
  const upTo = (from: string[], most: number): number => {
    let size = 0;
    const at = from.findIndex((line) => (size += line.length + 1) > most);
    return at === -1 ? from.length : at;
  };
  const first = upTo(lines, START_CHARS);
  const last = upTo([...lines].reverse(), END_CHARS);
  // One very long line has no lines to leave out.
  if (first === 0 || first + last >= lines.length) return clip(text, READ_CHARS);
  return `${lines.slice(0, first).join("\n")}\n[… lines ${first + 1} to ${lines.length - last} of ${total} left out: search_text finds lines in them, offset and limit read them …]\n${lines.slice(lines.length - last).join("\n")}`;
}

const readFile: Tool = {
  spec: {
    name: "read_file",
    description: "Read a text file. Of a long file you get the start and the end: find what matters with search_text, or read on with offset and limit (in lines).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "integer", description: "First line to read, counting from 1." },
        limit: { type: "integer", description: "How many lines to read." },
      },
      required: ["path"],
    },
  },
  async run(args, ctx) {
    const file = resolveInside(ctx.root, str(args, "path"));
    if (!existsSync(file) || !statSync(file).isFile()) return fail("That file does not exist.");
    const read = readFileSync(file, "utf8");
    if (read.includes("\0")) return fail("That looks like a binary file.");
    const text = ctx.hide?.(read) ?? read;
    const offset = int(args, "offset");
    const limit = int(args, "limit");
    if (offset === undefined && limit === undefined) return ok(ends(text) || "(empty file)");
    const lines = text.split("\n");
    const start = Math.max(1, offset ?? 1);
    const picked = lines.slice(start - 1, limit === undefined ? undefined : start - 1 + limit);
    return ok(clip(picked.map((l, i) => `${start + i}\t${l}`).join("\n"), READ_CHARS));
  },
};

const writeFile: Tool = {
  spec: {
    name: "write_file",
    description: "Create a file, or replace a whole file, with the given content. A new file the owner names without a folder goes in the top folder, not beside the files it was made from. For a small change to an existing file use edit_file.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  async run(args, ctx) {
    const file = resolveInside(ctx.root, str(args, "path"));
    let content = str(args, "content");
    if (content.length > WRITE_CHARS) return fail(`That file is longer than ${WRITE_CHARS} characters.`);
    if (existsSync(file) && statSync(file).isDirectory()) return fail("That is a folder.");
    mkdirSync(dirname(file), { recursive: true });
    // Models leave out the line break at the end, which the file had for a reason: programs count and join lines by it.
    if (content && !content.endsWith("\n") && existsSync(file)) content += /\r?\n$/.exec(readFileSync(file, "utf8"))?.[0] ?? "";
    writeFileSync(file, content);
    return ok(`Wrote ${shown(ctx.root, file)} (${content.length} characters).`);
  },
};

type Found = { start: number; end: number; newText: string; note: string } | { problem: string };

const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0];

/** The lines most like the ones asked for, with their numbers, so a model can copy them right the next time. */
function nearest(lines: string[], wanted: string[]): string {
  const key = [...wanted].sort((a, b) => b.trim().length - a.trim().length)[0]?.trim() ?? "";
  const words = new Set(key.split(/\W+/).filter((w) => w.length > 2));
  let best = -1;
  let score = 0;
  lines.forEach((line, i) => {
    const hits = line.split(/\W+/).filter((w) => words.has(w)).length;
    if (hits > score) [best, score] = [i, hits];
  });
  const from = best === -1 ? 0 : Math.max(0, best - 5);
  const part = lines.slice(from, from + Math.max(12, wanted.length + 10)).join("\n");
  return `${best === -1 ? "The file begins" : `The closest part of the file starts at line ${from + 1}`}:\n${clip(part, 1600)}`;
}

function placesOf(wanted: string[], lines: string[]): number[] {
  const fallback = [0];
  for (let i = 1, k = 0; i < wanted.length; i++) {
    while (k && wanted[i] !== wanted[k]) k = fallback[k - 1]!;
    if (wanted[i] === wanted[k]) k++;
    fallback.push(k);
  }
  const places: number[] = [];
  for (let i = 0, k = 0; i < lines.length && places.length < 2; i++) {
    while (k && lines[i] !== wanted[k]) k = fallback[k - 1]!;
    if (lines[i] === wanted[k]) k++;
    if (k === wanted.length) {
      places.push(i - k + 1);
      k = fallback[k - 1]!;
    }
  }
  return places;
}

/** Finds old_text line by line when it is not there exactly: copied line numbers, spaces at line ends, Windows line ends, or the whole block indented differently. */
function findLoosely(text: string, oldText: string, newText: string): Found {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const split = (t: string) => t.replace(/\r?\n$/, "").split(/\r?\n/);
  let wanted = split(oldText);
  let next = split(newText);
  const numbered = /^\s*\d+\t/;
  if (wanted.every((l) => numbered.test(l))) {
    wanted = wanted.map((l) => l.replace(numbered, ""));
    next = next.map((l) => l.replace(numbered, ""));
  }
  const notFound: Found = { problem: `old_text was not found. Copy the lines exactly, including spaces. ${nearest(lines, wanted)}` };
  if (!wanted.some((l) => l.trim())) return notFound;
  let note = "Matched ignoring line numbers and spaces at line ends.";
  let at = placesOf(wanted.map((l) => l.trimEnd()), lines.map((l) => l.trimEnd()));
  if (!at.length) {
    at = placesOf(wanted.map((l) => l.trim()), lines.map((l) => l.trim()));
    const first = wanted.findIndex((l) => l.trim());
    if (at.length === 1) {
      const have = indentOf(lines[at[0]! + first]!);
      const gave = indentOf(wanted[first]!);
      const shifted = (line: string): string | null => (!line.trim() ? "" : line.startsWith(gave) ? have + line.slice(gave.length) : null);
      const moved = next.map(shifted);
      const uniform = wanted.every((l, j) => !l.trim() || shifted(l)?.trimEnd() === lines[at[0]! + j]!.trimEnd());
      if (!uniform || moved.includes(null)) return notFound;
      next = moved as string[];
      note = "Matched with different indentation; the new text was indented to fit.";
    }
  }
  if (!at.length) return notFound;
  if (at.length > 1) return { problem: "old_text appears more than once. Add surrounding lines so it matches once." };
  const offsets = [0];
  for (const m of text.matchAll(/\r?\n/g)) offsets.push(m.index + m[0].length);
  const last = at[0]! + wanted.length - 1;
  const start = offsets[at[0]!]!;
  return { start, end: offsets[last]! + lines[last]!.length, newText: next.join(eol), note };
}

const editFile: Tool = {
  spec: {
    name: "edit_file",
    description: "Change part of an existing file: replace old_text, which must appear exactly once, with new_text. Include enough surrounding lines to make old_text unique, or set replace_all to change every place.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean", description: "Replace every exact match instead of one." } },
      required: ["path", "old_text", "new_text"],
    },
  },
  async run(args, ctx) {
    const file = resolveInside(ctx.root, str(args, "path"));
    const oldText = str(args, "old_text");
    const newText = str(args, "new_text");
    if (!oldText) return fail("old_text is empty. To create a file use write_file.");
    if (!existsSync(file) || !statSync(file).isFile()) return fail("That file does not exist. To create it use write_file.");
    const text = readFileSync(file, "utf8");
    const first = text.indexOf(oldText);
    let next: string;
    let note = "";
    if (first === -1) {
      const found = findLoosely(text, oldText, newText);
      if ("problem" in found) return fail(found.problem);
      next = text.slice(0, found.start) + found.newText + text.slice(found.end);
      note = ` ${found.note}`;
    } else if (args.replace_all === true) {
      const parts = text.split(oldText);
      next = parts.join(newText);
      note = ` ${parts.length - 1} ${parts.length === 2 ? "place" : "places"}.`;
    } else {
      if (text.indexOf(oldText, first + 1) !== -1) return fail("old_text appears more than once. Add surrounding lines so it matches once, or set replace_all.");
      next = text.slice(0, first) + newText + text.slice(first + oldText.length);
    }
    if (next.length > WRITE_CHARS) return fail(`The file would be longer than ${WRITE_CHARS} characters.`);
    writeFileSync(file, next);
    return ok(`Edited ${shown(ctx.root, file)}.${note}`);
  },
};

interface RunCommandOptions {
  /** Where commands that take long go on. Without it a command is stopped when its time is up. */
  background?: Background;
  /** Why the last command was refused, when a check refused it and not the owner. */
  whyNot?: () => string | undefined;
}

const ONE_PROGRAM = 'Run one program in the project folder and see its output, for example "npm test" or "python3 -m pytest".';
const NO_SHELL = "There is no shell: no pipes, redirects, && or $variables. Only some programs are allowed; the error lists them.";
const WITH_SHELL = "A shell line with pipes, && or redirects works too. The owner may be asked first about anything unusual, so keep to plain commands where they do.";
const LONG_ONES = "A command that takes long goes on in the background; for a server, set background to true so you can try it out.";
const FOREGROUND_MS = 60_000;
const HAS_SHELL = process.platform !== "win32";

/** The line as it should run, and what to ask first, if anything. Someone has to be there to be asked. */
function readLine(command: string, ctx: ToolContext): { words: string[]; ask?: { command: string; tier: CommandClass["tier"]; reason: string } } {
  let plainly: CommandClass;
  try {
    plainly = classifyCommand(command, ctx.policy);
  } catch (e) {
    // Git keeps its own rules: a line that is one git command is told what to change.
    if (!HAS_SHELL || !ctx.approve || !command.trim() || (programName(command.trim().split(/\s+/)[0]!) === "git" && !hasShellSyntax(command))) throw e;
    const own = withoutOwnFolder(command, ctx.root);
    if (own !== command) return readLine(own, ctx);
    const words = ["sh", "-c", command];
    if (isOrdinaryLine(command, ctx.policy)) return { words };
    const { tier, reason } = classifyCommand(asShell(command), ctx.policy);
    return { words, ask: { command: asShell(command), tier: tier === "allowlisted" ? "outside" : tier, reason: tier === "publish" && reason ? publishReason(command) : "It is a shell line, or it uses something outside this folder." } };
  }
  const { words, tier, reason } = plainly;
  return reason === null ? { words } : { words, ask: { command, tier, reason } };
}

function hasShellSyntax(command: string): boolean {
  try {
    splitCommand(command);
    return false;
  } catch {
    return true;
  }
}

/** Models often write the folder they are in as a full path. */
function withoutOwnFolder(command: string, root: string): string {
  return [...new Set([realpathSync(root), root])].reduce((line, folder) => line.replace(new RegExp(`(^|[\\s'"=])${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/?)(?=([\\s'"]|$)?)`, "g"), (whole, before: string, slash: string, end: string | undefined) => (end !== undefined ? `${before}.` : slash ? before : whole)), command);
}

export function createRunCommand({ background, whyNot }: RunCommandOptions = {}): Tool {
  return {
    spec: {
      name: "run_command",
      description: background ? `${ONE_PROGRAM} ${HAS_SHELL ? WITH_SHELL : NO_SHELL} ${LONG_ONES}` : `${ONE_PROGRAM} ${NO_SHELL}`,
      parameters: {
        type: "object",
        properties: { command: { type: "string" }, ...(background ? { background: { type: "boolean", description: "Leave it running and carry on, for a server or a watcher." } } : {}) },
        required: ["command"],
      },
    },
    async run(args, ctx) {
      const command = str(args, "command");
      const line = background ? readLine(command, ctx) : plainLine(command, ctx);
      if (line.ask) {
        if (!ctx.approve) throw new Error(line.ask.reason);
        if (!(await ctx.approve({ ...line.ask, program: true }))) {
          const why = whyNot?.();
          return { ...fail(why === undefined ? `The owner did not approve "${command}". Use an allowed program or change approach.` : `The safety check did not allow "${command}". ${why} Do it in a way that meets this, or leave it and say so at the end.`), ran: false };
        }
      }
      return runProgram(line.words, ctx, undefined, background && { background, inBackground: args.background === true });
    },
  };
}

function plainLine(command: string, ctx: ToolContext): ReturnType<typeof readLine> {
  const { words, tier, reason } = classifyCommand(command, ctx.policy);
  return reason === null ? { words } : { words, ask: { command, tier, reason } };
}

const runCommand = createRunCommand();

export const TOOLS: Tool[] = [listFiles, readFile, writeFile, editFile, runCommand];

export { join as joinPath };
