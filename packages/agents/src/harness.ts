import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { leadingOptionsEnd, programName } from "./safety.js";
import { ModelHttpError, type AgentMessage } from "./turns.js";

/** The parts of the agent loop that are rules rather than plumbing: when to try again, when a model is going round in circles, and what counts as checked. */

// ---- trying again --------------------------------------------------------------------------

const RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
const LONGEST_WAIT_MS = 60_000;
export const RETRY_WAITS_MS = [1_000, 4_000, 12_000];

const statusOf = (e: unknown): number | undefined => {
  if (e instanceof ModelHttpError) return e.status;
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status === "number") return status;
  // The Claude and Gemini adapters put the status in their message.
  const said = e instanceof Error ? /\bHTTP (\d{3})\b/.exec(e.message)?.[1] : undefined;
  return said === undefined ? undefined : Number(said);
};

/** A failure that often goes away by itself: a dropped connection, a busy server, a rate limit. */
export function isTransient(e: unknown): boolean {
  const status = statusOf(e);
  if (status !== undefined) return RETRY_STATUSES.has(status);
  if (!(e instanceof Error) || e.name === "AbortError" || e.name === "TimeoutError") return false;
  const code = (e.cause as { code?: unknown } | undefined)?.code ?? (e as NodeJS.ErrnoException).code;
  if (typeof code === "string" && /^(ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) return true;
  return /^(fetch failed|terminated)$|ended before it said anything/i.test(e.message);
}

/** The model server refused because the conversation is longer than it can hold. */
export function isContextOverflow(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const status = statusOf(e);
  if (status !== undefined && status !== 400 && status !== 413 && status !== 500) return false;
  return /context (length|size|window)|exceed\w* (the )?(available |maximum )?context|maximum context|prompt is too long|too many tokens/i.test(e.message);
}

/** How long to wait before try number `attempt` (from 0), or null to give up. A server that asks for a longer wait than we keep the owner waiting is not retried. */
export function retryWait(e: unknown, attempt: number, waits = RETRY_WAITS_MS): number | null {
  const planned = waits[attempt];
  if (planned === undefined || !isTransient(e)) return null;
  const asked = e instanceof ModelHttpError ? e.retryAfterMs : undefined;
  if (asked === undefined) return planned;
  return asked > LONGEST_WAIT_MS ? null : Math.max(planned, asked);
}

// ---- going round in circles ----------------------------------------------------------------

export const REPEATS_BEFORE_A_NOTE = 3;
export const REPEATS_BEFORE_STOPPING = 5;

/** Counts identical calls that give identical results. Any change to a file or a different result starts the count again. */
export class RepeatWatch {
  private seen = new Map<string, { output: string; count: number }>();

  /** How many times in a row this call has now given this result. */
  note(name: string, args: Record<string, unknown>, output: string): number {
    const key = `${name} ${JSON.stringify(args)}`;
    const before = this.seen.get(key);
    const count = before?.output === output ? before.count + 1 : 1;
    this.seen.set(key, { output, count });
    return count;
  }

  /** The files changed, so running the same thing again is fair. */
  reset(): void {
    this.seen.clear();
  }
}

export const repeatNote = (count: number): string =>
  `\n[You have made this exact call ${count} times and got the same result. Doing it again will not help: try something different, or say what is blocking you.]`;

// ---- checks --------------------------------------------------------------------------------

export type CheckState = "passed" | "failed" | "not_run" | "unknown";

export interface CheckReport {
  state: CheckState;
  /** The last check that ran after the last change. */
  command?: string;
  was?: "passed" | "failed";
  after?: string;
}

const NOT_CODE = new Set([".md", ".mdx", ".txt", ".rst", ".adoc", ".csv", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"]);
export const isCodeFile = (path: string): boolean => !NOT_CODE.has(extname(path).toLowerCase());

const CHECK_SCRIPTS = ["check", "test", "typecheck", "lint", "build"];
const CHECK_PROGRAMS = new Set(["pytest", "unittest", "vitest", "jest", "mocha", "tsc", "eslint", "ruff", "mypy", "phpunit", "rspec", "ctest", "tox", "nox"]);
const CHECK_WORD = /(^|[:._/-])(test|tests|check|checks|verify|lint|typecheck|build|clippy|vet|spec)([:._/-]|$)/i;
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const TAKES_A_SUBCOMMAND = new Set(["cargo", "go", "dotnet", "swift", "mix", "deno"]);
const TAKES_TARGETS = new Set(["make", "just", "gradle", "gradlew", "mvn"]);
const RUNS_A_FILE = new Set(["node", "python", "python3", "ruby", "php"]);
const RUNS_A_PROGRAM = new Set(["npx", "bunx"]);
const RUNS_AFTER_RUN = new Set(["uv", "poetry"]);
const HAS_COMMANDS_OF_ITS_OWN = /(^|\/)(manage\.py|artisan)$/;
const ONLY_ASKS = /^(--version|-V|--help|-h|--list|--list-?[tT]ests|-list|--collect-only|--co|--show-?[cC]onfig|--print-config|--init|--dry-run|--just-print|--no-run|--if-present)(=|$)/;
const NOT_A_RUN = new Set(["list", "init", "clean", "rule", "config", "format", "help", "version"]);
const VERBOSE_NOT_VERSION = new Set(["pytest", "unittest"]);
const TAKES_CODE = new Set(["-e", "-p", "-c", "--eval", "--print"]);

const words = (command: string): string[] => command.trim().split(/\s+/);

function isCheck([first = "", ...rest]: string[]): boolean {
  const program = programName(first);
  const at = leadingOptionsEnd(program, rest);
  const [sub = "", ...after] = rest.slice(at);
  if (rest.length === 1 && rest[0] === "-v" && !VERBOSE_NOT_VERSION.has(program)) return false;
  if (CHECK_PROGRAMS.has(program)) return !NOT_A_RUN.has(rest[0] ?? "") || rest.includes("--check");
  if (TAKES_TARGETS.has(program)) return !(program === "make" && rest.includes("-n")) && rest.some((w) => !w.startsWith("-") && CHECK_WORD.test(w));
  if (TAKES_A_SUBCOMMAND.has(program)) return CHECK_WORD.test(sub) || (sub === "fmt" && after.includes("--check"));
  if (RUNS_A_PROGRAM.has(program)) return isCheck(rest.slice(at));
  if (RUNS_AFTER_RUN.has(program)) return sub === "run" && isCheck(after.slice(leadingOptionsEnd("", after)));
  if (PACKAGE_RUNNERS.has(program)) {
    if (sub === "run" || sub === "run-script") return CHECK_WORD.test(after[leadingOptionsEnd(program, after)] ?? "");
    if (sub === "workspace") return isCheck([first, ...after.slice(1)]);
    if (sub === "exec" || sub === "x") return isCheck(after.slice(leadingOptionsEnd("", after)));
    return sub === "t" || CHECK_WORD.test(sub) || (program !== "npm" && CHECK_PROGRAMS.has(sub) && isCheck([sub, ...after]));
  }
  if (!RUNS_A_FILE.has(program)) return false;
  const options = rest.slice(0, at);
  if (program.startsWith("python") && options.at(-1) === "-m") return isCheck([sub, ...after]);
  if (program === "node" && (options.includes("--test") || options.includes("--check"))) return true;
  if (options.some((w) => TAKES_CODE.has(w))) return false;
  return CHECK_WORD.test(sub) || CHECK_PROGRAMS.has(programName(sub)) || (HAS_COMMANDS_OF_ITS_OWN.test(sub) && CHECK_WORD.test(after[0] ?? ""));
}

/** Whether a command tests, builds or lints the project, as opposed to looking around. */
export const isCheckCommand = (command: string): boolean => !words(command).some((w) => ONLY_ASKS.test(w)) && isCheck(words(command));

const LOOKING_PROGRAMS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "pwd", "which", "echo", "date", "uname", "stat", "file", "du", "df"]);
const LOOKING_SUBCOMMANDS: Record<string, string[]> = {
  git: ["status", "diff", "log", "show", "ls-files", "grep", "rev-parse", "blame"],
  npm: ["ls", "list", "view", "why", "explain", "outdated"],
};
const ASKS_FOR_HELP = new Set(["--version", "--help", "-V", "-h", "-v"]);

function onlyLooks(command: string): boolean {
  const [first = "", ...rest] = words(command);
  const program = programName(first);
  if (LOOKING_PROGRAMS.has(program)) return true;
  if (LOOKING_SUBCOMMANDS[program]?.includes(rest[leadingOptionsEnd(program, rest)] ?? "")) return !rest.some((w) => w.startsWith("--output"));
  if (rest.length === 1 && ASKS_FOR_HELP.has(rest[0]!)) return CHECK_PROGRAMS.has(program) || PACKAGE_RUNNERS.has(program) || RUNS_A_FILE.has(program);
  return rest.some((w) => ASKS_FOR_HELP.has(w)) && isCheck([first, ...rest.filter((w) => !ASKS_FOR_HELP.has(w))]);
}

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** The checks a project seems to have, best first. Only fixed command names come out of here, never text from the project. */
export function projectChecks(root: string): string[] {
  const out: string[] = [];
  try {
    const scripts = (JSON.parse(read(join(root, "package.json")) || "{}") as { scripts?: Record<string, unknown> }).scripts ?? {};
    for (const name of CHECK_SCRIPTS) {
      const script = scripts[name];
      if (typeof script !== "string" || /no test specified/.test(script)) continue;
      out.push(name === "test" ? "npm test" : `npm run ${name}`);
    }
  } catch {
    /* a broken package.json names no checks */
  }
  if (existsSync(join(root, "Cargo.toml"))) out.push("cargo test");
  if (existsSync(join(root, "go.mod"))) out.push("go test ./...");
  if (["pytest.ini", "conftest.py", "tests/conftest.py"].some((f) => existsSync(join(root, f))) || /\bpytest\b/.test(read(join(root, "pyproject.toml")))) out.push("python3 -m pytest");
  for (const name of ["check", "test"]) if (new RegExp(`^${name}\\s*:`, "m").test(read(join(root, "Makefile")))) out.push(`make ${name}`);
  return out;
}

/** "node --test test/": newer versions of Node take the folder for a file and run no test at all. */
export function neverStarted(command: string, output: string): boolean {
  const [program = "", ...rest] = words(command);
  if (programName(program) !== "node" || !rest.includes("--test")) return false;
  const missing = /Cannot find module '([^']+)'/.exec(output)?.[1]?.replace(/\\/g, "/");
  return missing !== undefined && /^\s*(?:ℹ|#) pass 0\b/m.test(output) && rest.some((w) => !w.startsWith("-") && missing.endsWith(`/${w.replace(/^["']|["']$/g, "").replace(/^\.\//, "").replace(/\/+$/, "")}`));
}
export const NEVER_STARTED = "\n[No test ran: this version of Node takes that folder for a file. Use node --test without it, or the project's own test script.]";

