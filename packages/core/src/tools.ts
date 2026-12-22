import { execFile, type ExecFileException } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { containerName, NO_CONTAINER_GIT, removeContainer, runArgs, type JobContainer } from "./containers.js";
import { captureHardenedGit, holdGitIn, NO_SUBMODULE_RECURSION, watchGitFilesDuring, type GitRun, type HardenedGitOptions } from "./git-hardening.js";
import { jail, jailAvailable, NO_JAIL } from "./jail.js";
import type { ToolSpec } from "./llm.js";
import { isPublishCommand, programName, publishReason, type Tier } from "./safety.js";
import { refuseRepositoriesInside } from "./sandbox.js";

export interface ToolResult {
  ok: boolean;
  output: string;
  /** False for a command that never started, such as one the owner refused. */
  ran?: false;
}

export interface ToolContext {
  /** The job's worktree. Every path a tool touches must stay inside it. */
  root: string;
  signal?: AbortSignal;
  policy: CommandPolicy;
  commandTimeoutMs: number;
  /** When set, a command outside the allowlist is put to the owner instead of refused. */
  approve?: ApproveFn;
  /** Nobody is watching: commands run in the sandbox, including ones the owner approved. */
  jail?: boolean;
  container?: JobContainer;
}

export interface Tool {
  spec: ToolSpec;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export const READ_CHARS = 30_000;
const WRITE_CHARS = 200_000;
const LIST_LIMIT = 300;
const OUTPUT_CHARS = 8_000;
export const HIDDEN_DIRS = new Set([".git", "node_modules"]);

export const fail = (output: string): ToolResult => ({ ok: false, output });
export const ok = (output: string): ToolResult => ({ ok: true, output });

export function str(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (typeof v === "string") return v;
  if (!required && v === undefined) return "";
  throw new Error(`"${key}" must be text`);
}

export function int(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`"${key}" must be a whole number`);
  return v;
}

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
  const followed = join(realpathSync(probe), relative(probe, abs));
  if (!inside(realRoot, realpathSync(probe))) throw new Error(`"${given}" leads outside the job's folder.`);
  const first = relative(realRoot, abs).split(sep)[0];
  if (isGitFolderName(first) || isGitFolderName(relative(realRoot, followed).split(sep)[0])) throw new Error("The .git folder is off limits.");
  return abs;
}

/** A path for the model to read: relative to the job's folder, whatever symlinks the folder sits behind. */
const shown = (root: string, file: string): string => relative(realpathSync(root), file).split(sep).join("/") || ".";

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text);

/** Keeps the start and the end of long output, where errors and summaries usually are. */
function headTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[… ${text.length - max} characters left out …]\n${text.slice(-half)}`;
}

// ---- Commands -------------------------------------------------------------------------

/**
 * Which programs a job may run, and for some, which first argument. There is no shell, so
 * pipes, redirects and substitutions do not exist. These programs still run as the service's
 * user, and a project's own tests can run any code: this limits mistakes, not a hostile project.
 */
export interface CommandPolicy {
  allow: Record<string, string[] | true>;
}

/** Asked before a command outside the allowlist runs. Resolves true to run it. */
export type ApproveFn = (request: { command: string; reason: string; tier?: Tier; pin?: (addresses: string[]) => void }) => Promise<boolean>;

export interface CommandClass {
  words: string[];
  tier: Extract<Tier, "allowlisted" | "outside" | "publish">;
  reason: string | null;
}

export function classifyCommand(command: string, policy: CommandPolicy): CommandClass {
  const words = splitCommand(command);
  const outside = checkCommand(words, policy);
  if (isPublishCommand(words)) return { words, tier: "publish", reason: [outside, publishReason(command)].filter(Boolean).join(" ") };
  return outside ? { words, tier: "outside", reason: outside } : { words, tier: "allowlisted", reason: null };
}

/**
 * Names models commonly use instead of ours. Applied only when the real name is missing, so a
 * correct call is never changed. Small and abliterated models are the reason this exists.
 */
const ARG_ALIASES: Record<string, Record<string, string>> = {
  write_file: { new_text: "content", text: "content", contents: "content", file_text: "content", file: "path", filename: "path", file_path: "path" },
  edit_file: { file: "path", filename: "path", file_path: "path", old: "old_text", old_string: "old_text", new: "new_text", new_string: "new_text" },
  read_file: { file: "path", filename: "path", file_path: "path" },
  list_files: { dir: "path", directory: "path", folder: "path" },
  run_command: { cmd: "command", shell_command: "command" },
};

export function normalizeArgs(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const aliases = ARG_ALIASES[tool];
  if (!aliases) return args;
  const out = { ...args };
  for (const [alias, real] of Object.entries(aliases)) {
    if (alias in out && !(real in out)) {
      out[real] = out[alias];
      delete out[alias];
    }
  }
  return out;
}

export const DEFAULT_COMMAND_POLICY: CommandPolicy = {
  allow: {
    node: true,
    python: true,
    python3: true,
    pytest: true,
    vitest: true,
    tsc: true,
    make: true,
    ls: true,
    cat: true,
    head: true,
    tail: true,
    wc: true,
    grep: true,
    rg: true,
    npm: ["test", "t", "run", "run-script", "ls"],
    cargo: ["test", "check", "build", "fmt", "clippy"],
    go: ["test", "build", "vet", "fmt"],
    git: ["status", "diff", "log", "show", "ls-files", "grep", "rev-parse"],
  },
};

const SHELL_CHARS = new Set([";", "|", "&", "<", ">", "`", "$", "(", ")", "\\", "\n", "\r"]);

