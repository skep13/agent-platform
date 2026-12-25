import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as nativeJoin, posix, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import type { CommandRunner, ServiceHost } from "../src/install.js";
import {
  buildMacDaemonPlist,
  buildMacInstallScript,
  buildMacUninstallScript,
  folderCheckFunctions,
  freeIdLines,
  lockKeptConfig,
  removeServiceCrontab,
  MAC_ACCOUNT,
  MAC_DAEMON_PATH,
  MAC_HOME,
  MAC_SHARED_PARENT,
  MAC_SHARED_WORK_DIR,
  ownerHomeLines,
  publishConfig,
  refuseUnsafeConfig,
} from "../src/system-service-macos.js";
import { cli } from "./harness.js";

const { join } = posix;
const onWindows = process.platform === "win32";
const runsAsRoot = !onWindows && process.getuid?.() === 0;
const BSD_STAT_STAND_IN = [
  "if ! stat -f %i / >/dev/null 2>&1; then",
  '  stat() { follow=""; if [ "$1" = -L ]; then follow=-L; shift; fi; if [ "$1" != -f ]; then command stat $follow "$@"; return; fi; shift; for last; do :; done; flags=0; if [ -e "$last.test-uchg" ]; then flags=2; fi; format=$(printf \'%s\' "$1" | sed "s/%l/%h/g; s/%f/$flags/g"); shift; command stat $follow -c "$format" "$@"; }',
  "fi",
].join("\n");
function linkLikeMacOS(existing: string, newName: string): void {
  if (existsSync(`${existing}.test-uchg`)) {
    throw Object.assign(new Error(`EPERM: operation not permitted, link '${existing}' -> '${newName}'`), { code: "EPERM" });
  }
  linkSync(existing, newName);
}

const SET_TEST_FLAGS = [
  "if command -v chflags >/dev/null 2>&1; then",
  '  set_test_flags() { command chflags "$@"; }',
  "else",
  '  set_test_flags() { case "$2" in uchg) : > "$3.test-uchg";; nouchg) rm -f "$3.test-uchg";; esac; }',
  "fi",
].join("\n");
const posixPath = (path: string) => path.split(sep).join("/").replace(/^[A-Za-z]:/, "");

let root: string;
let realRoot: string;
let calls: string[];

const runner: CommandRunner = async (command, args) => {
  calls.push([command, ...args].join(" "));
  return { status: 0, output: "ran" };
};

function macHost(overrides: Partial<ServiceHost> = {}): ServiceHost {
  const corePath = join(root, "repo", "packages", "core", "dist", "main.js");
  mkdirSync(join(root, "repo", "packages", "core", "dist"), { recursive: true });
  writeFileSync(corePath, "");
  return { platform: "darwin", home: "/Users/alice", env: { USER: "alice" }, nodePath: "/usr/local/bin/node", corePath, uid: 501, cwd: root, run: runner, sleep: async () => undefined, ...overrides };
}

const asRoot = (overrides: Partial<ServiceHost> = {}) => macHost({ uid: 0, home: "/var/root", env: { SUDO_USER: "alice", USER: "root" }, ...overrides });
const run = (args: string[], host: ServiceHost) => cli(args, null, { serviceHost: host });
const installScript = (host: ServiceHost, options: Partial<{ force: boolean; config: string }> = {}) =>
  buildMacInstallScript(host, "alice", join(root, "repo"), options.config ?? join(root, "repo", "config.yaml"), { print: false, force: false, ...options });
const uninstallScript = (purge: boolean) => buildMacUninstallScript("alice", { print: false, purge });
const checkSyntax = (script: string) =>
  new Promise<number>((done) => execFile("/bin/sh", ["-n", "-c", script], (error) => done(error ? 1 : 0)));
const runShell = (script: string) =>
  new Promise<{ code: number; out: string; err: string }>((done) => execFile("/bin/sh", ["-c", script], (error, out, err) => done({ code: error ? 1 : 0, out, err })));

beforeEach(() => {
  realRoot = mkdtempSync(nativeJoin(tmpdir(), "annex-mac-"));
  root = posixPath(realRoot);
  calls = [];
});
afterEach(() => {
  if (process.platform === "darwin") execFileSync("chflags", ["-R", "nouchg", realRoot]);
  rmSync(realRoot, { recursive: true, force: true });
});

describe("the help on the own-account service", () => {
  it("names macOS, where it runs as _annex", () => {
    const entry = USAGE.slice(USAGE.indexOf("install --system [--print]"), USAGE.indexOf("uninstall --system [--purge]"));
    expect(entry).toMatch(/Linux and macOS/);
    expect(entry).toContain(`(${MAC_ACCOUNT} on macOS)`);
    expect(entry).toMatch(/Windows/);
  });
});

