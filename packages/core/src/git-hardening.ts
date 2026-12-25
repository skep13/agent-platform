import { execFile, type ExecFileException } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync, type Dirent } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { helperProgram, HELPER_LANGUAGE } from "./helpers.js";
import { commandsNeedShield, shield } from "./jail.js";
import { noteBriefHelper } from "./running.js";

export const HARDENED_GIT_CONFIG: readonly string[] = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export const hardenedGit = (args: readonly string[]): string[] => [...HARDENED_GIT_CONFIG, ...args];

export const NO_DIFF_PROGRAMS: readonly string[] = ["--no-ext-diff", "--no-textconv"];

export const NO_SUBMODULE_RECURSION: readonly [string, string][] = [
  ["diff.ignoreSubmodules", "all"],
  ["submodule.recurse", "false"],
  ["status.submoduleSummary", "false"],
  ["fetch.recurseSubmodules", "false"],
  ["push.recurseSubmodules", "no"],
];

export const LIST_GIT_SETTINGS: readonly string[] = ["config", "--list", "--show-origin", "--show-scope", "--name-only", "-z"];

const REPOSITORY_SCOPES = new Set(["local", "worktree"]);
const RUNS_A_PROGRAM = /^(core\.(sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand)|sequence\.editor|diff\.external|gpg\.(.+\.)?program|gpg\.ssh\.defaultkeycommand|credential\.(.+\.)?helper|filter\..+\.(clean|smudge|process)|diff\..+\.(command|textconv)|merge\..+\.driver|(man|browser)\..+\.(cmd|path))$/;
const SAFE_VALUES: readonly [RegExp, string][] = [
  [RUNS_A_PROGRAM, ""],
  [/^core\.attributesfile$/, "/dev/null"],
  [/^http\.(.+\.)?proxy$/, ""],
  [/^http\.(.+\.)?sslverify$/, "true"],
  [/^protocol\..+\.allow$/, "never"],
];
const UNSAFE_FOR_THE_NETWORK = /^(url\..+\.(insteadof|pushinsteadof)|remote\..+\.(receivepack|uploadpack|vcs|proxy)|http\.(.+\.)?(sslcainfo|sslcapath|curloptresolve|cookiefile))$/;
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

const GIT_CONFIG_COUNT = /^\d+$/;

export function inheritedGitConfigCount(env: NodeJS.ProcessEnv): number {
  const count = env.GIT_CONFIG_COUNT?.trim() ?? "";
  return GIT_CONFIG_COUNT.test(count) ? Number(count) : 0;
}

export function hardenedGitEnv(base: NodeJS.ProcessEnv, overrides: readonly [string, string][] = [], pinned?: PinnedGitDir): NodeJS.ProcessEnv {
  const settings = [...overrides, ...ALWAYS];
  const inherited = inheritedGitConfigCount(base);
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
  killSignal?: NodeJS.Signals;
  settings?: readonly [string, string][];
  indexFile?: string;
  signIn?: readonly [string, string][];
  writes?: string[];
}

export interface GitRun {
  stdout: string;
  stderr: string;
  error: ExecFileException | null;
}

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const KILL_AFTER_STOP_MS = 2_000;

interface GitStart {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  isShielded: boolean;
  done(): void;
}

const GIT_POINTER = /^gitdir:\s*(.+?)\s*$/m;

function gitDirAt(folder: string): string | null {
  const git = join(folder, ".git");
  const info = lstatSync(git, { throwIfNoEntry: false });
  if (!info) return looksLikeGitDir(readdirSync(folder, { withFileTypes: true })) ? folder : null;
  if (!info.isFile()) return git;
  const named = GIT_POINTER.exec(readFileSync(git, "utf8"))?.[1];
  return named === undefined ? null : resolve(folder, named);
}

function withSharedGitDir(gitDir: string): string[] {
  const pointer = join(gitDir, "commondir");
  return existsSync(pointer) ? [gitDir, resolve(gitDir, readFileSync(pointer, "utf8").trim())] : [gitDir];
}

function foldersGitChanges(cwd: string, pinned?: PinnedGitDir): string[] {
  if (pinned) return [pinned.workTree, ...withSharedGitDir(pinned.gitDir)];
  for (let folder = canonical(cwd); ; folder = dirname(folder)) {
    const gitDir = existsSync(folder) ? gitDirAt(folder) : null;
    if (gitDir !== null) return [folder, ...withSharedGitDir(gitDir)];
    if (dirname(folder) === folder) return [];
  }
}