/** Splits a command into words, honouring quotes, and refuses anything a shell would act on. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === " " || ch === "\t") {
      if (started || word) words.push(word);
      word = "";
      started = false;
    } else if (SHELL_CHARS.has(ch)) {
      throw new Error(`Shell syntax ("${ch.trim() || "\\n"}") is not available. Run one program with plain arguments.`);
    } else {
      word += ch;
    }
  }
  if (quote) throw new Error("A quote is not closed.");
  if (started || word) words.push(word);
  return words;
}

const OPENS_FILES_IN_A_PROGRAM = /^(-[^-]*O|--op)/;
const GIT_OPTIONS_WITH_A_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const GIT_OPTIONS_ALLOWED_BEFORE_THE_SUBCOMMAND = new Set(["--no-pager", "--version"]);

function gitSubcommandAt(words: string[]): number {
  let i = 1;
  while (i < words.length && words[i]!.startsWith("-")) i += GIT_OPTIONS_WITH_A_VALUE.has(words[i]!) ? 2 : 1;
  return i;
}

function refuseGitOptionsBeforeTheSubcommand(words: string[]): void {
  const option = words.slice(1, gitSubcommandAt(words)).find((word) => word.startsWith("-") && !GIT_OPTIONS_ALLOWED_BEFORE_THE_SUBCOMMAND.has(word));
  if (option === undefined) return;
  throw new Error(`git options before the subcommand ("${option.split("=")[0]}") are not allowed: Annex runs git in the job's folder with its own settings. Put the subcommand first, for example "git diff --stat".`);
}

/**
 * Refuses what no approval can fix (paths outside the folder, git flags that write elsewhere).
 * Returns why the command is outside the allowlist, or null when it is on it.
 */
function checkCommand(words: string[], policy: CommandPolicy): string | null {
  const program = words[0];
  if (!program) throw new Error("The command is empty.");
  if (program.includes("/") || program.includes("\\")) throw new Error("Give a program name, not a path.");
  let outside: string | null = null;
  const rule = policy.allow[program];
  if (rule === undefined) {
    outside = `"${program}" is not on the allowed list (${Object.keys(policy.allow).sort().join(", ")}).`;
  } else if (rule !== true && !rule.includes(words[1] ?? "")) {
    outside = `"${program} ${words[1] ?? ""}" is not allowed. ${program} may only run: ${rule.join(", ")}.`;
  }
  const isGit = programName(program) === "git";
  const runsGitGrep = isGit && words[gitSubcommandAt(words)] === "grep";
  for (const arg of words.slice(1)) {
    if (arg.startsWith("~") || isAbsolute(arg) || arg.split(/[\\/]/).includes("..")) {
      throw new Error(`The argument "${arg}" points outside the job's folder.`);
    }
    if (isGit && /^--(output|exec-path|upload-pack|receive-pack)/.test(arg)) throw new Error(`git ${arg.split("=")[0]} is not allowed.`);
    if (runsGitGrep && OPENS_FILES_IN_A_PROGRAM.test(arg)) throw new Error("git grep may not open files in another program (-O).");
  }
  if (isGit) refuseGitOptionsBeforeTheSubcommand(words);
  return outside;
}

const HOST_ONLY_PROGRAMS = new Set(["git"]);

interface Launch {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  container?: { job: JobContainer; name: string };
  done?: () => void;
  hardenedGit?: boolean;
}

function hostEnv(): Record<string, string> {
  const env: Record<string, string> = { CI: "1", LANG: process.env.LANG ?? "C.UTF-8" };
  for (const key of ["PATH", "HOME", "TMPDIR", "SystemRoot"]) {
    const v = process.env[key];
    if (v) env[key] = v;
  }
  return env;
}

type Runner = { launch: Launch } | { refused: string };

function containerLaunch(words: string[], ctx: ToolContext, job: JobContainer): Launch {
  const name = containerName(job.taskId);
  const args = runArgs(job, realpathSync(ctx.root), name, words);
  const watch = watchGitFilesDuring(ctx.root);
  return { file: job.runtime.command, args, env: process.env, container: { job, name }, done: watch.finish };
}

function runnerFor(words: string[], ctx: ToolContext): Runner {
  const job = ctx.container;
  const inContainer = job !== undefined && !HOST_ONLY_PROGRAMS.has(programName(words[0]!));
  if (inContainer) return { launch: containerLaunch(words, ctx, job) };
  if (ctx.jail && jailAvailable()) {
    const jailed = jail(words[0]!, words.slice(1), ctx.root);
    return { launch: { file: jailed.file, args: jailed.args, env: { ...hostEnv(), ...jailed.env }, done: jailed.done } };
  }
  if (ctx.jail) return { refused: job ? NO_CONTAINER_GIT : NO_JAIL };
  return { launch: { file: words[0]!, args: words.slice(1), env: hostEnv(), hardenedGit: programName(words[0]!) === "git" } };
}