/** Follows what was changed and what was run, so "it works" is something the harness saw and not something the model said. */
export class CheckWatch {
  private changed = false;
  private last: { command: string; ok: boolean } | undefined;
  private failing = new Set<string>();
  private after: string | undefined;

  note(tool: string, args: Record<string, unknown>, ok: boolean, output = ""): void {
    if (tool === "write_file" || tool === "edit_file") {
      if (!ok || !isCodeFile(String(args.path ?? ""))) return;
      this.changed = true;
      this.last = undefined;
      this.forget();
      return;
    }
    const command = tool === "run_command" ? String(args.command ?? "").trim() : "";
    if (!ok && neverStarted(command, output)) return;
    if (isCheckCommand(command)) {
      if (this.after) this.forget();
      this.last = { command, ok };
      if (ok) this.failing.delete(command);
      else this.failing.add(command);
    } else if (command ? !onlyLooks(command) : tool.startsWith("mcp_")) this.after ??= command || tool;
  }

  private forget(): void {
    this.failing.clear();
    this.after = undefined;
  }

  /** Null when no code was changed: there is nothing to check. */
  report(): CheckReport | null {
    return this.changed ? (this.ran() ?? { state: "not_run" }) : null;
  }

  /** The last check that ran and whether it still counts, also when this run changed no code. Null when none ran. */
  ran(): CheckReport | null {
    if (!this.last) return null;
    if (this.after) return { state: "unknown", command: this.last.command, was: this.last.ok ? "passed" : "failed", after: this.after };
    const [failed] = this.failing;
    return failed === undefined ? { state: "passed", command: this.last.command } : { state: "failed", command: failed };
  }
}

