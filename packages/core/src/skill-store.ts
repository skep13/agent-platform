import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { jail, jailAvailable, NO_JAIL, storeListProblem } from "./jail.js";
import { KnowledgeError, writeSkill } from "./knowledge.js";

/**
 * The skills store: how-to entries that live in the repository under skill-store/<name>/.
 * Every entry starts as a publish request. Only the signed-in owner can accept or reject
 * it (through the web app); accepted entries are published and can be installed as skills.
 * The agent's own tools have no way to decide anything here.
 */

export type StoreStatus = "request" | "published" | "rejected";
export type CheckStatus = "pass" | "fail" | "error";

export interface StoreCheck {
  status: CheckStatus;
  at: string;
  exitCode: number | null;
  output: string;
  durationMs: number;
}

export interface StoreEntry {
  name: string;
  description: string;
  category: string;
  status: StoreStatus;
  /** The entry changed in the repository after the owner's last decision. */
  modified: boolean;
  hasCheck: boolean;
  check: StoreCheck | null;
}

export interface StoreFilter {
  q?: string;
  category?: string;
  /** "active" (the default) hides rejected entries; "all" shows everything. */
  status?: "all" | "active" | StoreStatus;
}

interface Decision {
  decision: "approved" | "rejected";
  hash: string;
  at: string;
}

interface StoreState {
  entries?: Record<string, Decision>;
  checks?: Record<string, StoreCheck>;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,48}$/;
const CHECK_TIMEOUT_MS = 60_000;
const CHECK_OUTPUT_MAX = 4000;

/** The repository's skill-store folder, found the same way as the built web UI. */
export function defaultStoreDir(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  return resolve(here, "../../../skill-store");
}

const stateFile = (home: string) => join(home, "skill-store.json");

function loadState(home: string): StoreState {
  return readKept<StoreState>(stateFile(home), {}, isRecord);
}

function saveState(home: string, state: StoreState): void {
  writeKept(stateFile(home), JSON.stringify(state, null, 2));
}

/** A hash over every file in the entry, so any change after a decision is noticed. */
function hashEntry(dir: string): string {
  const hash = createHash("sha256");
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const path = join(dir, child);
      if (statSync(path).isDirectory()) walk(child);
      else hash.update(`${child}\0`).update(readFileSync(path)).update("\0");
    }
  };
  walk("");
  return hash.digest("hex");
}

function parseMeta(body: string): { description: string; category: string } {
  const front = /^---\n([\s\S]*?)\n---/.exec(body)?.[1] ?? "";
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  return {
    description: field("description").slice(0, 200),
    category: (field("category") || "general").slice(0, 40),
  };
}

function entryDir(storeDir: string, name: string): string {
  if (!NAME.test(name)) throw new KnowledgeError("A skill name is lower-case letters, numbers and dashes.");
  const dir = join(storeDir, name);
  if (!existsSync(join(dir, "SKILL.md"))) throw new KnowledgeError(`No store entry called "${name}".`);
  return dir;
}

function view(storeDir: string, state: StoreState, name: string): StoreEntry | null {
  const dir = join(storeDir, name);
  const skill = join(dir, "SKILL.md");
  if (!NAME.test(name) || !existsSync(skill) || !statSync(dir).isDirectory()) return null;
  const body = readFileSync(skill, "utf8");
  const meta = parseMeta(body);
  const decision = state.entries?.[name];
  const hash = hashEntry(dir);
  let status: StoreStatus = "request";
  let modified = false;
  if (decision) {
    if (decision.hash === hash) status = decision.decision === "approved" ? "published" : "rejected";
    else {
      // A changed skill goes back to being a request, whatever was decided before.
      status = "request";
      modified = true;
    }
  }
  return {
    name,
    description: meta.description,
    category: meta.category,
    status,
    modified,
    hasCheck: existsSync(join(dir, "check.sh")),
    check: state.checks?.[name] ?? null,
  };
}

/** All store entries, with the owner's decisions applied. Rejected ones are hidden unless asked for. */
export function listStore(storeDir: string, home: string, filter: StoreFilter = {}): StoreEntry[] {
  if (!existsSync(storeDir)) return [];
  const state = loadState(home);
  const words = (filter.q ?? "").toLowerCase().trim();
  const wanted = filter.status ?? "active";
  const entries: StoreEntry[] = [];
  for (const name of readdirSync(storeDir).sort()) {
    const entry = view(storeDir, state, name);
    if (!entry) continue;
    if (filter.category && entry.category !== filter.category) continue;
    if (wanted === "active" ? entry.status === "rejected" : wanted !== "all" && entry.status !== wanted) continue;
    if (words) {
      const body = readFileSync(join(storeDir, name, "SKILL.md"), "utf8").toLowerCase();
      if (!`${entry.name} ${entry.description} ${entry.category} ${body}`.toLowerCase().includes(words)) continue;
    }
    entries.push(entry);
  }
  return entries;
}

/** Whether the owner already has a skill of this name, and whether it is the same text. */
function installed(home: string, name: string, body: string): "no" | "same" | "different" {
  const file = join(home, "skills", name, "SKILL.md");
  return !existsSync(file) ? "no" : readFileSync(file, "utf8") === body ? "same" : "different";
}