function shieldedGit(cwd: string, args: readonly string[], overrides: readonly [string, string][], opts: HardenedGitOptions): GitStart {
  const folders = foldersGitChanges(cwd, opts.pinned);
  const program = helperProgram("git", [cwd, ...folders]);
  const started = shield(program, hardenedGit(args), cwd, { isHelper: true, hasNetwork: args.some((arg) => NETWORK_COMMANDS.has(arg)), writes: [...folders, ...(opts.writes ?? [])] });
  const base = { PATH: process.platform === "darwin" ? [dirname(program), "/usr/bin"].join(delimiter) : dirname(program), LANG: HELPER_LANGUAGE, ...started.env, ...(opts.indexFile === undefined ? {} : { GIT_INDEX_FILE: opts.indexFile }) };
  return { ...started, isShielded: true, env: hardenedGitEnv(base, [...overrides, ...(opts.signIn ?? [])], opts.pinned) };
}

function startOfGit(cwd: string, args: readonly string[], overrides: readonly [string, string][], opts: HardenedGitOptions): GitStart {
  if (commandsNeedShield()) return shieldedGit(cwd, args, overrides, opts);
  const base = { ...(opts.env ?? process.env), ...(opts.indexFile === undefined ? {} : { GIT_INDEX_FILE: opts.indexFile }) };
  return { file: "git", args: hardenedGit(args), env: hardenedGitEnv(base, overrides, opts.pinned), isShielded: false, done: () => undefined };
}

async function captureGit(cwd: string, args: readonly string[], overrides: readonly [string, string][], opts: HardenedGitOptions): Promise<GitRun> {
  const start = startOfGit(cwd, args, overrides, opts);
  try {
    return await outcomeOf(start, cwd, opts);
  } finally {
    start.done();
  }
}

function outcomeOf(launch: GitStart, cwd: string, opts: HardenedGitOptions): Promise<GitRun> {
  return new Promise((resolveRun) => {
    let finished: GitRun | undefined;
    let exited = false;
    const settleOnceExited = (): void => {
      if (finished && exited) resolveRun(finished);
    };
    const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
    const child = execFile(launch.file, launch.args, { cwd, timeout: timeoutMs, maxBuffer: opts.maxBuffer ?? GIT_MAX_BUFFER, signal: opts.signal, killSignal: opts.killSignal, windowsHide: true, env: launch.env }, (error, stdout, stderr) => {
      finished = { stdout, stderr, error };
      if (error) killAfterGrace();
      settleOnceExited();
    });
    if (!launch.isShielded) noteBriefHelper("git", child);
    let forceKill: NodeJS.Timeout | undefined;
    const killAfterGrace = (): void => {
      forceKill ??= setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_STOP_MS);
    };
    const pastDeadline = setTimeout(killAfterGrace, timeoutMs);
    opts.signal?.addEventListener("abort", killAfterGrace, { once: true });
    if (opts.signal?.aborted) killAfterGrace();
    child.once("close", () => {
      exited = true;
      clearTimeout(pastDeadline);
      clearTimeout(forceKill);
      opts.signal?.removeEventListener("abort", killAfterGrace);
      settleOnceExited();
    });
  });
}

const GIT_REFUSED = 128;

export class GitDidNotAnswer extends Error {}

function gitFailure(args: readonly string[], { stderr, error }: GitRun): Error {
  const said = stderr.trim() || (error?.killed ? "it took too long or was stopped" : (error?.message ?? ""));
  const Failure = error?.code === GIT_REFUSED ? Error : GitDidNotAnswer;
  return new Failure(`git ${args[0]} failed: ${said.trim().slice(0, 300)}`);
}

async function execGit(cwd: string, args: readonly string[], opts: HardenedGitOptions): Promise<string> {
  const run = await captureGit(cwd, args, [], opts);
  if (run.error) throw gitFailure(args, run);
  return run.stdout;
}

export function captureHardenedGit(cwd: string, args: readonly string[], opts: HardenedGitOptions = {}): Promise<GitRun> {
  return holdGitIn(cwd, async () => {
    assertGitTrusted(cwd);
    const listing = await execGit(cwd, LIST_GIT_SETTINGS, opts);
    const settings = readRepositorySettings(listing);
    if (NETWORK_COMMANDS.has(args[0] ?? "") && settings.unsafeForTheNetwork.length) {
      throw new UntrustedGitError(`Annex will not run git ${args[0]} in ${cwd}: the repository's own settings redirect or replace what it connects to (${settings.unsafeForTheNetwork.join(", ")}).`);
    }
    return captureGit(cwd, args, [...settings.overrides, ...(opts.settings ?? [])], opts);
  });
}

