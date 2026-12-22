import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { ModelHttpError, type AgentMessage } from "./llm.js";
import { programName } from "./safety.js";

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

export type CheckState = "passed" | "failed" | "not_run";

export interface CheckReport {
  state: CheckState;
  /** The last check that ran after the last change. */
  command?: string;
}

const NOT_CODE = new Set([".md", ".mdx", ".txt", ".rst", ".adoc", ".csv", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"]);
const isCode = (path: string): boolean => !NOT_CODE.has(extname(path).toLowerCase());

const CHECK_SCRIPTS = ["check", "test", "typecheck", "lint", "build"];
const CHECK_PROGRAMS = new Set(["pytest", "vitest", "jest", "mocha", "tsc", "eslint", "ruff", "mypy", "phpunit", "rspec", "ctest"]);
const CHECK_WORD = /(^|[:._/-])(test|tests|check|checks|verify|lint|typecheck|build|clippy|vet|spec)([:._/-]|$)/i;
const RUNS_A_CHECK = new Set(["npm", "pnpm", "yarn", "bun", "deno", "cargo", "go", "make", "just", "gradle", "gradlew", "mvn", "dotnet", "swift", "mix", "node", "python", "python3", "ruby", "php", "npx", "uv", "poetry", "tox", "nox"]);
const ONLY_ASKS = /^(--version|-v|-V|--help|-h|help|version)$/;

/** Whether a command tests, builds or lints the project, as opposed to looking around. */
export function isCheckCommand(command: string): boolean {
  const words = command.trim().split(/\s+/);
  const program = programName(words[0] ?? "");
  const rest = words.slice(1);
  if (rest.length === 1 && ONLY_ASKS.test(rest[0]!)) return false;
  if (CHECK_PROGRAMS.has(program)) return true;
  if (!RUNS_A_CHECK.has(program)) return false;
  if (program === "npm" && rest[0] === "t") return true;
  if (program === "node" && rest.includes("--test")) return true;
  return rest.some((word) => CHECK_PROGRAMS.has(word) || CHECK_WORD.test(word));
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

/** Follows what was changed and what was run, so "it works" is something the harness saw and not something the model said. */
export class CheckWatch {
  private changed = false;
  private last: { command: string; ok: boolean } | undefined;

  note(tool: string, args: Record<string, unknown>, ok: boolean): void {
    if ((tool === "write_file" || tool === "edit_file") && ok) {
      if (!isCode(String(args.path ?? ""))) return;
      this.changed = true;
      this.last = undefined;
    } else if (tool === "run_command" && isCheckCommand(String(args.command ?? ""))) this.last = { command: String(args.command).trim(), ok };
  }

  /** Null when no code was changed: there is nothing to check. */
  report(): CheckReport | null {
    if (!this.changed) return null;
    return this.last ? { state: this.last.ok ? "passed" : "failed", command: this.last.command } : { state: "not_run" };
  }
}

/** What to tell a model that says it is finished, or null to believe it. */
export function finishNudge(report: CheckReport | null, checks: string[]): string | null {
  if (report?.state === "failed") return `You are finishing, but the last check failed: ${report.command}. Fix the cause and run it again. If it failed before your change or you cannot fix it, say so plainly.`;
  if (report?.state === "not_run" && checks.length) return `You changed code and have not run a check since. This project has: ${checks.slice(0, 3).join(", ")}. Run the one that fits with run_command, fix what it finds, then finish. If it cannot run here, say so.`;
  return null;
}

export function describeChecks(report: CheckReport | null): string {
  if (!report) return "";
  if (report.state === "not_run") return "No check was run after the last change.";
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
