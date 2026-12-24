import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dropDir } from "./dropbox.js";
import { gitFoldersBeforeARun, watchGitFilesDuring } from "./git-hardening.js";
import { homeBeyondBuilds, isOwnersFile, shownInHome, toolCaches } from "./home-view.js";
import type { CheckedProgram } from "./listed-program.js";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A real boundary for commands that run with nobody watching: the macOS sandbox, or bubblewrap
 * on Linux. No network beyond this machine, writes only inside the folder given and a private
 * temporary folder, no reading of keys or Annex's own data, and no starting apps outside it.
 * Where there is neither (Windows, Linux without bubblewrap) such commands do not run at all.
 */
const SANDBOX = "/usr/bin/sandbox-exec";
const BWRAP = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"];

let linux: string | null | undefined;
/** bubblewrap's path, if it is installed and this system lets it make a sandbox (checked once). */
function linuxSandbox(): string | null {
  if (linux !== undefined) return linux;
  const found = BWRAP.find((p) => existsSync(p));
  linux = found && spawnSync(found, ["--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"], { stdio: "ignore", timeout: 5000 }).status === 0 ? found : null;
  return linux;
}

export const jailAvailable = (): boolean => (process.platform === "darwin" ? existsSync(SANDBOX) : process.platform === "linux" ? linuxSandbox() !== null : false);

/** Which sandbox runs unattended commands here, for messages. */
export const jailName = (): string => (process.platform === "darwin" ? "the macOS sandbox" : "bubblewrap");

export const NO_JAIL = "This needs a sandbox, which Annex has on macOS, and on Linux with bubblewrap (bwrap) installed, so nothing was run.";

const SECRET_PATHS = [
  ".annex",
  ".tether",
  ".cteno",
  ".ssh",
  ".aws",
  ".azure",
  ".azd",
  ".IdentityService",
  ".gnupg",
  ".password-store",
  ".netrc",
  ".git-credentials",
  ".docker",
  ".kube",
  ".npmrc",
  ".pypirc",
  ".zhistory",
  ".claude",
  ".claude.json",
  ".codex",
  ".local/share/fish/fish_history",
  ".local/share/opencode",
  ".config/annex",
  ".config/arty-cli",
  ".config/claude",
  ".config/gh",
  ".config/gcloud",
  ".config/git/credentials",
  ".config/google-chrome",
  ".config/chromium",
  ".mozilla",
  "snap/chromium",
  "snap/firefox",
  "Library/Keychains",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Chromium",
  "Library/Application Support/Firefox",
];
const SHELL_HISTORY = /^\..*_history$/;
const CLI_LOGIN_FOLDER_SETTINGS = ["CODEX_HOME", "CLAUDE_CONFIG_DIR"];
const CLOUD_SIGN_IN_SETTINGS = [
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CONFIG_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_LOGIN_CACHE_DIRECTORY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CLOUDSDK_CONFIG",
  "AZURE_CONFIG_DIR",
  "AZURE_CLIENT_CERTIFICATE_PATH",
  "AZURE_FEDERATED_TOKEN_FILE",
];
const extraSecrets = new Set<string>();
const keptFromCommands = new Map<string, () => boolean>();

export interface StoresElsewhere {
  folders: string[];
  hidden: string[];
  isInUse: boolean;
  problem: string | null;
}

let storesElsewhere = (): StoresElsewhere => ({ folders: [], hidden: [], isInUse: false, problem: null });

export function knowStores(read: () => StoresElsewhere): void {
  storesElsewhere = read;
}

const privatePaths = (): string[] => [...extraSecrets, ...storesElsewhere().hidden];
const storeFolders = (): string[] => [...new Set([...keptFromCommands.keys(), ...storesElsewhere().folders])];

function secretsInHome(home: string): string[] {
  const histories = existsSync(home) ? readdirSync(home).filter((name) => SHELL_HISTORY.test(name)) : [];
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const dataHome = process.env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
  const movedLogins = [...CLI_LOGIN_FOLDER_SETTINGS, ...CLOUD_SIGN_IN_SETTINGS].map((name) => process.env[name]?.trim()).filter((path): path is string => Boolean(path)).map((path) => resolve(path));
  return [...SECRET_PATHS, ...histories].map((p) => join(home, p)).concat(join(configHome, "annex"), join(configHome, "claude"), join(configHome, "arty-cli"), join(dataHome, "opencode"), ...movedLogins);
}


