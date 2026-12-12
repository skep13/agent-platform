import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const HARDENED_GIT_CONFIG: readonly string[] = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export const hardenedGit = (args: readonly string[]): string[] => [...HARDENED_GIT_CONFIG, ...args];

export const NO_DIFF_PROGRAMS: readonly string[] = ["--no-ext-diff", "--no-textconv"];

export const LIST_GIT_SETTINGS: readonly string[] = ["config", "--list", "--show-origin", "--show-scope", "--name-only", "-z"];

const RUNS_A_PROGRAM = /^(core\.(sshcommand|pager|editor|askpass|attributesfile)|sequence\.editor|diff\.external|gpg\.(.+\.)?program|credential\.(.+\.)?helper|filter\..+\.(clean|smudge|process)|diff\..+\.(command|textconv)|merge\..+\.driver)$/;
const REPOSITORY_SCOPES = new Set(["local", "worktree"]);
const ALWAYS: readonly [string, string][] = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ["commit.gpgSign", "false"],
];

const harmlessValue = (key: string): string => (key === "core.attributesfile" ? "/dev/null" : "");

export function programsTheRepositoryNames(listing: string): string[] {
  const fields = listing.split("\0");
  const named = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [scope, key] = [fields[i]!, fields[i + 2]!];
    if (REPOSITORY_SCOPES.has(scope) && RUNS_A_PROGRAM.test(key)) named.add(key);
  }
  return [...named];
}

export function hardenedGitEnv(base: NodeJS.ProcessEnv, repositoryPrograms: readonly string[] = []): NodeJS.ProcessEnv {
  const settings: [string, string][] = [...repositoryPrograms.map((key): [string, string] => [key, harmlessValue(key)]), ...ALWAYS];
  const inherited = Number(base.GIT_CONFIG_COUNT) || 0;
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_COUNT: String(inherited + settings.length) };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${inherited + i}`] = key;
    env[`GIT_CONFIG_VALUE_${inherited + i}`] = value;
  });
  return env;
}

export class UntrustedGitError extends Error {}

const untrustedHere = new Map<string, string[]>();
const watchedRuns = new Map<string, number>();
let untrustedListFile: string | undefined;

const canonical = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));
const isWithin = (path: string, folder: string): boolean => {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

function readUntrustedList(): Map<string, string[]> {
  const all = new Map(untrustedHere);
  if (!untrustedListFile || !existsSync(untrustedListFile)) return all;
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(untrustedListFile, "utf8"));
  } catch (e) {
    throw new UntrustedGitError(`Annex will not run git until ${untrustedListFile} is fixed or removed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) throw new UntrustedGitError(`Annex will not run git until ${untrustedListFile} is fixed or removed: it is not a list of folders.`);
  for (const [folder, changes] of Object.entries(saved)) all.set(folder, Array.isArray(changes) ? changes.map(String) : []);
  return all;
}

function saveUntrustedList(all: Map<string, string[]>): void {
  if (!untrustedListFile) return;
  mkdirSync(dirname(untrustedListFile), { recursive: true });
  writeFileSync(untrustedListFile, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, { mode: 0o600 });
}

export function keepUntrustedGitFoldersIn(file: string): void {
  untrustedListFile = file;
}

export function distrustGitIn(folder: string, changes: string[]): void {
  const all = readUntrustedList();
  all.set(canonical(folder), changes);
  untrustedHere.set(canonical(folder), changes);
  saveUntrustedList(all);
}

export function trustGitAgain(folder: string): void {
  const all = readUntrustedList();
  all.delete(canonical(folder));
  untrustedHere.delete(canonical(folder));
  saveUntrustedList(all);
}

export function assertGitTrusted(dir: string): void {
  const here = canonical(dir);
  for (const [folder, changes] of readUntrustedList()) {
    if (!isWithin(here, folder)) continue;
    const where = untrustedListFile ? `remove it from ${untrustedListFile}` : "restart Annex";
    throw new UntrustedGitError(`Annex will not run git in ${dir}: a sandboxed command changed git files in ${folder} (${changes.slice(0, 5).join(", ")}). Check them, then ${where} to allow git there again.`);
  }
  for (const folder of watchedRuns.keys()) {
    if (isWithin(here, folder)) throw new UntrustedGitError(`Annex will not run git in ${dir} while a sandboxed command runs in ${folder}. Try again when it has finished.`);
  }
}