/** What to tell a model that says it is finished, or null to believe it. */
export function finishNudge(report: CheckReport | null, checks: string[]): string | null {
  if (report?.state === "failed") return `You are finishing, but this check failed and has not passed since: ${report.command}. Fix the cause and run it again. If it failed before your change or you cannot fix it, say so plainly.`;
  if (report?.state === "unknown") return `You ran ${report.after} after the last check, and it may have changed code. Run ${report.command} again with run_command, fix what it finds, then finish. If it cannot run here, say so.`;
  if (report?.state === "not_run" && checks.length) return `You changed code and have not run a check since. This project has: ${checks.slice(0, 3).join(", ")}. Run the one that fits with run_command, fix what it finds, then finish. If it cannot run here, say so.`;
  return null;
}

export function describeChecks(report: CheckReport | null): string {
  if (!report) return "";
  if (report.state === "not_run") return "No check was run after the last change.";
  if (report.state === "unknown") return `Not known: ${report.command} ${report.was}, but ${report.after} ran after it and may have changed the code.`;
  return report.state === "passed" ? `Checked: ${report.command} passed.` : `Not passing: ${report.command} failed.`;
}

// ---- room in the conversation --------------------------------------------------------------

const DROPPED = "[older output removed to save space; call the tool again if you need it]";
const WORTH_DROPPING_CHARS = 600;

/** Empties old tool results, which are the bulk of a long session and can be fetched again. Newest `keep` messages stay whole. Changes the list in place. */
export function dropOldOutput(messages: AgentMessage[], keep = 8): number {
  let saved = 0;
  for (let i = 1; i < messages.length - keep; i++) {
    const m = messages[i]!;
    if (m.role !== "tool" || m.content.length <= WORTH_DROPPING_CHARS) continue;
    const next = `${m.content.slice(0, 200)}\n${DROPPED}`;
    saved += m.content.length - next.length;
    messages[i] = { ...m, content: next };
  }
  return saved;
}

/** The longest single tool result a model of this size should be given: a quarter of its context. */
export function resultLimit(contextTokens: number | undefined): number {
  return contextTokens ? Math.max(4_000, Math.floor(contextTokens * 3.5 * 0.25)) : Number.POSITIVE_INFINITY;
}