/** Folders the server knows to be private, such as the one holding the owner's token. */
export function protectFromJail(...paths: string[]): void {
  for (const p of paths) extraSecrets.add(resolve(p));
}

export function keepFromCommands(folder: string, isInUse: () => boolean): void {
  keptFromCommands.set(resolve(folder), isInUse);
}

const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";
const inOneCase = (path: string): string => (NAMES_IGNORE_CASE ? path.toLowerCase() : path);

export const isKeptFromCommands = (path: string): boolean => storeFolders().some((folder) => [path, real(path)].some((given) => [folder, real(folder)].some((kept) => isInside(inOneCase(kept), inOneCase(given)))));

export function holdsAStore(folder: string): boolean {
  return storeFolders().some((store) => isInside(real(folder), join(real(dirname(store)), basename(store))));
}

const keptFolders = (): string[] => storeFolders().filter(existsSync).map(real);

export function commandsNeedShield(): boolean {
  const { isInUse, problem } = storesElsewhere();
  return isInUse || problem !== null || [...keptFromCommands.values()].some((isKept) => isKept());
}

export const storeListProblem = (): string | null => storesElsewhere().problem;

export const NO_SHIELD = "This server keeps secrets, and it has no sandbox to keep them from a command, so nothing was run.";

const STARTS_OTHER_PROGRAMS = '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))';

function foldersAbove(path: string): string[] {
  const above = dirname(path);
  return above === path ? [] : [above, ...foldersAbove(above)];
}

function keptRules(folders: string[]): string[] {
  if (!folders.length) return [];
  const moved = [...new Set(folders.flatMap(foldersAbove))];
  return [`(deny file-read* file-write* ${folders.map((p) => `(subpath ${quote(p)})`).join(" ")})`, `(deny file-write-unlink ${moved.map((p) => `(literal ${quote(p)})`).join(" ")})`];
}

export const ownCode = (): string => dirname(dirname(realpathSync(fileURLToPath(import.meta.url))));
const PRIVATE_TMP = "/tmp";
const RESOLVER_SETTINGS = "/etc/resolv.conf";
const COMPUTING_CARDS = /^(nvidia.*|dri|kfd|accel.*|infiniband)$/;
const PERL = "/usr/bin/perl";
const OWN_SOCKETS_ONLY = 'my $rules = pack("QQQ", 0, 0, 1); my $set = syscall(444, $rules, 24, 0); exit 125 if $set < 0 || syscall(446, $set, 0) != 0; exec { $ARGV[0] } @ARGV; print STDERR "$ARGV[0]: $!\\n"; exit 127;';
const HOME_AS_PROJECT = "While a secret is stored no command runs in a folder that holds your whole home folder. Give the agent a project folder of its own.";

export class ShieldRefused extends Error {}

export function refuseWithoutStoreList(): void {
  const problem = storeListProblem();
  if (problem !== null) throw new ShieldRefused(problem);
}

export interface ShieldOptions {
  diesWithAnnex?: boolean;
  isHelper?: boolean;
  hasNetwork?: boolean;
  writes?: string[];
  visible?: string[];
}

export interface Shielded {
  file: string;
  args: string[];
  env: Record<string, string>;
  done(): void;
}

let socketsCanBeKept: boolean | undefined;
function canKeepSockets(): boolean {
  socketsCanBeKept ??= existsSync(PERL) && spawnSync(linuxSandbox()!, ["--unshare-user", "--ro-bind", "/", "/", "--dev", "/dev", PERL, "-e", OWN_SOCKETS_ONLY, "true"], { stdio: "ignore", timeout: 5000 }).status === 0;
  return socketsCanBeKept;
}

function openFolders(folder: string): void {
  chmodSync(folder, 0o700);
  for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) openFolders(join(folder, entry.name));
}