describe("the LaunchDaemon plist", () => {
  const plist = buildMacDaemonPlist("/usr/local/bin/node");

  it("runs the copied core as the hidden account from its own home", () => {
    expect(plist).toContain("<key>UserName</key>\n  <string>_annex</string>");
    expect(plist).toContain("<key>GroupName</key>\n  <string>_annex</string>");
    expect(plist).toContain("<key>InitGroups</key>\n  <true/>");
    expect(plist).toContain(`<key>WorkingDirectory</key>\n  <string>${MAC_HOME}</string>`);
    expect(plist).toContain("<string>/opt/annex/packages/core/dist/main.js</string>");
    expect(plist).toContain("<string>/usr/local/bin/node</string>");
    expect(plist).toContain("<string>/etc/annex/env</string>");
    expect(plist).toContain(`<key>HOME</key>\n    <string>${MAC_HOME}</string>`);
    expect(plist).toContain("<key>AGENT_PLATFORM_CONFIG</key>\n    <string>/var/lib/annex/config.yaml</string>");
  });

  it("starts at boot, restarts after a failure, keeps logs and shuts others out of new files", () => {
    expect(plist).toContain("<key>Label</key>\n  <string>ai.annex.core</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>");
    expect(plist).toContain("<key>ThrottleInterval</key>\n  <integer>10</integer>");
    expect(plist).toContain("<key>Umask</key>\n  <integer>7</integer>");
    expect(plist).toContain("<key>StandardOutPath</key>\n  <string>/var/log/annex/annex.log</string>");
    expect(plist).toContain("<key>StandardErrorPath</key>\n  <string>/var/log/annex/annex.log</string>");
  });

  it("escapes a node path that holds XML characters", () => {
    expect(buildMacDaemonPlist("/opt/a&b/node")).toContain("<string>/opt/a&amp;b/node</string>");
  });
});

