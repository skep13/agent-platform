import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const HARDENED_GIT_CONFIG: readonly string[] = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export const hardenedGit = (args: readonly string[]): string[] => [...HARDENED_GIT_CONFIG, ...args];

export const NO_DIFF_PROGRAMS: readonly string[] = ["--no-ext-diff", "--no-textconv"];

export const LIST_GIT_SETTINGS: readonly string[] = ["config", "--list", "--show-origin", "--show-scope", "--name-only", "-z"];

const REPOSITORY_SCOPES = new Set(["local", "worktree"]);
const RUNS_A_PROGRAM = /^(core\.(sshcommand|pager|editor|askpass|gitproxy)|sequence\.editor|diff\.external|gpg\.(.+\.)?program|gpg\.ssh\.defaultkeycommand|credential\.(.+\.)?helper|filter\..+\.(clean|smudge|process)|diff\..+\.(command|textconv)|merge\..+\.driver)$/;
const SAFE_VALUES: readonly [RegExp, string][] = [
  [RUNS_A_PROGRAM, ""],
  [/^core\.attributesfile$/, "/dev/null"],
  [/^http\.(.+\.)?proxy$/, ""],
  [/^http\.(.+\.)?sslverify$/, "true"],
  [/^protocol\..+\.allow$/, "never"],
];
const UNSAFE_FOR_THE_NETWORK = /^(url\..+\.(insteadof|pushinsteadof)|remote\..+\.(receivepack|uploadpack)|http\.(.+\.)?(sslcainfo|sslcapath|curloptresolve))$/;
const NETWORK_COMMANDS = new Set(["push", "fetch", "pull", "clone", "ls-remote", "remote", "submodule"]);
const ALWAYS: readonly [string, string][] = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
  ["protocol.allow", "never"],
  ["protocol.https.allow", "always"],
  ["protocol.ssh.allow", "always"],
  ["protocol.ext.allow", "never"],
  ["protocol.file.allow", "never"],
];

export interface RepositorySettings {
  overrides: [string, string][];
  unsafeForTheNetwork: string[];
}

export function readRepositorySettings(listing: string): RepositorySettings {
  const fields = listing.split("\0");
  const overrides = new Map<string, string>();
  const unsafe = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [scope, key] = [fields[i]!, fields[i + 2]!];
    if (!REPOSITORY_SCOPES.has(scope)) continue;
    const safe = SAFE_VALUES.find(([pattern]) => pattern.test(key));
    if (safe) overrides.set(key, safe[1]);
    if (UNSAFE_FOR_THE_NETWORK.test(key)) unsafe.add(key);
  }
  return { overrides: [...overrides], unsafeForTheNetwork: [...unsafe] };
}

export interface PinnedGitDir {
  gitDir: string;
  workTree: string;
}

export function hardenedGitEnv(base: NodeJS.ProcessEnv, overrides: readonly [string, string][] = [], pinned?: PinnedGitDir): NodeJS.ProcessEnv {
  const settings = [...overrides, ...ALWAYS];
  const inherited = Number(base.GIT_CONFIG_COUNT) || 0;
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_COUNT: String(inherited + settings.length) };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${inherited + i}`] = key;
    env[`GIT_CONFIG_VALUE_${inherited + i}`] = value;
  });
  if (pinned) Object.assign(env, { GIT_DIR: pinned.gitDir, GIT_WORK_TREE: pinned.workTree });
  return env;
}

export interface HardenedGitOptions {
  pinned?: PinnedGitDir;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBuffer?: number;
}

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function execGit(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv, opts: HardenedGitOptions): Promise<string> {
  return new Promise((resolveRun, reject) => {
    execFile("git", hardenedGit(args), { cwd, timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: opts.maxBuffer ?? GIT_MAX_BUFFER, signal: opts.signal, env }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim().slice(0, 300)}`));
      else resolveRun(stdout);
    });
  });
}

export async function runHardenedGit(cwd: string, args: readonly string[], opts: HardenedGitOptions = {}): Promise<string> {
  assertGitTrusted(cwd);
  const base = opts.env ?? process.env;
  const listing = await execGit(cwd, LIST_GIT_SETTINGS, hardenedGitEnv(base, [], opts.pinned), opts);
  const settings = readRepositorySettings(listing);
  if (NETWORK_COMMANDS.has(args[0] ?? "") && settings.unsafeForTheNetwork.length) {
    throw new UntrustedGitError(`Annex will not run git ${args[0]} in ${cwd}: the repository's own settings redirect or replace what it connects to (${settings.unsafeForTheNetwork.join(", ")}).`);
  }
  return execGit(cwd, args, hardenedGitEnv(base, settings.overrides, opts.pinned), opts);
}

export class UntrustedGitError extends Error {}

const untrustedHere = new Map<string, string[]>();
const watchedRuns = new Map<string, number>();
let untrustedListFile: string | undefined;

const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";
const canonical = (path: string): string => (existsSync(path) ? realpathSync.native(path) : resolve(path));
const isWithin = (path: string, folder: string): boolean => {
  const rel = NAMES_IGNORE_CASE ? relative(folder.toLowerCase(), path.toLowerCase()) : relative(folder, path);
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