function removeTree(folder: string): void {
  openFolders(folder);
  rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

function clearAway(folder: string): void {
  try {
    removeTree(folder);
  } catch (e) {
    console.warn(`could not remove the temporary folder ${folder}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const overlaysTried = new Map<string, boolean>();

function copiesWork(args: string[], folders: string): boolean {
  const known = overlaysTried.get(folders);
  if (known !== undefined) return known;
  const works = spawnSync(linuxSandbox()!, ["--unshare-user", "--ro-bind", "/", "/", ...args, "true"], { stdio: "ignore", timeout: 10_000 }).status === 0;
  overlaysTried.set(folders, works);
  return works;
}

interface PrivateCaches {
  ownFolders: string[];
  copies: string[];
  copiedAt: string[];
  env: Record<string, string>;
}

const NO_CACHES: PrivateCaches = { ownFolders: [], copies: [], copiedAt: [], env: {} };

function privateCaches(own: string, tmp: string): PrivateCaches {
  const { ownFolders, copies, settings } = toolCaches(real(homedir()));
  const folderFor = (name: string): string => {
    const folder = join(own, name);
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const overlay = (from: string, at: string, i: number): string[] => ["--overlay-src", from, "--overlay", folderFor(`copy-${i}`), folderFor(`work-${i}`), at];
  const canCopy = process.platform === "linux" && (!copies.length || copiesWork(copies.flatMap(({ from }, i) => overlay(from, from, i)), copies.map(({ from }) => from).join(delimiter)));
  const env = Object.fromEntries(settings.filter(({ isInPlace }) => !canCopy || !isInPlace).map(({ name }) => [name, join(tmp, "annex-caches", name)]));
  const ownMounts = process.platform === "linux" ? ownFolders.flatMap((at, i) => ["--bind", folderFor(`own-${i}`), at]) : [];
  if (!canCopy) return { ...NO_CACHES, ownFolders: ownMounts, env };
  return { ownFolders: ownMounts, copies: copies.flatMap(({ from, at }, i) => overlay(from, at, i)), copiedAt: copies.map(({ at }) => at), env };
}

const canBeEmptied = (home: string): boolean => existsSync(home) && dirname(home) !== home;

function shownMount(path: string): string[] {
  if (!lstatSync(path).isSymbolicLink()) return ["--ro-bind-try", path, path];
  if (isOwnersFile(basename(path))) return ["--symlink", readlinkSync(path), path];
  return existsSync(path) ? ["--ro-bind-try", realpathSync(path), path] : [];
}

function homeMounts({ ownFolders, copies, copiedAt }: PrivateCaches): string[] {
  const home = real(homedir());
  if (!canBeEmptied(home)) return copies;
  const shown = shownInHome(home).filter((path) => !copiedAt.includes(path));
  return ["--tmpfs", home, ...ownFolders, ...shown.flatMap(shownMount), ...copies];
}

function stillThere(hidden: string[]): string[] {
  const home = real(homedir());
  if (!canBeEmptied(home)) return hidden;
  const shown = shownInHome(home);
  return hidden.filter((path) => !isInside(home, path) || shown.some((top) => isInside(top, path)));
}

const existing = (paths: string[]): string[] => [...new Set(paths.filter(existsSync).map(real))];

const hiddenFromShield = (): string[] => existing([...secretsInHome(homedir()), ...homeBeyondBuilds(homedir()), ...privatePaths()]);

const outermost = (paths: string[]): string[] => paths.filter((path) => !paths.some((top) => top !== path && isInside(top, path)));

export function refuseHiddenFoldersIn(folder: string): void {
  refuseWithoutStoreList();
  if (!commandsNeedShield()) return;
  const root = real(folder);
  const hidden = [...hiddenFromShield(), ...keptFolders()].find((path) => isInside(root, path));
  if (hidden) throw new ShieldRefused(`${hidden} lies in the job's folder, and a container would show it to the job. While a secret is stored such a job does not run in a container.`);
}

const covering = (path: string): string[] => (statSync(path).isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]);

const isFolder = (path: string): boolean => statSync(path).isDirectory();

function hiddenInside(root: string, hidden: string[], isReadOnly = false): string[] {
  const inside = outermost(hidden.filter((p) => p !== root && isInside(root, p)));
  const between = [...new Set(inside.flatMap(foldersAbove))].filter((p) => p !== root && isInside(root, p) && !inside.some((top) => isInside(top, p))).sort((a, b) => a.length - b.length);
  return [...between.flatMap((p) => [isReadOnly ? "--ro-bind" : "--bind", p, p]), ...inside.flatMap(covering), ...inside.filter(isFolder).flatMap((p) => ["--remount-ro", p])];
}

function programFolders(file: string, hidden: string[]): string[] {
  const named = [...(process.env.PATH ?? "").split(delimiter), ...(isAbsolute(file) ? [file] : [])].filter((p) => isAbsolute(p) && existsSync(p));
  const own = [...keptFolders(), ...privatePaths().filter(existsSync).map(real)];
  const opensAHiddenOne = (p: string): boolean => hidden.some((top) => isInside(p, top) && (top !== p || isFolder(p)));
  return named.filter((p) => hidden.some((top) => isInside(top, real(p))) && !opensAHiddenOne(real(p)) && !own.some((top) => isInside(top, real(p)) || isInside(real(p), top)));
}

const holdsOwnCode = (root: string): boolean => isInside(root, ownCode());

export function shield(file: string, args: string[], cwd: string | null, opts: ShieldOptions = {}): Shielded {
  if (!jailAvailable()) throw new Error(NO_SHIELD);
  if (!opts.isHelper) refuseWithoutStoreList();
  const root = cwd === null ? null : real(cwd);
  if (root !== null && !opts.isHelper && isInside(root, real(homedir()))) throw new ShieldRefused(HOME_AS_PROJECT);
  const isReadOnly = root !== null && !opts.isHelper && holdsOwnCode(root);
  const writes = existing([...(root === null || isReadOnly ? [] : [root]), ...(opts.writes ?? [])]);
  const git = root === null || opts.isHelper ? null : join(root, ".git");
  const nested = git === null ? [] : gitFoldersBeforeARun(root!).filter((p) => p !== git && !lstatSync(p).isSymbolicLink());
  const releaseGit = git === null || isReadOnly ? () => undefined : keepGitFolderFromBeingMade(git);
  const gitFolders = [...(git !== null && existsSync(git) ? [git] : []), ...nested];
  const own = realpathSync(mkdtempSync(join(tmpdir(), "annex-shield-")));
  const scratch = join(own, "tmp");
  mkdirSync(scratch);
  const tmp = process.platform === "linux" ? PRIVATE_TMP : scratch;
  const caches = opts.isHelper ? NO_CACHES : privateCaches(own, tmp);
  const hidden = hiddenFromShield();
  const kept = keptFolders();
  const plan: ShieldPlan = { file, args, root, isReadOnly, writes, gitFolders, scratch, caches, hidden, kept, opts };
  const launch = process.platform === "linux" ? linuxShield(plan) : macShield(plan);
  return {
    ...launch,
    env: { TMPDIR: tmp, ...(opts.isHelper ? { HOME: tmp } : { PERL_BADLANG: "0" }), ...caches.env },
    done: () => {
      releaseGit();
      clearAway(own);
    },
  };
}

interface ShieldPlan {
  file: string;
  args: string[];
  root: string | null;
  isReadOnly: boolean;
  writes: string[];
  gitFolders: string[];
  scratch: string;
  caches: PrivateCaches;
  hidden: string[];
  kept: string[];
  opts: ShieldOptions;
}

function linuxShield({ file, args, root, isReadOnly, writes, gitFolders, scratch, caches, hidden, kept, opts }: ShieldPlan): { file: string; args: string[] } {
  const hasNetwork = opts.hasNetwork !== false;
  const secrets = [...new Set([...hidden, ...kept])];
  const home = real(homedir());
  const isGoneWithTmp = (p: string): boolean => isInside(PRIVATE_TMP, p) && !isInside(home, p);
  const outside = outermost(stillThere(secrets).filter((p) => !writes.some((top) => isInside(top, p)) && !isGoneWithTmp(p)));
  const cards = opts.isHelper ? [] : readdirSync("/dev").filter((name) => COMPUTING_CARDS.test(name)).map((name) => join("/dev", name));
  const shown = [...(isReadOnly ? [root!] : []), ...programFolders(file, [...hidden, PRIVATE_TMP]), ...(opts.visible ?? []), ...(hasNetwork ? [real(RESOLVER_SETTINGS)] : [])].filter(existsSync);
  const isSeparate = opts.diesWithAnnex !== false;
  const keepsSockets = !opts.isHelper && canKeepSockets();
  return {
    file: linuxSandbox()!,
    args: [
      ...(isSeparate ? ["--die-with-parent", "--new-session"] : []),
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-cgroup-try",
      ...(hasNetwork ? [] : ["--unshare-net"]),
      "--cap-drop", "ALL",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      ...cards.flatMap((p) => ["--dev-bind", p, p]),
      "--proc", "/proc",
      "--bind", scratch, PRIVATE_TMP,
      "--tmpfs", "/run",
      ...homeMounts(caches),
      ...outside.flatMap(covering),
      ...shown.flatMap((p) => ["--ro-bind", real(p), p]),
      ...writes.flatMap((p) => ["--bind", p, p]),
      ...gitFolders.flatMap((p) => ["--ro-bind", p, p]),
      ...writes.flatMap((top) => hiddenInside(top, secrets)),
      ...(isReadOnly ? hiddenInside(root!, secrets, true) : []),
      ...["/run", ...(canBeEmptied(home) ? [home] : []), ...outside.filter(isFolder)].flatMap((p) => ["--remount-ro", p]),
      "--chdir", root ?? "/",
      "--",
      ...(keepsSockets ? [PERL, "-e", OWN_SOCKETS_ONLY] : []),
      file,
      ...args,
    ],
  };
}

const subpaths = (paths: string[]): string => paths.map((p) => `(subpath ${quote(p)})`).join(" ");

function macHome(): string[] {
  const home = real(homedir());
  if (!canBeEmptied(home)) return [];
  const named = shownInHome(home).filter(existsSync);
  const shown = named.map(real);
  const links = named.filter((p) => lstatSync(p).isSymbolicLink());
  return [`(deny file-read* (subpath ${quote(home)}))`, ...(shown.length ? [`(allow file-read* ${subpaths(shown)})`] : []), ...pathResolutionThrough([...new Set([home, ...links, ...[...links, ...shown].flatMap((p) => hiddenFoldersAbove(p, [home]))])])];
}

const MAC_RESOLVER = "/private/var/run/mDNSResponder";

function macShield({ file, args, writes, gitFolders, scratch, hidden, kept, opts }: ShieldPlan): { file: string; args: string[] } {
  const outside = hidden.filter((p) => !writes.some((top) => isInside(top, p)));
  const inside = hidden.filter((p) => !outside.includes(p) && !writes.includes(p));
  const shown = [...programFolders(file, hidden), ...(opts.visible ?? []).filter(existsSync)].map(real);
  const profile = [
    "(version 1)",
    "(allow default)",
    ...(opts.hasNetwork === false ? ["(deny network*)"] : ['(deny network-outbound (subpath "/"))', `(allow network-outbound (literal ${quote(MAC_RESOLVER)}) ${subpaths([...writes, scratch])})`]),
    "(deny file-write*)",
    `(allow file-write* ${subpaths([...writes, scratch])} (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
    '(allow file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp\\.[^/]+(/|$)"))',
    ...gitFolders.map((p) => `(deny file-write* (subpath ${quote(p)}))`),
    ...macHome(),
    ...(outside.length ? [`(deny file-read* ${subpaths(outside)})`] : []),
    ...(writes.length + shown.length ? [`(allow file-read* ${subpaths([...writes, ...shown])})`] : []),
    ...pathResolutionThrough([...writes, ...shown].flatMap((p) => hiddenFoldersAbove(p, [real(homedir()), ...outside]))),
    ...keptRules([...inside, ...kept]),
    "(deny lsopen)",
    "(deny appleevent-send)",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
    STARTS_OTHER_PROGRAMS,
  ].join("\n");
  return { file: SANDBOX, args: ["-p", profile, file, ...args] };
}

export interface Jailed {
  file: string;
  args: string[];
  /** HOME and TMPDIR for the command: a private folder, removed by `done`. */
  env: { HOME: string; TMPDIR: string };
  done(): void;
}

const emptyGitFolders = new Map<string, number>();

function keepGitFolderFromBeingMade(git: string): () => void {
  const ours = emptyGitFolders.has(git);
  if (!ours && existsSync(git)) return () => undefined;
  if (!ours) mkdirSync(git);
  emptyGitFolders.set(git, (emptyGitFolders.get(git) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = emptyGitFolders.get(git)! - 1;
    if (left > 0) return void emptyGitFolders.set(git, left);
    emptyGitFolders.delete(git);
    if (readdirSync(git).length === 0) rmdirSync(git);
  };
}

function withoutShortNames(p: string): string {
  if (existsSync(p)) return realpathSync.native(p);
  const parent = dirname(p);
  return parent === p ? p : join(withoutShortNames(parent), basename(p));
}

function real(p: string): string {
  if (process.platform === "win32") return withoutShortNames(resolve(p));
  return existsSync(p) ? realpathSync(p) : resolve(p);
}

const isInside = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

export function hiddenFoldersAbove(root: string, hidden: string[]): string[] {
  const above = new Set<string>();
  for (const top of hidden) {
    if (top === root || !isInside(top, root)) continue;
    for (let at = dirname(root); isInside(top, at); at = dirname(at)) {
      above.add(at);
      if (at === top) break;
    }
  }
  return [...above];
}
const quote = (p: string): string => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function pathResolutionThrough(folders: string[]): string[] {
  return folders.length ? [`(allow file-read-metadata ${folders.map((p) => `(literal ${quote(p)})`).join(" ")})`] : [];
}

export interface JailOptions {
  readable?: string[];
  socketFolder?: string;
  isReadOnly?: boolean;
  hasNetwork?: boolean;
  program?: CheckedProgram;
}

/** `readable`: folders under /tmp that must stay visible (read-only), such as a store check's own files. */
export function jail(file: string, args: string[], writable: string, opts: JailOptions = {}): Jailed {
  if (process.platform === "linux" && !linuxSandbox()) throw new Error(NO_JAIL);
  refuseWithoutStoreList();
  const root = real(writable);
  const isStrict = commandsNeedShield();
  if (isStrict && isInside(root, real(homedir()))) throw new ShieldRefused(HOME_AS_PROJECT);
  const watch = watchGitFilesDuring(root);
  const gitFolders = watch.gitFolders.filter((p) => !lstatSync(p).isSymbolicLink());
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "annex-jail-")));
  const kept = keptFolders();
  const isReadOnly = opts.isReadOnly === true || (isStrict && holdsOwnCode(root));
  const secrets = [...secretsInHome(homedir()), ...(isStrict ? homeBeyondBuilds(homedir()) : []), ...privatePaths(), ...kept, dropDir()].map(real).filter((p) => p !== root);
  const done = () => {
    rmSync(scratch, { recursive: true, force: true });
    watch.finish();
  };
  if (process.platform === "linux") {
    const bwrap = linuxSandbox();
    if (!bwrap) throw new Error(NO_JAIL);
    // Applied in order: later mounts win, so the job folder stays writable even under a hidden one.
    const hidden = secrets.filter(existsSync);
    const home = real(homedir());
    const isHomeEmptied = isStrict && canBeEmptied(home) && !isInside(PRIVATE_TMP, home);
    const covered = isStrict ? outermost([...new Set(isHomeEmptied ? stillThere(hidden) : hidden)]) : hidden;
    const hide = covered.flatMap((p) => (statSync(p).isDirectory() ? ["--tmpfs", p] : ["--ro-bind", "/dev/null", p]));
    const show = [...(opts.readable ?? []), ...(opts.hasNetwork ? [RESOLVER_SETTINGS] : [])].map(real).filter(existsSync).flatMap((p) => ["--ro-bind", p, p]);
    // The empty folders put over /tmp, /run and secrets would take writes that vanish afterwards,
    // so a command could seem to succeed; make them read-only once everything is mounted.
    const keptInside = isStrict ? [] : kept.filter((p) => isInside(root, p));
    const seal = ["/tmp", "/run", ...(isHomeEmptied ? [home] : []), ...keptInside.filter(isFolder), ...covered.filter((p) => statSync(p).isDirectory())].flatMap((p) => ["--remount-ro", p]);
    const git = join(root, ".git");
    const releaseGit = keepGitFolderFromBeingMade(git);
    return {
      file: bwrap,
      args: [
        "--unshare-all", // no network (only its own loopback), its own processes, no other users' view
        ...(opts.hasNetwork ? ["--share-net"] : []),
        "--die-with-parent",
        "--new-session", // cannot type into the terminal that started it
        "--cap-drop", "ALL",
        "--ro-bind", "/", "/",
        "--dev", "/dev",
        "--proc", "/proc",
        "--tmpfs", "/tmp",
        "--tmpfs", "/run", // sockets for the desktop session, ssh-agent and docker
        ...(isHomeEmptied ? homeMounts(NO_CACHES) : []),
        ...hide,
        ...show,
        isReadOnly ? "--ro-bind" : "--bind", root, root,
        ...(existsSync(git) ? ["--ro-bind", git, git] : []), // Git runs hooks from here, outside any sandbox
        ...gitFolders.filter((p) => p !== git).flatMap((p) => ["--ro-bind", p, p]),
        ...keptInside.flatMap(covering),
        ...(isStrict ? hiddenInside(root, hidden, isReadOnly) : []),
        "--bind", scratch, scratch,
        ...(opts.socketFolder ? ["--ro-bind", opts.socketFolder, opts.socketFolder] : []),
        ...(opts.program ? ["--ro-bind", opts.program.copy, opts.program.path] : []),
        ...seal,
        "--chdir", root,
        "--",
        file,
        ...args,
      ],
      env: { HOME: scratch, TMPDIR: scratch },
      done: () => {
        releaseGit();
        done();
      },
    };
  }
  const profile = [
    "(version 1)",
    "(allow default)",
    ...(opts.hasNetwork ? [] : ["(deny network*)"]),
    // Each direction on its own: a rule on the local address alone would also let a connection out.
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    "(deny file-write*)",
    `(allow file-write* ${isReadOnly ? "" : `(subpath ${quote(root)}) `}(subpath ${quote(scratch)}) (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
    // macOS mktemp ignores TMPDIR and always uses the user's temporary folder; only its own names.
    '(allow file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp\\.[^/]+(/|$)"))',
    // Git runs hooks from here, outside any sandbox, when Annex later commits or diffs.
    `(deny file-write* (subpath ${quote(join(root, ".git"))}))`,
    ...gitFolders.map((p) => `(deny file-write* (subpath ${quote(p)}))`),
    ...(isStrict ? macHome() : []),
    `(deny file-read* ${subpaths(secrets)})`,
    // The job's own folder stays readable even if it sits under a protected one.
    `(allow file-read* (subpath ${quote(root)}))`,
    ...pathResolutionThrough(hiddenFoldersAbove(root, isStrict ? [real(homedir()), ...secrets] : secrets)),
    ...keptRules(isStrict ? [...new Set([...kept, ...secrets.filter((p) => isInside(root, p))])] : kept),
    ...(opts.socketFolder ? [`(allow file-read* (subpath ${quote(real(opts.socketFolder))}))`, `(allow network-outbound (subpath ${quote(real(opts.socketFolder))}))`] : []),
    "(deny lsopen)",
    "(deny appleevent-send)",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
    STARTS_OTHER_PROGRAMS,
    // ps is setuid, which the sandbox cannot run; it only lists processes.
    ...(commandsNeedShield() ? [] : ['(allow process-exec (literal "/bin/ps") (with no-sandbox))']),
  ].join("\n");
  return {
    file: SANDBOX,
    args: ["-p", profile, opts.program?.copy ?? file, ...args],
    env: { HOME: scratch, TMPDIR: scratch },
    done,
  };
}