describe("the macOS install script", () => {
  const script = () => installScript(macHost());

  it.skipIf(onWindows)("is valid shell and runs as root for the owner", async () => {
    expect(await checkSyntax(script())).toBe(0);
    expect(script()).toContain("OWNER='alice'");
    expect(script()).toContain('[ "$(id -u)" = 0 ]');
  });

  it("makes a hidden role account with a free id under 500 and no login shell", () => {
    const text = script();
    expect(text).toContain("dscl . -create /Users/_annex UserShell /usr/bin/false");
    expect(text).toContain("dscl . -create /Users/_annex IsHidden 1");
    expect(text).toContain(`dscl . -create /Users/_annex NFSHomeDirectory ${MAC_HOME}`);
    expect(text).toContain('dscl . -create /Users/_annex UniqueID "$ANNEX_ID"');
    expect(text).toContain('dscl . -create /Groups/_annex PrimaryGroupID "$ANNEX_ID"');
    expect(text).toContain("dscl . -create /Users/_annex Password '*'");
    expect(text).not.toMatch(/useradd|runuser|systemctl|journalctl/);
  });

  it("waits for the core to answer before it copies the token", () => {
    const text = script();
    expect(text).toContain("curl -fsS -m 2 -o /dev/null http://127.0.0.1:4400/api/health");
    expect(text.indexOf("/api/health")).toBeGreaterThan(text.indexOf("6/6"));
    expect(text.indexOf("/api/health")).toBeLessThan(text.indexOf("owner-token\" ]"));
  });

  it("writes the plist root-owned and starts it with launchctl", () => {
    const text = script();
    expect(text).toContain(`chown root:wheel ${MAC_DAEMON_PATH}.tmp`);
    expect(text).toContain(`mv -f ${MAC_DAEMON_PATH}.tmp ${MAC_DAEMON_PATH}`);
    expect(text).toContain(`launchctl bootstrap system ${MAC_DAEMON_PATH}`);
    expect(text).toContain("launchctl kickstart -k system/ai.annex.core");
    expect(text).toContain("UserName");
  });

  it("copies the program to a root-owned folder and keeps the data for the account alone", () => {
    const text = script();
    expect(text).toContain("chown -R root:wheel /opt/annex.new");
    expect(text).toContain(`install -d -o ${MAC_ACCOUNT} -g ${MAC_ACCOUNT} -m 0700 ${MAC_HOME}`);
  });

  it("keeps the log folder root-owned and gives the account only its log file", () => {
    const text = script();
    expect(text).not.toContain(`install -d -o ${MAC_ACCOUNT} -g ${MAC_ACCOUNT} -m 0750 /var/log/annex`);
    expect(text).toContain("install -d -o root -g wheel -m 0755 /var/log/annex");
    expect(text).toContain("chown -h root:wheel /var/log/annex");
    expect(text).toContain("then rm -rf /var/log/annex/annex.log.1; mv -f /var/log/annex/annex.log /var/log/annex/annex.log.1; fi");
    expect(text).toContain("chmod -h -N /var/log/annex");
    expect(text.indexOf("chflags -h nouchg,nouappnd /var/log/annex/annex.log;")).toBeLessThan(text.indexOf("mv -f /var/log/annex/annex.log"));
    expect(text).toContain("chflags -h nouchg,nouappnd /var/log/annex/annex.log.1;");
    expect(text).not.toContain(": > /var/log/annex/annex.log");
    expect(text).toContain("NEW_LOG=$(mktemp /var/log/annex/annex.log.XXXXXX)");
    expect(text).toContain(`chown -h ${MAC_ACCOUNT}:${MAC_ACCOUNT} "$NEW_LOG"`);
    expect(text).toContain('mv "$NEW_LOG" /var/log/annex/annex.log');
    expect(text.indexOf("chown -h root:wheel /var/log/annex")).toBeLessThan(text.indexOf("mv -f /var/log/annex/annex.log"));
  });

  it("copies Node only when it lives where the account cannot read", () => {
    expect(script()).not.toContain("/opt/annex.new/bin/node");
    const inHome = installScript(macHost({ nodePath: "/Users/alice/.nvm/versions/node/v22/bin/node" }));
    expect(inHome).toContain("cp \"$NODE\" /opt/annex.new/bin/node");
    expect(inHome).toContain("<string>/opt/annex/bin/node</string>");
    const shared = installScript(macHost({ nodePath: "/Users/Shared/tools/node" }));
    expect(shared).not.toContain("/opt/annex.new/bin/node");
  });

  it("puts the shared work folder inside a root-owned folder, not straight in the world-writable /Users/Shared", () => {
    expect(MAC_SHARED_PARENT).toBe("/Users/Shared/annex");
    expect(MAC_SHARED_WORK_DIR).toBe("/Users/Shared/annex/work");
    const text = script();
    expect(text).toContain(`mkdir -m 0755 ${MAC_SHARED_PARENT}`);
    expect(text).toContain(`is_real_dir_owned_by ${MAC_SHARED_PARENT} 0 && is_shut_to_others ${MAC_SHARED_PARENT}`);
    expect(text).toContain(`chown -h root:wheel ${MAC_SHARED_PARENT}`);
    expect(text).toContain(`mkdir -m 0770 ${MAC_SHARED_WORK_DIR}`);
    expect(text.indexOf(`chown -h root:wheel ${MAC_SHARED_PARENT}`)).toBeLessThan(text.indexOf(`mkdir -m 0770 ${MAC_SHARED_WORK_DIR}`));
    expect(text).toContain(`for dir in /Users /Users/Shared; do`);
  });

  it("never follows a link when it makes or changes the shared folders, and checks them again after", () => {
    const text = script();
    expect(text).not.toMatch(/install -d[^\n]*\/Users\/Shared/);
    expect(text).not.toMatch(/chmod \+a/);
    expect(text).toContain(`chown -h "$OWNER":${MAC_ACCOUNT} ${MAC_SHARED_WORK_DIR}`);
    expect(text).toContain(`chmod -h 0770 ${MAC_SHARED_WORK_DIR}`);
    expect(text).toContain(`chmod -h -N ${MAC_SHARED_WORK_DIR}`);
    const recheck = `is_real_dir_owned_by ${MAC_SHARED_WORK_DIR} "$OWNER" ${MAC_ACCOUNT}`;
    expect(text.lastIndexOf(recheck)).toBeGreaterThan(text.lastIndexOf(`chmod -h +a`));
  });

  it("gives the account no delete right on the shared folder itself, only on what is inside it", () => {
    const text = script();
    const entries = [...text.matchAll(/chmod -h \+a "(group:_annex|user:\$OWNER) allow ([a-z_,]+)" \/Users\/Shared\/annex\/work/g)];
    expect(entries.map((entry) => entry[1]).sort()).toEqual(["group:_annex", "group:_annex", "user:$OWNER", "user:$OWNER"]);
    for (const [, , rights] of entries) {
      const list = rights!.split(",");
      if (list.includes("only_inherit")) {
        expect(list).toEqual(expect.arrayContaining(["delete", "file_inherit", "directory_inherit", "read", "write"]));
      } else {
        expect(list).not.toContain("delete");
        expect(list).not.toContain("file_inherit");
        expect(list).toContain("delete_child");
      }
    }
  });

  it("trusts repositories in the shared folder as the account, and names the command without a doubled sudo", () => {
    const text = script();
    expect(text).toContain(`git config --global --add safe.directory '${MAC_SHARED_WORK_DIR}/*'`);
    expect(text).toContain(`sudo -u _annex -H env HOME=/var/lib/annex git config --global --add safe.directory ${MAC_SHARED_WORK_DIR}/<repo>`);
    expect(text).not.toContain("sudo sudo");
  });

  it("runs with the system PATH and checks the git the daemon runs, as the account", () => {
    const text = script();
    expect(text.split("\n").slice(0, 3)).toEqual(["#!/bin/sh", "set -eu", "PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH"]);
    expect(text).toContain("SERVICE_GIT=$(sudo -u _annex -H env HOME=/var/lib/annex PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin git --version 2>/dev/null)");
    expect(text).not.toContain("$(git --version");
    expect(text).toContain("is older than 2.46");
  });

  it("never writes into the account's home as root: the config is staged in /etc/annex, moved in, and locked", () => {
    const text = script();
    expect(text).not.toMatch(/install [^\n]*\/var\/lib\/annex\/config\.yaml/);
    expect(text).toContain("CONFIG_COPY=$(mktemp /etc/annex/config.XXXXXX)");
    expect(text).toContain('chown root:_annex "$CONFIG_COPY"');
    expect(text).toContain(`mv -f "$CONFIG_COPY" '/var/lib/annex/config.yaml'`);
    expect(text).toContain("chflags -h uchg '/var/lib/annex/config.yaml'");
    expect(text.indexOf("chflags -h nouchg '/var/lib/annex/config.yaml'")).toBeLessThan(text.indexOf('mv -f "$CONFIG_COPY"'));
    expect(text).toContain(`  chflags -h uchg '/var/lib/annex/config.yaml'\n    LOCKED=$(stat -f %d:%i:%f '/var/lib/annex/config.yaml' 2>/dev/null)`);
  });

  it("stops every process left running as the account before it touches the config, so nothing can swap a file between a check and a lock", () => {
    const text = script();
    const stop = text.indexOf("pkill -KILL -U _annex");
    expect(stop).toBeGreaterThan(text.indexOf("launchctl bootout system/ai.annex.core"));
    expect(stop).toBeLessThan(text.indexOf("3/6 Config"));
    expect(text).toContain("pkill -KILL -u _annex || [ $? -eq 1 ]");
    const removeCrontab = text.indexOf("CRONTAB_ANSWER=$(crontab -u _annex -r 2>&1)");
    expect(removeCrontab).toBeGreaterThan(-1);
    expect(removeCrontab).toBeLessThan(stop);
    expect(stop).toBeLessThan(text.indexOf("chown -h root:wheel /var/log/annex"));
    expect(stop).toBeLessThan(text.indexOf("NEW_LOG=$(mktemp"));
    expect(text).toContain('if pgrep -U _annex >/dev/null || pgrep -u _annex >/dev/null; then echo "Some _annex processes are still running');
  });

  it("refuses an /opt that is not root's alone, and checks the account can run Node before it stops the old daemon", () => {
    const text = script();
    expect(text).toContain("is_real_dir_owned_by /opt 0 && is_shut_to_others /opt");
    const inHome = installScript(macHost({ nodePath: "/Users/alice/.nvm/versions/node/v22/bin/node" }));
    expect(inHome).toContain("sudo -u _annex test -x '/opt/annex.new/bin/node'");
    expect(inHome.indexOf("sudo -u _annex test -x")).toBeLessThan(inHome.indexOf("launchctl bootout"));
    expect(text).toContain("sudo -u _annex test -x '/usr/local/bin/node'");
  });

  it("enables the job before it loads it", () => {
    const text = script();
    expect(text.indexOf("launchctl enable system/ai.annex.core")).toBeLessThan(text.indexOf(`launchctl bootstrap system ${MAC_DAEMON_PATH}`));
  });

  it("treats a leftover group or log folder as part of an existing account", () => {
    const text = script();
    expect(text).toContain("dscl . -read /Groups/_annex >/dev/null 2>&1 ||");
    expect(text).toContain("[ -e /var/log/annex ] || [ -L /var/log/annex ]");
  });

  it("marks what it made and refuses foreign files unless forced", () => {
    const text = script();
    expect(text).toContain("/etc/annex/.annex-install");
    expect(text).toContain("was not made by annex install. Check it, then use --force");
    expect(text).toContain(`${MAC_DAEMON_PATH} exists and was not made by annex install`);
    const forced = installScript(macHost(), { force: true });
    expect(forced).not.toContain("Check it, then use --force");
    expect(forced).toContain("/opt/annex exists and was not made by annex install. Move it away first.");
  });

  it("refuses while the per-user LaunchAgent or the old script daemon is installed", () => {
    const text = script();
    expect(text).toContain('"$OWNER_HOME/Library/LaunchAgents/ai.annex.core.plist"');
    expect(text).toContain("Run annex uninstall as $OWNER first");
    expect(text).toContain("/Library/LaunchDaemons/com.annex.core.plist");
    expect(text).toContain("move-core-to-agent.sh --undo");
  });

  it("refuses a config that is a link, not a file, or inside the shared folder", () => {
    const text = script();
    expect(text).toContain('if [ -L "$CONFIG" ]');
    expect(text).toContain(`SHARED_ID=$(stat -L -f %d:%i '${MAC_SHARED_WORK_DIR}' 2>/dev/null)`);
    expect(text).toContain(`if [ "$(stat -f %d:%i "$config_dir" 2>/dev/null)" = "$SHARED_ID" ]; then`);
    expect(text).toContain('sudo -u "$OWNER" cat -- "$CONFIG_REAL"');
    expect(text).not.toContain("realpath -m");
    expect(text).not.toContain("/proc/");
  });

  it("copies the owner token and refuses a linked one", () => {
    const text = script();
    expect(text).toContain("/var/lib/annex/data/owner-token");
    expect(text).toContain('"$OWNER_HOME/.config/annex/owner-token"');
    expect(text).toContain("Refusing to copy /var/lib/annex/data/owner-token: it is a link or not a regular file.");
  });

  it("refuses control characters and bad owner names", async () => {
    expect((await run(["install", "--system", "--print"], macHost({ env: { USER: "a;b" } }))).code).toBe(2);
    expect((await run(["install", "--system", "--print"], macHost({ nodePath: "/usr/bin/no\nde" }))).code).toBe(2);
    expect((await run(["install", "--system", "--print"], macHost({ env: {} }))).code).toBe(2);
  });
});