export async function runHardenedGit(cwd: string, args: readonly string[], opts: HardenedGitOptions = {}): Promise<string> {
  const run = await captureHardenedGit(cwd, args, opts);
  if (run.error) throw gitFailure(args, run);
  return run.stdout;
}

export class UntrustedGitError extends Error {}

const untrustedHere = new Map<string, string[]>();
const watchedRuns = new Map<string, number>();
const annexGitRuns = new Map<string, number>();
let untrustedListFile: string | undefined;

const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";
const canonical = (path: string): string => (existsSync(path) ? realpathSync.native(path) : resolve(path));
const isWithin = (path: string, folder: string): boolean => {
  const rel = NAMES_IGNORE_CASE ? relative(folder.toLowerCase(), path.toLowerCase()) : relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};

const overlaps = (a: string, b: string): boolean => isWithin(a, b) || isWithin(b, a);

function countRun(runs: Map<string, number>, folder: string, by: number): void {
  const left = (runs.get(folder) ?? 0) + by;
  if (left > 0) runs.set(folder, left);
  else runs.delete(folder);
}

export async function holdGitIn<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const folder = canonical(dir);
  countRun(annexGitRuns, folder, 1);
  try {
    return await work();
  } finally {
    countRun(annexGitRuns, folder, -1);
  }
}

function assertNoAnnexGitIn(folder: string): void {
  for (const running of annexGitRuns.keys()) {
    if (overlaps(running, folder)) throw new UntrustedGitError(`Annex is running git in ${running}, so a sandboxed command cannot start in ${folder} now. Try again when it has finished.`);
  }
}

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
    if (overlaps(here, folder)) throw new UntrustedGitError(`Annex will not run git in ${dir} while a sandboxed command runs in ${folder}. Try again when it has finished.`);
  }
}

export interface SnapshotLimits {
  maxDepth: number;
  maxEntries: number;
}

const SNAPSHOT_LIMITS: SnapshotLimits = { maxDepth: 64, maxEntries: 500_000 };
const foldLikeTheFileSystem = (name: string): string => name.normalize("NFKC").toUpperCase().toLowerCase();
const asGitSeesIt = (name: string): string => (NAMES_IGNORE_CASE ? foldLikeTheFileSystem(name) : name);
const namesAsGitSeesThem = (names: readonly string[]): ReadonlySet<string> => new Set(names.map(asGitSeesIt));
const isNamed = (entry: Dirent, name: string): boolean => asGitSeesIt(entry.name) === asGitSeesIt(name);
const GIT_FILES_ANYWHERE = namesAsGitSeesThem([".gitattributes", ".gitmodules"]);
const UNWATCHED_IN_A_GIT_DIR = namesAsGitSeesThem(["objects", "logs", "index", "lfs"]);
const INCLUDED_FILE = /^\s*path\s*=\s*(.+?)\s*$/gim;
const PARTS_OF_A_GIT_DIR = namesAsGitSeesThem(["HEAD", "config", "config.worktree", "commondir", "gitdir", "packed-refs", "shallow", "info", "hooks", "refs", "modules", "worktrees", "branches", "remotes"]);
const isDotGit = (name: string): boolean => name.toLowerCase() === ".git" || asGitSeesIt(name) === ".git";

class PastTheLimits extends Error {}

interface GitWalk {
  seen: Map<string, string>;
  gitFolders: string[];
}

function fingerprint(file: string): string {
  if (!existsSync(file)) return "missing";
  const info = lstatSync(file);
  if (info.isSymbolicLink()) return `link ${readlinkSync(file)}`;
  if (!info.isFile()) return "not a file";
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function looksLikeGitDir(entries: readonly Dirent[]): boolean {
  const hasHeadFile = entries.some((e) => isNamed(e, "HEAD") && !e.isDirectory());
  return hasHeadFile && entries.some((e) => isNamed(e, "objects") || isNamed(e, "commondir"));
}

function walker(limits: SnapshotLimits) {
  let entries = 0;
  return (dir: string, depth: number): Dirent[] => {
    if (depth > limits.maxDepth) throw new PastTheLimits();
    const found = readdirSync(dir, { withFileTypes: true });
    entries += found.length;
    if (entries > limits.maxEntries) throw new PastTheLimits();
    return found;
  };
}

function noteIncludes(config: string, seen: Map<string, string>): void {
  for (const [, given] of readFileSync(config, "utf8").matchAll(INCLUDED_FILE)) {
    const included = resolve(dirname(config), given!.replace(/^"|"$/g, ""));
    seen.set(included, fingerprint(included));
  }
}

function noteGitDir(dir: string, depth: number, list: ReturnType<typeof walker>, seen: Map<string, string>, entries = list(dir, depth)): void {
  for (const entry of entries) {
    if (UNWATCHED_IN_A_GIT_DIR.has(asGitSeesIt(entry.name))) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      noteFolderInGitDir(path, depth + 1, list, seen);
      continue;
    }
    seen.set(path, fingerprint(path));
    if (isNamed(entry, "config") && entry.isFile()) noteIncludes(path, seen);
  }
}

