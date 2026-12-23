import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dropDir } from "./dropbox.js";
import { watchGitFilesDuring } from "./git-hardening.js";
import { dirname, join, resolve, sep } from "node:path";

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

const real = (p: string): string => (existsSync(p) ? realpathSync(p) : resolve(p));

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

/** `readable`: folders under /tmp that must stay visible (read-only), such as a store check's own files. */
export function jail(file: string, args: string[], writable: string, opts: { readable?: string[] } = {}): Jailed {
  if (process.platform === "linux" && !linuxSandbox()) throw new Error(NO_JAIL);
  const root = real(writable);
  const watch = watchGitFilesDuring(root);
  const gitFolders = watch.gitFolders.filter((p) => !lstatSync(p).isSymbolicLink());
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "annex-jail-")));
  const secrets = [...secretsInHome(homedir()), ...extraSecrets, dropDir()].map(real).filter((p) => p !== root);
  const done = () => {
    rmSync(scratch, { recursive: true, force: true });
    watch.finish();
  };
  if (process.platform === "linux") {
    const bwrap = linuxSandbox();
    if (!bwrap) throw new Error(NO_JAIL);
    // Applied in order: later mounts win, so the job folder stays writable even under a hidden one.
    const hidden = secrets.filter(existsSync);
    const hide = hidden.flatMap((p) => (statSync(p).isDirectory() ? ["--tmpfs", p] : ["--ro-bind", "/dev/null", p]));
    const show = (opts.readable ?? []).map(real).filter(existsSync).flatMap((p) => ["--ro-bind", p, p]);
    // The empty folders put over /tmp, /run and secrets would take writes that vanish afterwards,
    // so a command could seem to succeed; make them read-only once everything is mounted.
    const seal = ["/tmp", "/run", ...hidden.filter((p) => statSync(p).isDirectory())].flatMap((p) => ["--remount-ro", p]);
    const git = join(root, ".git");
    const releaseGit = keepGitFolderFromBeingMade(git);
    return {
      file: bwrap,
      args: [
        "--unshare-all", // no network (only its own loopback), its own processes, no other users' view
        "--die-with-parent",
        "--new-session", // cannot type into the terminal that started it
        "--cap-drop", "ALL",
        "--ro-bind", "/", "/",
        "--dev", "/dev",
        "--proc", "/proc",
        "--tmpfs", "/tmp",
        "--tmpfs", "/run", // sockets for the desktop session, ssh-agent and docker
        ...hide,
        ...show,
        "--bind", root, root,
        ...(existsSync(git) ? ["--ro-bind", git, git] : []), // Git runs hooks from here, outside any sandbox
        ...gitFolders.filter((p) => p !== git).flatMap((p) => ["--ro-bind", p, p]),
        "--bind", scratch, scratch,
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
    "(deny network*)",
    // Each direction on its own: a rule on the local address alone would also let a connection out.
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    "(deny file-write*)",
    `(allow file-write* (subpath ${quote(root)}) (subpath ${quote(scratch)}) (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
    // macOS mktemp ignores TMPDIR and always uses the user's temporary folder; only its own names.
    '(allow file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp\\.[^/]+(/|$)"))',
    // Git runs hooks from here, outside any sandbox, when Annex later commits or diffs.
    `(deny file-write* (subpath ${quote(join(root, ".git"))}))`,
    ...gitFolders.map((p) => `(deny file-write* (subpath ${quote(p)}))`),
    `(deny file-read* ${secrets.map((p) => `(subpath ${quote(p)})`).join(" ")})`,
    // The job's own folder stays readable even if it sits under a protected one.
    `(allow file-read* (subpath ${quote(root)}))`,
    ...pathResolutionThrough(hiddenFoldersAbove(root, secrets)),
    "(deny lsopen)",
    "(deny appleevent-send)",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
    '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))',
    // ps is setuid, which the sandbox cannot run; it only lists processes.
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
  ].join("\n");
  return {
    file: SANDBOX,
    args: ["-p", profile, file, ...args],
    env: { HOME: scratch, TMPDIR: scratch },
    done,
  };
}
