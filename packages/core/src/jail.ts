import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

const SECRET_PATHS = [".annex", ".tether", ".ssh", ".aws", ".gnupg", ".netrc", ".config/gh", "Library/Keychains"];
const extraSecrets = new Set<string>();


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
const quote = (p: string): string => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** `readable`: folders under /tmp that must stay visible (read-only), such as a store check's own files. */
export function jail(file: string, args: string[], writable: string, opts: { localhost?: boolean; readable?: string[] } = {}): Jailed {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "annex-jail-")));
  const root = real(writable);
  const secrets = [...SECRET_PATHS.map((p) => join(homedir(), p)), ...extraSecrets].map(real);
  const done = () => rmSync(scratch, { recursive: true, force: true });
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
    // Connecting to this machine reaches Annex's own API, model servers and tunnels, and the macOS
    // sandbox cannot leave out single ports, so only fixed scripts from the repository (store
    // checks, which test against servers they start) get it. (On Linux each run has its own
    // empty network, so this machine's services are out of reach either way.)
    ...(opts.localhost ? ['(allow network-outbound (remote ip "localhost:*"))'] : []),
    "(deny file-write*)",
    `(allow file-write* (subpath ${quote(root)}) (subpath ${quote(scratch)}) (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
    // macOS mktemp ignores TMPDIR and always uses the user's temporary folder; only its own names.
    '(allow file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp\\.[^/]+(/|$)"))',
    // Git runs hooks from here, outside any sandbox, when Annex later commits or diffs.
    `(deny file-write* (subpath ${quote(join(root, ".git"))}))`,
    `(deny file-read* ${secrets.map((p) => `(subpath ${quote(p)})`).join(" ")})`,
    // The job's own folder stays readable even if it sits under a protected one.
    `(allow file-read* (subpath ${quote(root)}))`,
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