export interface SnapshotLimits {
  maxDepth: number;
  maxEntries: number;
}

const SNAPSHOT_LIMITS: SnapshotLimits = { maxDepth: 12, maxEntries: 50_000 };
const SKIPPED_FOLDERS = new Set(["node_modules"]);
const GIT_FILES_ANYWHERE = new Set([".gitattributes", ".gitmodules"]);
const GIT_DIR_FILES = ["config", "config.worktree", "HEAD", "commondir", "gitdir", "info/attributes"];
const INCLUDED_FILE = /^\s*path\s*=\s*(.+?)\s*$/gm;

function fingerprint(file: string): string {
  if (!existsSync(file)) return "missing";
  const info = lstatSync(file);
  if (info.isSymbolicLink()) return `link ${readlinkSync(file)}`;
  if (!info.isFile()) return "not a file";
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function isGitDir(dir: string): boolean {
  const has = (name: string, folder: boolean) => {
    const path = join(dir, name);
    return existsSync(path) && (folder ? statSync(path).isDirectory() : statSync(path).isFile());
  };
  return has("HEAD", false) && has("objects", true) && has("refs", true);
}

function noteGitDir(dir: string, seen: Map<string, string>): void {
  for (const name of GIT_DIR_FILES) {
    const file = join(dir, name);
    seen.set(file, fingerprint(file));
    if (name !== "config" || !existsSync(file) || !statSync(file).isFile()) continue;
    for (const [, given] of readFileSync(file, "utf8").matchAll(INCLUDED_FILE)) {
      const included = resolve(dirname(file), given!.replace(/^"|"$/g, ""));
      seen.set(included, fingerprint(included));
    }
  }
}

export function snapshotGitFiles(root: string, limits: SnapshotLimits = SNAPSHOT_LIMITS): Map<string, string> | null {
  const seen = new Map<string, string>();
  if (isGitDir(root)) noteGitDir(root, seen);
  const folders: [string, number][] = [[root, 0]];
  let entries = 0;
  for (let next = folders.pop(); next; next = folders.pop()) {
    const [dir, depth] = next;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++entries > limits.maxEntries) return null;
      const path = join(dir, entry.name);
      if (entry.name === ".git") {
        const isEmptyFolder = entry.isDirectory() && readdirSync(path).length === 0;
        if (isEmptyFolder) continue;
        seen.set(path, entry.isDirectory() ? "folder" : fingerprint(path));
        if (entry.isDirectory()) noteGitDir(path, seen);
        continue;
      }
      if (GIT_FILES_ANYWHERE.has(entry.name)) seen.set(path, fingerprint(path));
      if (!entry.isDirectory() || SKIPPED_FOLDERS.has(entry.name)) continue;
      if (isGitDir(path)) {
        seen.set(path, "bare repository");
        noteGitDir(path, seen);
        continue;
      }
      if (depth + 1 > limits.maxDepth) return null;
      folders.push([path, depth + 1]);
    }
  }
  return seen;
}

function safeSnapshot(root: string): Map<string, string> | null {
  try {
    return snapshotGitFiles(root);
  } catch {
    return null;
  }
}

export function gitFilesChanged(before: Map<string, string> | null, after: Map<string, string> | null, root: string): string[] {
  if (!before || !after) return ["too many files or folders to check, or one could not be read"];
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((k) => before.get(k) !== after.get(k)).map((k) => relative(root, k) || ".");
}

export function watchGitFilesDuring(root: string): () => void {
  const folder = canonical(root);
  const before = safeSnapshot(folder);
  watchedRuns.set(folder, (watchedRuns.get(folder) ?? 0) + 1);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const changes = gitFilesChanged(before, safeSnapshot(folder), folder);
    if (changes.length) distrustGitIn(folder, changes);
    const left = watchedRuns.get(folder)! - 1;
    if (left > 0) watchedRuns.set(folder, left);
    else watchedRuns.delete(folder);
  };
}