const COMMAND_MAX_BUFFER = 4 * 1024 * 1024;

function runHostGit(root: string, args: string[], options: HardenedGitOptions): Promise<GitRun> {
  return holdGitIn(root, async () => {
    refuseRepositoriesInside(root);
    return captureHardenedGit(root, args, options);
  });
}

function runProgram(words: string[], ctx: ToolContext): Promise<ToolResult> {
  const runner = runnerFor(words, ctx);
  if ("refused" in runner) return Promise.resolve({ ...fail(runner.refused), ran: false });
  const { launch } = runner;
  return new Promise<ToolResult>((resolveFinished) => {
    let cutShort = false;
    const resolveResult = (result: ToolResult) => {
      if (!launch.container || !cutShort) return resolveFinished(result);
      void removeContainer(launch.container.job.runtime, launch.container.name).then(() => resolveFinished(result));
    };
    const finish = (error: ExecFileException | null, stdout: string, stderr: string) => {
      const text = headTail([stdout, stderr].filter((s) => s.trim()).join("\n").trim(), OUTPUT_CHARS);
      if (!error) return resolveResult(ok(text || "(no output)"));
      const e = error;
      cutShort = ctx.signal?.aborted === true || e.killed === true;
      if (ctx.signal?.aborted) return resolveResult(fail("Stopped."));
      if (e.killed) return resolveResult(fail(`${text}\nThe command ran longer than ${Math.round(ctx.commandTimeoutMs / 1000)} seconds and was stopped.`.trim()));
      if (e.code === "ENOENT") return resolveResult({ ...fail(`"${launch.file}" is not installed on this machine.`), ran: false });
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
    execFile(launch.file, launch.args, { cwd: ctx.root, env: launch.env, timeout: ctx.commandTimeoutMs, killSignal: "SIGKILL", maxBuffer: COMMAND_MAX_BUFFER, signal: ctx.signal, windowsHide: true }, finish);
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

const readFile: Tool = {
  spec: {
    name: "read_file",
    description: "Read a text file. Long files are cut; use offset and limit (in lines) to read further.",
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
    const text = readFileSync(file, "utf8");
    if (text.includes("\0")) return fail("That looks like a binary file.");
    const offset = int(args, "offset");
    const limit = int(args, "limit");
    if (offset === undefined && limit === undefined) return ok(clip(text, READ_CHARS) || "(empty file)");
    const lines = text.split("\n");
    const start = Math.max(1, offset ?? 1);
    const picked = lines.slice(start - 1, limit === undefined ? undefined : start - 1 + limit);
    return ok(clip(picked.map((l, i) => `${start + i}\t${l}`).join("\n"), READ_CHARS));
  },
};

const writeFile: Tool = {
  spec: {
    name: "write_file",
    description: "Create a file, or replace a whole file, with the given content. For a small change to an existing file use edit_file.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  async run(args, ctx) {
    const file = resolveInside(ctx.root, str(args, "path"));
    const content = str(args, "content");
    if (content.length > WRITE_CHARS) return fail(`That file is longer than ${WRITE_CHARS} characters.`);
    if (existsSync(file) && statSync(file).isDirectory()) return fail("That is a folder.");
    mkdirSync(dirname(file), { recursive: true });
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

/** The first two places where these lines stand in the text, in one pass: a file of like lines must not take minutes. */
function placesOf(wanted: string[], lines: string[]): number[] {
  const fallback = [0]; // how much of the start of wanted still fits when the next line doesn't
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
    next = next.map((l) => l.replace(numbered, "")); // a line that was added may have no number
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

const runCommand: Tool = {
  spec: {
    name: "run_command",
    description:
      "Run one program in the project folder and see its output, for example \"npm test\" or \"python3 -m pytest\". There is no shell: no pipes, redirects, && or $variables. Only some programs are allowed; the error lists them.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  },
  async run(args, ctx) {
    const command = str(args, "command");
    const { words, tier, reason } = classifyCommand(command, ctx.policy);
    if (reason !== null) {
      if (!ctx.approve) throw new Error(reason);
      if (!(await ctx.approve({ command, reason, tier }))) return { ...fail(`The owner did not approve "${command}". Use an allowed program or change approach.`), ran: false };
    }
    return runProgram(words, ctx);
  },
};

export const TOOLS: Tool[] = [listFiles, readFile, writeFile, editFile, runCommand];

/** A short line for the timeline: the tool and its main argument. */
export function describeCall(name: string, args: Record<string, unknown>): string {
  const key = ["command", "path", "url", "query", "pattern", "name", "text", "note", "id"].find((k) => typeof args[k] === "string" && (args[k] as string).trim());
  const main = key ? (args[key] as string).replace(/\s+/g, " ").trim() : "";
  return clip(`${name}${main ? ` ${main}` : ""}`, 160);
}

export { join as joinPath };