describe.skipIf(onWindows)("the free id search", () => {
  const search = (taken: string) =>
    runShell(["set -e", `dscl() { [ "$1" = /Search ] || return 1; printf '%s\\n' ${taken}; }`, ...freeIdLines(), 'echo "$ANNEX_ID"'].join("\n"));

  it("counts down from 499 past every id any directory uses, so it never lands on the ids macOS 15 takes from 300", async () => {
    const result = await search("'_a 499' '_b 498' 'c 496' '_d 300' '_e 301' '_f 302' '_g 303' '_h 304'");
    expect(result.code).toBe(0);
    expect(result.out.trim()).toBe("497");
  });

  it("fails when the whole range is used", async () => {
    const used = Array.from({ length: 200 }, (_, index) => `'x ${300 + index}'`).join(" ");
    expect((await search(used)).code).toBe(1);
  });
});

describe("annex install --system on macOS", () => {
  it("prints the script and changes nothing", async () => {
    const host = macHost();
    const r = await run(["install", "--system", "--print"], host);
    expect(r.code).toBe(0);
    expect(r.out).toContain("dscl . -create /Users/_annex");
    expect(calls).toEqual([]);
  });

  it("asks for sudo instead of running anything as a normal user", async () => {
    const r = await run(["install", "--system"], macHost());
    expect(r.code).toBe(1);
    expect(r.err).toContain("sudo annex install --system");
    expect(calls).toEqual([]);
  });

  it("runs the printed script once under sudo, for the user who ran sudo", async () => {
    const host = asRoot();
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/bin/sh -c #!/bin/sh");
    expect(calls[0]).toContain("OWNER='alice'");
    expect(calls[0]).toContain("dscl . -create /Users/_annex");
  });

  it("reports a failing script with its output", async () => {
    const r = await run(["install", "--system"], asRoot({ run: async () => ({ status: 1, output: "dscl: eDSPermissionError" }) }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("dscl: eDSPermissionError");
  });

  it("refuses before running when the core is not built", async () => {
    const r = await run(["install", "--system"], asRoot({ corePath: join(root, "unbuilt", "packages", "core", "dist", "main.js") }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not built");
    expect(calls).toEqual([]);
  });
});

describe("annex uninstall --system on macOS", () => {
  it("stops the daemon and keeps the account and data by default", async () => {
    const r = await run(["uninstall", "--system", "--print"], macHost());
    expect(r.code).toBe(0);
    expect(r.out).toContain("launchctl bootout system/ai.annex.core");
    expect(r.out).toContain(`rm -f ${MAC_DAEMON_PATH}`);
    expect(r.out).toContain("if [ -f /opt/annex/.annex-install ]; then rm -rf /opt/annex; elif [ -e /opt/annex ]; then");
    expect(r.out).toContain('sudo -u "$OWNER" rm -f "$OWNER_HOME/.config/annex/owner-token"');
    expect(r.out).toMatch(/^launchctl bootout system\/ai\.annex\.core 2>\/dev\/null \|\| true$/m);
    expect(r.out).not.toContain("dscl . -delete");
    expect(r.out).not.toContain(`rm -rf ${MAC_HOME}`);
    expect(calls).toEqual([]);
  });

  it("removes the account, group and data with --purge only after checking the marker, never the shared folder", () => {
    const text = uninstallScript(true);
    expect(text).toContain("dscl . -delete /Users/_annex");
    expect(text).toContain("dscl . -delete /Groups/_annex");
    expect(text).toContain(`rm -rf ${MAC_HOME} /etc/annex /var/log/annex`);
    expect(text).toContain(`if [ -e ${MAC_HOME} ]; then chflags -R nouchg,nouappnd ${MAC_HOME}; fi`);
    expect(text).toContain("if [ -e /var/log/annex ]; then chflags -R nouchg,nouappnd /var/log/annex; fi");
    expect(text.indexOf("chflags -R nouchg,nouappnd")).toBeLessThan(text.indexOf(`rm -rf ${MAC_HOME}`));
    expect(text.indexOf("[ ! -f /etc/annex/.annex-install ]")).toBeLessThan(text.indexOf("launchctl bootout"));
    expect(text).toContain("so --purge leaves them. Nothing was changed.");
    expect(text).toContain(`Kept ${MAC_SHARED_WORK_DIR}: it holds your work. Its files keep access entries for the removed account; if you install again, give the new account access as shown under After --purge and a new install in docs/SERVICE.md.`);
    expect(text).not.toMatch(new RegExp(`rm -rf[^\\n]*${MAC_SHARED_WORK_DIR}`));
  });

  it("kills every process of the account and removes its crontab before it deletes the account", () => {
    const text = uninstallScript(true);
    const removeCrontab = text.indexOf("CRONTAB_ANSWER=$(crontab -u _annex -r 2>&1)");
    const kill = text.indexOf("pkill -KILL -U _annex");
    expect(removeCrontab).toBeGreaterThan(-1);
    expect(kill).toBeGreaterThan(removeCrontab);
    expect(kill).toBeLessThan(text.indexOf("dscl . -delete /Users/_annex"));
    expect(text.indexOf("Some _annex processes are still running")).toBeLessThan(text.indexOf("dscl . -delete /Users/_annex"));
  });

  it("also removes the crontab and kills every process of the account on a plain uninstall, after bootout and before the program goes", () => {
    const text = uninstallScript(false);
    const bootout = text.indexOf("launchctl bootout system/ai.annex.core");
    const removeCrontab = text.indexOf("crontab -u _annex -r");
    const kill = text.indexOf("pkill -KILL -U _annex");
    expect(bootout).toBeGreaterThan(-1);
    expect(removeCrontab).toBeGreaterThan(bootout);
    expect(kill).toBeGreaterThan(removeCrontab);
    expect(text).toContain("pkill -KILL -u _annex || [ $? -eq 1 ]");
    expect(text.indexOf("Some _annex processes are still running")).toBeLessThan(text.indexOf("rm -rf /opt/annex"));
    expect(uninstallScript(true).match(/pkill -KILL -U _annex/g)).toHaveLength(1);
  });

  it("deletes the account records before the data, so a refusal from macOS leaves the marker for another try", () => {
    const text = uninstallScript(true);
    expect(text.indexOf("dscl . -delete /Users/_annex")).toBeLessThan(text.indexOf("dscl . -delete /Groups/_annex"));
    expect(text.indexOf("dscl . -delete /Groups/_annex")).toBeLessThan(text.indexOf("rm -rf /var/lib/annex"));
    expect(text).toContain("macOS refused to delete /Users/_annex. The data folders were kept");
  });

  it("leaves a plist it did not make", () => {
    expect(uninstallScript(false)).toContain(`${MAC_DAEMON_PATH} was not made by annex install, so it was left alone.`);
  });

  it.skipIf(onWindows)("is valid shell, with and without --purge", async () => {
    expect(await checkSyntax(uninstallScript(false))).toBe(0);
    expect(await checkSyntax(uninstallScript(true))).toBe(0);
  });

  it("runs as root only", async () => {
    expect((await run(["uninstall", "--system"], macHost())).code).toBe(1);
    expect(calls).toEqual([]);
    expect((await run(["uninstall", "--system"], asRoot())).code).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe.skipIf(onWindows)("the folder checks, run for real", () => {
  const check = (call: string) => runShell([...folderCheckFunctions(), `${call} && echo safe`].join("\n"));
  const me = String(process.getuid?.() ?? "");

  it("accept a real folder with the right owner, closed to others", async () => {
    const dir = nativeJoin(realRoot, "plain");
    mkdirSync(dir, { mode: 0o755 });
    expect((await check(`is_real_dir_owned_by '${dir}' ${me} && is_shut_to_others '${dir}'`)).out.trim()).toBe("safe");
  });

  it("refuse a link to a folder, a file, and a folder others can write", async () => {
    const target = nativeJoin(realRoot, "target");
    mkdirSync(target, { mode: 0o755 });
    const link = nativeJoin(realRoot, "link");
    symlinkSync(target, link);
    const file = nativeJoin(realRoot, "file");
    writeFileSync(file, "");
    const open = nativeJoin(realRoot, "open");
    mkdirSync(open);
    chmodSync(open, 0o775);
    expect((await check(`is_real_dir_owned_by '${link}' ${me}`)).out).toBe("");
    expect((await check(`is_real_dir_owned_by '${file}' ${me}`)).out).toBe("");
    expect((await check(`is_shut_to_others '${open}'`)).out).toBe("");
  });

  it.skipIf(runsAsRoot)("refuse a folder someone else owns", async () => {
    const dir = nativeJoin(realRoot, "mine");
    mkdirSync(dir, { mode: 0o755 });
    expect((await check(`is_real_dir_owned_by '${dir}' 0`)).out).toBe("");
  });
});

describe.skipIf(onWindows)("moving the config into the account's home, run for real", () => {
  const shims = [BSD_STAT_STAND_IN, SET_TEST_FLAGS, "chown() { :; }"];
  const publish = (dest: string, chflags: string) =>
    runShell([...shims, chflags, `CONFIG_COPY='${nativeJoin(realRoot, "staged")}'`, ...publishConfig(dest), "echo published"].join("\n"));

  it("moves the staged copy in and locks it", async () => {
    const dest = nativeJoin(realRoot, "config.yaml");
    writeFileSync(nativeJoin(realRoot, "staged"), "server: {}\n");
    writeFileSync(dest, "old\n");
    const result = await publish(dest, `chflags() { echo "chflags $*"; set_test_flags "$@"; }`);
    expect(result.code).toBe(0);
    expect(readFileSync(dest, "utf8")).toBe("server: {}\n");
    expect(result.out).toContain(`chflags -h nouchg ${dest}`);
    expect(result.out).toContain(`chflags -h uchg ${dest}`);
  });

  it("fails if the file is swapped between the move and the lock", async () => {
    const dest = nativeJoin(realRoot, "config.yaml");
    writeFileSync(nativeJoin(realRoot, "staged"), "server: {}\n");
    const swap = `chflags() { if [ "$2" = uchg ]; then mv "$3" "$3.moved"; echo planted > "$3"; fi; set_test_flags "$@"; }`;
    const result = await publish(dest, swap);
    expect(result.code).toBe(1);
    expect(result.err).toContain("changed while install moved the config in");
  });

  it("fails if the lock flag did not take", async () => {
    const dest = nativeJoin(realRoot, "config.yaml");
    writeFileSync(nativeJoin(realRoot, "staged"), "server: {}\n");
    const result = await publish(dest, "chflags() { :; }");
    expect(result.code).toBe(1);
    expect(result.err).toContain("did not take the uchg flag");
  });

  it("locks a kept root-owned config only when it is a plain file with one name", async () => {
    const dest = nativeJoin(realRoot, "kept.yaml");
    writeFileSync(dest, "server: {}\n");
    const me = process.getuid?.() ?? 0;
    const keep = (owner: number) => runShell([BSD_STAT_STAND_IN, SET_TEST_FLAGS, `chflags() { set_test_flags "$@"; }`, ...lockKeptConfig(dest, owner), "echo kept"].join("\n"));
    const twoNames = nativeJoin(realRoot, "two-names.yaml");
    writeFileSync(twoNames, "server: {}\n");
    linkLikeMacOS(twoNames, nativeJoin(realRoot, "second-name"));
    expect((await keep(me)).out).toContain("kept");
    const keepTwoNames = runShell([BSD_STAT_STAND_IN, SET_TEST_FLAGS, `chflags() { set_test_flags "$@"; }`, ...lockKeptConfig(twoNames, me), "echo kept"].join("\n"));
    const linked = await keepTwoNames;
    expect(linked.code).toBe(1);
    expect(linked.err).toContain("not a root-owned regular file with one name");
  });

  it("refuses a destination that is a link or a folder", async () => {
    writeFileSync(nativeJoin(realRoot, "staged"), "server: {}\n");
    const folder = nativeJoin(realRoot, "config-folder");
    mkdirSync(folder);
    const link = nativeJoin(realRoot, "config-link");
    symlinkSync(nativeJoin(realRoot, "elsewhere"), link);
    for (const dest of [folder, link]) {
      const result = await publish(dest, "chflags() { :; }");
      expect(result.code, dest).toBe(1);
      expect(result.err).toContain("is a link or not a regular file");
    }
    expect(readFileSync(nativeJoin(realRoot, "staged"), "utf8")).toBe("server: {}\n");
  });
});

describe.skipIf(onWindows)("the owner's home, run for real", () => {
  const home = (dsclOutput: string) =>
    runShell(["set -e", "OWNER=alice", `dscl() { [ "$1" = /Search ] || return 1; printf '%s\\n' ${dsclOutput}; }`, ...ownerHomeLines(), 'echo "home=$OWNER_HOME"'].join("\n"));

  it("reads it from every directory, on one line or the next", async () => {
    expect((await home(`'NFSHomeDirectory: ${root}'`)).out.trim()).toBe(`home=${root}`);
    const spaced = nativeJoin(realRoot, "a b");
    mkdirSync(spaced);
    expect((await home(`'NFSHomeDirectory:' ' ${posixPath(spaced)}'`)).out.trim()).toBe(`home=${posixPath(spaced)}`);
  });

  it("refuses a home that is missing or not absolute", async () => {
    expect((await home(`'NFSHomeDirectory: ${root}/missing'`)).code).toBe(1);
    expect((await home("'NFSHomeDirectory: relative'")).code).toBe(1);
  });
});

describe.skipIf(onWindows)("the config check, run for real", () => {
  const guard = (config: string, sharedDir: string) =>
    runShell([BSD_STAT_STAND_IN, `CONFIG='${config}'`, ...refuseUnsafeConfig(sharedDir), "echo passed"].join("\n"));

  it("refuses a config in the shared folder even when the folder is named through a link", async () => {
    const shared = nativeJoin(realRoot, "shared");
    mkdirSync(nativeJoin(shared, "repo"), { recursive: true });
    writeFileSync(nativeJoin(shared, "repo", "config.yaml"), "");
    const alias = nativeJoin(realRoot, "alias");
    symlinkSync(shared, alias);
    expect((await guard(nativeJoin(shared, "repo", "config.yaml"), alias)).code).toBe(1);
    expect((await guard(nativeJoin(shared, "repo", "config.yaml"), shared)).code).toBe(1);
    writeFileSync(nativeJoin(realRoot, "config.yaml"), "");
    expect((await guard(nativeJoin(realRoot, "config.yaml"), alias)).out).toContain("passed");
  });
});

describe.skipIf(onWindows)("removing the account's crontab, run for real", () => {
  const remove = (answer: string, status: number) =>
    runShell([`crontab() { echo "crontab $*" >> '${root}/calls'; printf '%s\\n' '${answer}' >&2; return ${status}; }`, ...removeServiceCrontab(), "echo removed"].join("\n"));

  it("removes it with crontab -r, and treats having none as fine", async () => {
    const none = await remove("crontab: no crontab for _annex", 1);
    expect(none.code).toBe(0);
    expect(none.out).toContain("removed");
    expect(readFileSync(nativeJoin(realRoot, "calls"), "utf8")).toBe("crontab -u _annex -r\n");
    expect((await remove("", 0)).out).toContain("removed");
  });

  it("fails loudly on any other crontab error", async () => {
    const refused = await remove("crontab: tmp/tmp.4242: Operation not permitted", 1);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Could not remove the crontab of _annex: crontab: tmp/tmp.4242: Operation not permitted");
  });
});
