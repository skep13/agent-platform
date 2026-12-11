import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * A real boundary for commands that run with nobody watching, using the macOS sandbox:
 * no network beyond this machine, writes only inside the folder given and a private temporary
 * folder, no reading of keys or Annex's own data, and no starting apps outside the sandbox.
 * Where there is no sandbox (Linux, Windows) such commands do not run at all.
 */
const SANDBOX = "/usr/bin/sandbox-exec";

export const jailAvailable = (): boolean => process.platform === "darwin" && existsSync(SANDBOX);

export const NO_JAIL = "This needs a sandbox, which Annex only has on macOS, so nothing was run.";

const SECRET_PATHS = [".annex", ".tether", ".ssh", ".aws", ".gnupg", ".netrc", ".hermes", ".config/gh", "Library/Keychains"];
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

const real = (p: string): string => (existsSync(p) ? realpathSync(p) : resolve(p));
const quote = (p: string): string => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function jail(file: string, args: string[], writable: string): Jailed {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "annex-jail-")));
  const root = real(writable);
  const secrets = [...SECRET_PATHS.map((p) => join(homedir(), p)), ...extraSecrets].map(real);
  const profile = [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    // Each direction on its own: a rule on the local address alone would also let a connection out.
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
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
    done: () => rmSync(scratch, { recursive: true, force: true }),
  };
}