function notePartsOfAGitDir(dir: string, depth: number, list: ReturnType<typeof walker>, seen: Map<string, string>, entries: readonly Dirent[]): void {
  seen.set(dir, "git folder");
  noteGitDir(dir, depth, list, seen, entries.filter((entry) => PARTS_OF_A_GIT_DIR.has(asGitSeesIt(entry.name))));
}

function noteFolderInGitDir(dir: string, depth: number, list: ReturnType<typeof walker>, seen: Map<string, string>): void {
  const entries = list(dir, depth);
  if (looksLikeGitDir(entries)) return noteGitDir(dir, depth, list, seen, entries);
  seen.set(dir, "folder");
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) noteFolderInGitDir(path, depth + 1, list, seen);
    else seen.set(path, fingerprint(path));
  }
}

function walkForGit(root: string, limits: SnapshotLimits): GitWalk {
  const list = walker(limits);
  const seen = new Map<string, string>();
  const gitFolders: string[] = [];
  const folders: [string, number][] = [[root, 0]];
  for (let next = folders.pop(); next; next = folders.pop()) {
    const [dir, depth] = next;
    const entries = list(dir, depth);
    if (looksLikeGitDir(entries)) {
      if (dir !== root) gitFolders.push(dir);
      notePartsOfAGitDir(dir, depth, list, seen, entries);
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (isDotGit(entry.name)) {
        const isEmptyFolder = entry.isDirectory() && list(path, depth + 1).length === 0;
        if (isEmptyFolder) continue;
        gitFolders.push(path);
        seen.set(path, entry.isDirectory() ? "folder" : fingerprint(path));
        if (entry.isDirectory()) noteGitDir(path, depth + 1, list, seen);
        continue;
      }
      if (GIT_FILES_ANYWHERE.has(asGitSeesIt(entry.name))) seen.set(path, fingerprint(path));
      if (entry.isDirectory()) folders.push([path, depth + 1]);
    }
  }
  return { seen, gitFolders };
}

export function snapshotGitFiles(root: string, limits: SnapshotLimits = SNAPSHOT_LIMITS): Map<string, string> | null {
  try {
    return walkForGit(root, limits).seen;
  } catch (e) {
    if (e instanceof PastTheLimits) return null;
    throw e;
  }
}

export function findGitFolders(root: string, limits: SnapshotLimits = SNAPSHOT_LIMITS): string[] | null {
  try {
    return walkForGit(root, limits).gitFolders;
  } catch (e) {
    if (e instanceof PastTheLimits) return null;
    throw e;
  }
}

function safeSnapshot(root: string, limits: SnapshotLimits): Map<string, string> | null {
  try {
    return snapshotGitFiles(root, limits);
  } catch {
    return null;
  }
}

export function gitFilesChanged(before: Map<string, string> | null, after: Map<string, string> | null, root: string): string[] {
  if (!before || !after) return ["too many files or folders to check, or one could not be read"];
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((k) => before.get(k) !== after.get(k)).map((k) => relative(root, k) || ".");
}

export interface GitFilesWatch {
  gitFolders: string[];
  finish(): void;
}

function walkBeforeARun(folder: string, limits: SnapshotLimits): GitWalk {
  try {
    return walkForGit(folder, limits);
  } catch (e) {
    const why = e instanceof PastTheLimits ? "it holds too many files or folders, or folders too deep, to check its git files" : `its git files could not be read (${e instanceof Error ? e.message : String(e)})`;
    throw new UntrustedGitError(`Annex will not run a sandboxed command in ${folder}: ${why}.`);
  }
}

export const gitFoldersBeforeARun = (root: string): string[] => walkBeforeARun(canonical(root), SNAPSHOT_LIMITS).gitFolders;

export function watchGitFilesDuring(root: string, limits: SnapshotLimits = SNAPSHOT_LIMITS): GitFilesWatch {
  const folder = canonical(root);
  assertNoAnnexGitIn(folder);
  const before = walkBeforeARun(folder, limits);
  countRun(watchedRuns, folder, 1);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    const changes = gitFilesChanged(before.seen, safeSnapshot(folder, limits), folder);
    if (changes.length) distrustGitIn(folder, changes);
    countRun(watchedRuns, folder, -1);
  };
  return { gitFolders: before.gitFolders, finish };
}
