import { existsSync, mkdirSync, realpathSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as nativeJoin, posix, sep } from "node:path";
import { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLaunchAgentPlist, buildSystemdUnit, escapeXml, type CommandRunner, type ServiceHost } from "../src/install.js";
import { cli } from "./harness.js";

const { join } = posix;
const onWindows = process.platform === "win32";
const posixPath = (path: string) => path.split(sep).join("/").replace(/^[A-Za-z]:/, "");

let root: string;
let realRoot: string;
let calls: string[];
let statuses: Record<string, number>;
let loadedPolls: number;
let sleeps: number[];

const runner: CommandRunner = async (command, args) => {
  const line = [command, ...args].join(" ");
  calls.push(line);
  if (line.startsWith("launchctl print")) return { status: loadedPolls-- > 0 ? 0 : 113, output: "" };
  const status = Object.entries(statuses).find(([prefix]) => line.startsWith(prefix))?.[1] ?? 0;
  return { status, output: status === 0 ? "" : "boom" };
};

function hostFor(platform: NodeJS.Platform, overrides: Partial<ServiceHost> = {}): ServiceHost {
  const corePath = join(root, "repo", "packages", "core", "dist", "main.js");
  mkdirSync(join(root, "repo", "packages", "core", "dist"), { recursive: true });
  writeFileSync(corePath, "");
  return { platform, home: join(root, "home"), env: {}, nodePath: "/usr/bin/node", corePath, uid: 501, cwd: root, run: runner, sleep: async (ms) => void sleeps.push(ms), ...overrides };
}

const install = (host: ServiceHost, args: string[] = []) => cli(["install", ...args], null, { serviceHost: host });
const coreDir = () => join(root, "repo", "packages", "core");
const envFile = () => join(root, "home", ".config", "annex", "env");
const uninstall = (host: ServiceHost) => cli(["uninstall"], null, { serviceHost: host });

beforeEach(() => {
  realRoot = mkdtempSync(nativeJoin(tmpdir(), "annex-install-"));
  root = posixPath(realRoot);
  mkdirSync(root, { recursive: true });
  calls = [];
  statuses = {};
  loadedPolls = 0;
  sleeps = [];
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(realRoot, { recursive: true, force: true });
});