export function readStoreEntry(storeDir: string, home: string, name: string): { entry: StoreEntry; body: string; check: string | null; hash: string; installed: "no" | "same" | "different" } {
  const dir = entryDir(storeDir, name);
  // Taken before the text is read, so a change in between makes a decision on it fail.
  const hash = hashEntry(dir);
  const state = loadState(home);
  const entry = view(storeDir, state, name)!;
  const checkFile = join(dir, "check.sh");
  const body = readFileSync(join(dir, "SKILL.md"), "utf8");
  return { entry, body, check: existsSync(checkFile) ? readFileSync(checkFile, "utf8") : null, hash, installed: installed(home, name, body) };
}

/** The owner's decision on one entry. Accepted: published and installable. Rejected: hidden, and stays rejected. */
export function decideStoreEntry(storeDir: string, home: string, name: string, approve: boolean, seen: string): StoreEntry {
  const dir = entryDir(storeDir, name);
  if (seen !== hashEntry(dir)) throw new KnowledgeError(`"${name}" changed since you opened it. Read it again, then decide.`);
  const state = loadState(home);
  state.entries = { ...state.entries, [name]: { decision: approve ? "approved" : "rejected", hash: hashEntry(dir), at: new Date().toISOString() } };
  saveState(home, state);
  return view(storeDir, state, name)!;
}

/** Copy a published entry into the owner's skills, where the agent can use it. */
export function installStoreEntry(storeDir: string, home: string, name: string, replace = false): { name: string; replaced: boolean } {
  const dir = entryDir(storeDir, name);
  const state = loadState(home);
  const decision = state.entries?.[name];
  if (!decision || decision.decision !== "approved" || decision.hash !== hashEntry(dir)) {
    throw new KnowledgeError(`"${name}" is not published. The owner has to accept it first, and again if it changed.`);
  }
  const body = readFileSync(join(dir, "SKILL.md"), "utf8");
  const before = installed(home, name, body);
  if (before === "different" && !replace) throw new KnowledgeError(`You already have a different skill called "${name}". Installing would replace it.`);
  const replaced = before !== "no";
  writeSkill(home, name, body);
  const checkFile = join(dir, "check.sh");
  if (existsSync(checkFile)) {
    mkdirSync(join(home, "skills", name), { recursive: true });
    copyFileSync(checkFile, join(home, "skills", name, "check.sh"));
  }
  return { name, replaced };
}

/**
 * Run an entry's check.sh in a fresh temporary folder and remember the result.
 * The script decides by its exit code; output is kept short. Only the owner triggers this.
 */
export async function runStoreCheck(storeDir: string, home: string, name: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<StoreCheck> {
  const dir = entryDir(storeDir, name);
  const script = join(dir, "check.sh");
  if (!existsSync(script)) throw new KnowledgeError(`"${name}" has no check.sh to run.`);
  const finish = (check: StoreCheck): StoreCheck => {
    const state = loadState(home);
    state.checks = { ...state.checks, [name]: check };
    saveState(home, state);
    return check;
  };
  if (!jailAvailable()) {
    return finish({ status: "error", at: new Date().toISOString(), exitCode: null, output: NO_JAIL, durationMs: 0 });
  }
  const listProblem = storeListProblem();
  if (listProblem !== null) return finish({ status: "error", at: new Date().toISOString(), exitCode: null, output: listProblem, durationMs: 0 });
  const work = mkdtempSync(join(tmpdir(), "annex-store-check-"));
  const started = Date.now();
  let output = "";
  let exitCode: number | null = null;
  let timedOut = false;
  const jailed = jail("/bin/sh", [script], work, { readable: [dir] });
  try {
    const result = await new Promise<{ code: number | null; out: string; timedOut: boolean }>((done) => {
      // An agent wrote this script, so it runs sandboxed and sees none of the server's environment.
      const child = spawn(jailed.file, jailed.args, {
        cwd: work,
        env: { PATH: process.env.PATH, LANG: process.env.LANG ?? "C.UTF-8", ...jailed.env, SKILL_DIR: dir, SKILL_NAME: name },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // its own process group, so a timeout can kill everything the script started
      });
      let out = "";
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, timeoutMs);
      child.stdout?.on("data", (d: Buffer) => (out += d));
      child.stderr?.on("data", (d: Buffer) => (out += d));
      child.on("error", (err) => {
        clearTimeout(timer);
        done({ code: null, out: out + String(err), timedOut: false });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ code, out, timedOut });
      });
    });
    exitCode = result.code;
    output = result.out;
    timedOut = result.timedOut;
  } finally {
    jailed.done();
    rmSync(work, { recursive: true, force: true });
  }
  const status: CheckStatus = timedOut ? "error" : exitCode === 0 ? "pass" : "fail";
  const text = timedOut ? `Timed out after ${Math.round(timeoutMs / 1000)}s.\n${output}` : output;
  return finish({
    status,
    at: new Date().toISOString(),
    exitCode,
    output: text.length > CHECK_OUTPUT_MAX ? `${text.slice(0, CHECK_OUTPUT_MAX)}\n…truncated` : text,
    durationMs: Date.now() - started,
  });
}