describe("generated files", () => {
  it("builds a systemd unit that runs the core from its package folder", () => {
    const unit = buildSystemdUnit(hostFor("linux"), undefined);
    expect(unit).toContain(`ExecStart="/usr/bin/node" "${join(root, "repo/packages/core/dist/main.js")}"`);
    expect(unit.split("\n")).toContain(`WorkingDirectory=${coreDir()}`);
    expect(unit.split("\n")).toContain(`EnvironmentFile=-${envFile()}`);
    expect(unit).toContain("StartLimitBurst=5");
    expect(unit).toContain("StartLimitIntervalSec=60");
    expect(unit).not.toContain("network-online");
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).not.toMatch(/token/i);
  });

  it("quotes paths with spaces and systemd specifiers", () => {
    const host = hostFor("linux", { nodePath: "/opt/my node/bin/node", corePath: "/srv/50% off/$app/core/dist/main.js" });
    const unit = buildSystemdUnit(host, "/etc/my annex/config.yaml");
    expect(unit).toContain('ExecStart="/opt/my node/bin/node" "/srv/50%% off/$$app/core/dist/main.js"');
    expect(unit).toContain("WorkingDirectory=/srv/50%% off/$app/core");
    expect(unit).toContain('Environment="AGENT_PLATFORM_CONFIG=/etc/my annex/config.yaml"');
  });

  it("does not double a dollar sign inside Environment", () => {
    const unit = buildSystemdUnit(hostFor("linux"), "/etc/a$b/50%.yaml");
    expect(unit).toContain('Environment="AGENT_PLATFORM_CONFIG=/etc/a$b/50%%.yaml"');
  });

  it("builds a LaunchAgent plist with the label, run at load and keep alive", () => {
    const plist = buildLaunchAgentPlist(hostFor("darwin"), undefined);
    expect(plist).toContain("<key>Label</key>\n  <string>ai.annex.core</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain(`<key>WorkingDirectory</key>\n  <string>${coreDir()}</string>`);
    expect(plist).toContain(`<string>${envFile()}</string>`);
    expect(plist).toContain("<key>SuccessfulExit</key>\n    <false/>");
    expect(plist).toContain("<key>ThrottleInterval</key>");
    expect(plist).not.toContain("AGENT_PLATFORM_CONFIG");
    expect(plist).not.toMatch(/token/i);
  });

  it("escapes XML in the plist and keeps spaces in paths", () => {
    const host = hostFor("darwin", { nodePath: "/Users/A & B/node", corePath: "/Users/A & B/<core>/it's/dist/main.js" });
    const plist = buildLaunchAgentPlist(host, '/c/"x" & y.yaml');
    expect(plist).toContain("<string>/Users/A &amp; B/node</string>");
    expect(plist).toContain("<string>/Users/A &amp; B/&lt;core&gt;/it&apos;s/dist/main.js</string>");
    expect(plist).toContain("<string>/c/&quot;x&quot; &amp; y.yaml</string>");
    expect(buildLaunchAgentPlist(hostFor("darwin"), "/c.yaml")).toContain("<key>EnvironmentVariables</key>\n  <dict>\n    <key>ANNEX_SERVICE</key>\n    <string>1</string>\n    <key>AGENT_PLATFORM_CONFIG</key>\n    <string>/c.yaml</string>");
    expect(escapeXml("<&>\"'")).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});

describe("annex install on Linux", () => {
  it("writes the unit and reloads, enables and restarts it through the runner", async () => {
    const host = hostFor("linux");
    const r = await install(host);
    expect(r.code).toBe(0);
    const unitPath = join(root, "home/.config/systemd/user/annex.service");
    expect(readFileSync(unitPath, "utf8")).toContain("Description=Annex job runner");
    expect(calls).toEqual([
      "systemctl --user daemon-reload",
      "systemctl --user enable annex.service",
      "systemctl --user reset-failed annex.service",
      "systemctl --user restart annex.service",
    ]);
    expect(r.out).toContain("loginctl enable-linger");
    expect(r.out).toContain("Run annex install again after changing Node");
    expect(r.out).toContain(envFile());
  });

  it("makes the env file empty with mode 0600 and never overwrites it", async () => {
    const host = hostFor("linux");
    await install(host);
    expect(readFileSync(envFile(), "utf8")).toMatch(/^# One NAME='value' per line, in single quotes, with no export/);
    if (!onWindows) expect(statSync(envFile()).mode & 0o777).toBe(0o600);
    writeFileSync(envFile(), "LAB_API_KEY=keep\n");
    await install(host);
    expect(readFileSync(envFile(), "utf8")).toBe("LAB_API_KEY=keep\n");
  });

  it("resolves a relative AGENT_PLATFORM_CONFIG against packages/core, as npm start does", async () => {
    const host = hostFor("linux", { env: { AGENT_PLATFORM_CONFIG: "rel.yaml" } });
    writeFileSync(join(coreDir(), "rel.yaml"), "");
    expect((await install(host)).code).toBe(0);
    expect(readFileSync(join(root, "home/.config/systemd/user/annex.service"), "utf8")).toContain(`AGENT_PLATFORM_CONFIG=${join(coreDir(), "rel.yaml")}`);
  });

  it("uses AGENT_PLATFORM_CONFIG from the shell when --config is absent, and says so", async () => {
    writeFileSync(join(root, "shell.yaml"), "");
    const host = hostFor("linux", { env: { AGENT_PLATFORM_CONFIG: join(root, "shell.yaml") } });
    const r = await install(host);
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "home/.config/systemd/user/annex.service"), "utf8")).toContain(`AGENT_PLATFORM_CONFIG=${join(root, "shell.yaml")}`);
    expect(r.out).toContain("taken from AGENT_PLATFORM_CONFIG");
  });

  it("lets --config win over the shell variable", async () => {
    writeFileSync(join(root, "flag.yaml"), "");
    const host = hostFor("linux", { env: { AGENT_PLATFORM_CONFIG: join(root, "shell.yaml") } });
    await install(host, ["--config", "flag.yaml"]);
    const unit = readFileSync(join(root, "home/.config/systemd/user/annex.service"), "utf8");
    expect(unit).toContain(`AGENT_PLATFORM_CONFIG=${join(root, "flag.yaml")}`);
    expect(unit).not.toContain("shell.yaml");
  });

  it("refuses to replace a unit it did not make, unless --force", async () => {
    const host = hostFor("linux");
    const path = join(root, "home/.config/systemd/user/annex.service");
    mkdirSync(join(root, "home/.config/systemd/user"), { recursive: true });
    writeFileSync(path, "[Service]\nExecStart=/bin/true\n");
    const refused = await install(host);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("--force");
    expect(readFileSync(path, "utf8")).toBe("[Service]\nExecStart=/bin/true\n");
    expect(calls).toEqual([]);
    expect((await install(host, ["--force"])).code).toBe(0);
    expect(readFileSync(path, "utf8")).toContain("Description=Annex job runner");
  });

  it("warns about an env file that others can read and about lines the two systems read differently", async () => {
    const host = hostFor("linux");
    mkdirSync(join(root, "home/.config/annex"), { recursive: true });
    writeFileSync(envFile(), "export A='x'\nB=has space\nC='fine'\n# note\nD=ab$cd\n", { mode: 0o644 });
    const r = await install(host);
    expect(r.out).toContain("can be read by other users");
    expect(r.out).toContain("line 1 starts with export");
    expect(r.out).toContain("line 2 has an unquoted value");
    expect(r.out).toContain("line 5 has an unquoted value");
    expect(r.out).not.toContain("line 3");
    expect(r.out).not.toContain("has space");
  });

  it("does not warn about a private, well formed env file", async () => {
    const host = hostFor("linux");
    mkdirSync(join(root, "home/.config/annex"), { recursive: true });
    writeFileSync(envFile(), "LAB_API_KEY='sk-abc'\n", { mode: 0o600 });
    const { out } = await install(host);
    expect(out).not.toContain("env file line");
    if (!onWindows) expect(out).not.toContain("Warning");
  });

  it("refuses a config path that is a folder", async () => {
    mkdirSync(join(root, "folder"));
    const r = await install(hostFor("linux"), ["--config", "folder"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("not a file");
  });

  it("refuses a control character in the config path without writing", async () => {
    const r = await install(hostFor("linux"), ["--config", "a\nExecStart=/bin/evil"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("control character");
    expect(calls).toEqual([]);
  });

  it("honours XDG_CONFIG_HOME", async () => {
    const host = hostFor("linux", { env: { XDG_CONFIG_HOME: join(root, "xdg") } });
    await install(host);
    expect(existsSync(join(root, "xdg/systemd/user/annex.service"))).toBe(true);
  });

  it("is safe to run twice: one file, replaced, and reloaded each time", async () => {
    const host = hostFor("linux");
    writeFileSync(join(root, "other.yaml"), "");
    await install(host);
    await install(host, ["--config", "other.yaml"]);
    const unit = readFileSync(join(root, "home/.config/systemd/user/annex.service"), "utf8");
    expect(unit.match(/ExecStart=/g)).toHaveLength(1);
    expect(unit).toContain(`AGENT_PLATFORM_CONFIG=${join(root, "other.yaml")}`);
    expect(calls.filter((c) => c.endsWith("daemon-reload"))).toHaveLength(2);
  });

  it("fails with exit 1 and the command output when systemctl fails", async () => {
    statuses = { "systemctl --user enable": 1 };
    const r = await install(hostFor("linux"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("systemctl --user enable annex.service failed with exit status 1: boom");
  });

  it("refuses when the core is not built", async () => {
    const host = hostFor("linux", { corePath: join(root, "missing", "dist", "main.js") });
    const r = await install(host);
    expect(r.code).toBe(1);
    expect(r.err).toContain("npm run build");
    expect(calls).toEqual([]);
  });

  it("refuses a config file that does not exist", async () => {
    const r = await install(hostFor("linux"), ["--config", "nope.yaml"]);
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });

  it("works with a path that has spaces", async () => {
    const host = hostFor("linux", { home: join(root, "my home") });
    const r = await install(host);
    expect(r.code).toBe(0);
    expect(existsSync(join(root, "my home/.config/systemd/user/annex.service"))).toBe(true);
  });
});

describe("annex install on macOS", () => {
  const target = "gui/501/ai.annex.core";

  it("writes the plist, unloads any loaded copy, then bootstraps it", async () => {
    const host = hostFor("darwin");
    const r = await install(host);
    expect(r.code).toBe(0);
    const plistPath = join(root, "home/Library/LaunchAgents/ai.annex.core.plist");
    expect(readFileSync(plistPath, "utf8")).toContain("ai.annex.core");
    expect(calls).toEqual([`/bin/sh -n ${envFile()}`, `launchctl bootout ${target}`, `launchctl print ${target}`, `launchctl bootstrap gui/501 ${plistPath}`]);
    expect(existsSync(join(root, "home/Library/Logs/annex"))).toBe(true);
    expect(existsSync(envFile())).toBe(true);
  });

  it("waits until the old job is gone before bootstrapping", async () => {
    loadedPolls = 3;
    const r = await install(hostFor("darwin"));
    expect(r.code).toBe(0);
    expect(calls.filter((c) => c.startsWith("launchctl print"))).toHaveLength(4);
    expect(sleeps).toHaveLength(3);
    expect(calls.at(-1)).toContain("launchctl bootstrap");
  });

  it("fails with the bootout status when the job never goes away, and does not bootstrap", async () => {
    loadedPolls = 1000;
    statuses = { "launchctl bootout": 5 };
    const r = await install(hostFor("darwin"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("exited with status 5");
    expect(r.err).toContain("still loaded");
    expect(calls.some((c) => c.startsWith("launchctl bootstrap"))).toBe(false);
  });

  it("ignores a failing bootout when nothing is loaded, but not a failing bootstrap", async () => {
    statuses = { "launchctl bootout": 113 };
    expect((await install(hostFor("darwin"))).code).toBe(0);
    statuses = { "launchctl bootstrap": 5 };
    expect((await install(hostFor("darwin"))).code).toBe(1);
  });

  it("keeps the service for the next sign-in when nobody is signed in at the screen, and says so in plain words", async () => {
    statuses = { "launchctl bootout": 125, "launchctl bootstrap": 125 };
    const r = await install(hostFor("darwin"));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nobody is signed in at this Mac's screen as you");
    expect(r.out).toContain("sudo annex install --system");
    expect(r.out).not.toContain("and started it");
    expect(existsSync(join(root, "home", "Library", "LaunchAgents", "ai.annex.core.plist"))).toBe(true);
  });

  it("fails for root when there is no screen session, since root never signs in there", async () => {
    statuses = { "launchctl bootout": 125, "launchctl bootstrap": 125 };
    expect((await install({ ...hostFor("darwin"), uid: 0 })).code).toBe(1);
  });

  it("refuses to replace a plist it did not make, unless --force", async () => {
    const path = join(root, "home/Library/LaunchAgents/ai.annex.core.plist");
    mkdirSync(join(root, "home/Library/LaunchAgents"), { recursive: true });
    writeFileSync(path, "<plist>mine</plist>");
    expect((await install(hostFor("darwin"))).code).toBe(1);
    expect(readFileSync(path, "utf8")).toBe("<plist>mine</plist>");
    expect((await install(hostFor("darwin"), ["--force"])).code).toBe(0);
  });

  it("refuses a macOS env file with a syntax error before writing anything", async () => {
    statuses = { "/bin/sh -n": 2 };
    const r = await install(hostFor("darwin"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("shell syntax error");
    expect(existsSync(join(root, "home/Library/LaunchAgents/ai.annex.core.plist"))).toBe(false);
    expect(calls.some((c) => c.startsWith("launchctl"))).toBe(false);
  });

  it("never echoes the env file's contents when the syntax check fails", async () => {
    const leakingRunner: CommandRunner = async (command, args) => {
      const line = [command, ...args].join(" ");
      calls.push(line);
      if (line.startsWith("/bin/sh -n")) return { status: 2, output: "line 3: syntax error near unexpected token `)': `LAB_API_KEY=sk-SECRET123)'" };
      return runner(command, args);
    };
    const r = await install(hostFor("darwin", { run: leakingRunner }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("line 3");
    expect(r.err).not.toContain("sk-SECRET123");
  });

  it("quotes the chmod hint so it works for a home path with spaces", async () => {
    const host = hostFor("linux", { home: join(root, "my home") });
    mkdirSync(join(root, "my home/.config/annex"), { recursive: true });
    writeFileSync(join(root, "my home/.config/annex/env"), "C='fine'\n", { mode: 0o644 });
    const r = await install(host);
    expect(r.out).toContain(`chmod 600 '${join(root, "my home/.config/annex/env")}'`);
  });

  it("passes --config into the plist environment", async () => {
    writeFileSync(join(root, "c.yaml"), "");
    await install(hostFor("darwin"), ["--config", "c.yaml"]);
    const plist = readFileSync(join(root, "home/Library/LaunchAgents/ai.annex.core.plist"), "utf8");
    expect(plist).toContain(`<key>AGENT_PLATFORM_CONFIG</key>\n    <string>${join(root, "c.yaml")}</string>`);
  });
});

describe("beside the own-account service", () => {
  it("refuses a per-user install on Linux while the system unit exists, and runs nothing", async () => {
    const systemUnitPath = join(root, "etc", "annex.service");
    mkdirSync(join(root, "etc"), { recursive: true });
    writeFileSync(systemUnitPath, "[Unit]\n");
    const r = await install(hostFor("linux", { systemUnitPath }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("sudo annex uninstall --system");
    expect(calls).toEqual([]);
    expect(existsSync(join(root, "home/.config/systemd/user/annex.service"))).toBe(false);
  });

  it("refuses a per-user install on macOS while the system LaunchDaemon exists, and runs nothing", async () => {
    const systemUnitPath = join(root, "etc", "ai.annex.core.plist");
    mkdirSync(join(root, "etc"), { recursive: true });
    writeFileSync(systemUnitPath, "<plist/>\n");
    const r = await install(hostFor("darwin", { systemUnitPath }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("sudo annex uninstall --system");
    expect(calls).toEqual([]);
  });

  it("installs as before when there is no system unit", async () => {
    expect((await install(hostFor("linux", { systemUnitPath: join(root, "missing.service") }))).code).toBe(0);
  });
});

describe("annex install --print", () => {
  it("shows the path and content and writes and runs nothing", async () => {
    const host = hostFor("linux");
    const r = await install(host, ["--print"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(join(root, "home/.config/systemd/user/annex.service"));
    expect(r.out).toContain("[Service]");
    expect(r.out).toContain(`# ${envFile()}`);
    expect(r.out).toContain("# Config: none given");
    expect(existsSync(join(root, "home"))).toBe(false);
    expect(calls).toEqual([]);
  });

  it("works before the core is built", async () => {
    const host = hostFor("darwin", { corePath: join(root, "unbuilt", "packages", "core", "dist", "main.js") });
    const r = await install(host, ["--print"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("<plist");
  });

  it("is refused for other commands", async () => {
    expect((await cli(["list", "--print"], null)).code).toBe(2);
  });
});

describe("unsupported platforms", () => {
  for (const platform of ["win32", "freebsd"] as const) {
    it(`says so on ${platform}, with the manual command, and touches nothing`, async () => {
      for (const args of [["install"], ["install", "--print"], ["uninstall"]]) {
        const r = await cli(args, null, { serviceHost: hostFor(platform) });
        expect(r.code).toBe(1);
        expect(r.err).toContain(`annex ${args[0]} is not supported`);
        expect(r.err.includes("node dist/main.js")).toBe(args[0] === "install");
        expect(r.err.includes("nothing to remove")).toBe(args[0] === "uninstall");
      }
      expect(calls).toEqual([]);
    });
  }

  it("names the own-account service on Windows, in the form PowerShell runs by default", async () => {
    for (const command of ["install", "uninstall"]) {
      const r = await cli([command], null, { serviceHost: hostFor("win32") });
      expect(r.err).toContain(`annex.cmd ${command} --system`);
    }
  });
});

describe("annex uninstall", () => {
  it("stops, disables and removes the unit it made, then reloads", async () => {
    const host = hostFor("linux");
    await install(host);
    calls = [];
    const r = await uninstall(host);
    expect(r.code).toBe(0);
    expect(existsSync(join(root, "home/.config/systemd/user/annex.service"))).toBe(false);
    expect(calls).toEqual(["systemctl --user disable --now annex.service", "systemctl --user daemon-reload"]);
  });

  it("boots out and removes the plist on macOS", async () => {
    const host = hostFor("darwin");
    await install(host);
    calls = [];
    expect((await uninstall(host)).code).toBe(0);
    expect(existsSync(join(root, "home/Library/LaunchAgents/ai.annex.core.plist"))).toBe(false);
    expect(calls).toEqual(["launchctl bootout gui/501/ai.annex.core", "launchctl print gui/501/ai.annex.core"]);
  });

  it("fails and keeps the plist when the job is still loaded after bootout", async () => {
    const host = hostFor("darwin");
    await install(host);
    loadedPolls = 1000;
    const r = await uninstall(host);
    expect(r.code).toBe(1);
    expect(existsSync(join(root, "home/Library/LaunchAgents/ai.annex.core.plist"))).toBe(true);
  });

  it("succeeds and runs nothing when the service is missing", async () => {
    const r = await uninstall(hostFor("linux"));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing to remove");
    expect(calls).toEqual([]);
  });

  it("leaves a file of the same name that install did not make", async () => {
    const host = hostFor("linux");
    const path = join(root, "home/.config/systemd/user/annex.service");
    mkdirSync(join(root, "home/.config/systemd/user"), { recursive: true });
    writeFileSync(path, "[Service]\nExecStart=/bin/true\n");
    const r = await uninstall(host);
    expect(r.code).toBe(1);
    expect(existsSync(path)).toBe(true);
    expect(calls).toEqual([]);
  });

  it("keeps the file when disabling fails", async () => {
    const host = hostFor("linux");
    await install(host);
    statuses = { "systemctl --user disable": 1 };
    expect((await uninstall(host)).code).toBe(1);
    expect(existsSync(join(root, "home/.config/systemd/user/annex.service"))).toBe(true);
  });
});

describe("usage", () => {
  it("rejects arguments and install-only flags elsewhere", async () => {
    expect((await cli(["install", "extra"], null)).code).toBe(2);
    expect((await cli(["uninstall", "--config", "x"], null)).code).toBe(2);
    expect((await cli(["list", "--force"], null)).code).toBe(2);
  });

  it("rejects --server and --token for install and uninstall instead of ignoring them", async () => {
    for (const args of [["install", "--print", "--token", "abc"], ["uninstall", "--token", "abc"], ["install", "--print", "--server", "http://127.0.0.1:1"]]) {
      const r = await cli(args, null, { serviceHost: hostFor("linux") });
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/does not apply/);
    }
  });
});

describe.skipIf(onWindows)("the macOS wrapper command, run for real", () => {
  const runWrapper = (host: ServiceHost) => {
    const plist = buildLaunchAgentPlist(host, undefined);
    const array = plist.slice(plist.indexOf("<key>ProgramArguments</key>"), plist.indexOf("</array>"));
    const unescape = (text: string) => text.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const args = [...array.matchAll(/<string>(.*)<\/string>/g)].map((m) => unescape(m[1]!));
    const cwd = unescape(plist.match(/<key>WorkingDirectory<\/key>\s*<string>(.*)<\/string>/)![1]!);
    return new Promise<{ key: string; cwd: string }>((done, fail) => {
      execFile(args[0]!, args.slice(1), { cwd, env: { PATH: process.env.PATH } }, (error, stdout) => (error ? fail(error) : done(JSON.parse(stdout))));
    });
  };

  const hostWithFakeCore = (folder: string): ServiceHost => {
    const coreDirectory = join(root, folder, "packages", "core");
    mkdirSync(join(coreDirectory, "dist"), { recursive: true });
    const corePath = join(coreDirectory, "dist", "main.js");
    writeFileSync(corePath, "console.log(JSON.stringify({ key: process.env.LAB_API_KEY ?? '', cwd: process.cwd() }));");
    return hostFor("darwin", { corePath, nodePath: process.execPath, home: join(root, folder, "home") });
  };

  const withEnvFile = (host: ServiceHost, content: string) => {
    mkdirSync(join(host.home, ".config", "annex"), { recursive: true });
    writeFileSync(join(host.home, ".config", "annex", "env"), content);
  };

  it("starts the core in packages/core with no env file", async () => {
    const host = hostWithFakeCore("plain");
    expect(await runWrapper(host)).toEqual({ key: "", cwd: realpathSync(join(root, "plain", "packages", "core")) });
  });

  it("passes a quoted key from the env file to the core", async () => {
    const host = hostWithFakeCore("keyed");
    withEnvFile(host, "LAB_API_KEY='sk-abc$1 two'\n");
    expect(await runWrapper(host)).toEqual({ key: "sk-abc$1 two", cwd: realpathSync(join(root, "keyed", "packages", "core")) });
  });

  it("works when every path has spaces, a dollar sign and quotes", async () => {
    const host = hostWithFakeCore("we ird $HOME 'q' & <dir>");
    withEnvFile(host, "LAB_API_KEY='k'\n");
    expect((await runWrapper(host)).key).toBe("k");
  });
});
