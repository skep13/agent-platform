import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLaunchAgentPlist, buildSystemdUnit, escapeXml, type CommandRunner, type ServiceHost } from "../src/install.js";
import { cli } from "./harness.js";

let root: string;
let calls: string[];
let statuses: Record<string, number>;

const runner: CommandRunner = async (command, args) => {
  const line = [command, ...args].join(" ");
  calls.push(line);
  const status = Object.entries(statuses).find(([prefix]) => line.startsWith(prefix))?.[1] ?? 0;
  return { status, output: status === 0 ? "" : "boom" };
};

function hostFor(platform: NodeJS.Platform, overrides: Partial<ServiceHost> = {}): ServiceHost {
  const corePath = join(root, "repo", "packages", "core", "dist", "main.js");
  mkdirSync(join(root, "repo", "packages", "core", "dist"), { recursive: true });
  writeFileSync(corePath, "");
  return { platform, home: join(root, "home"), env: {}, nodePath: "/usr/bin/node", corePath, uid: 501, cwd: root, run: runner, ...overrides };
}

const install = (host: ServiceHost, args: string[] = []) => cli(["install", ...args], null, { serviceHost: host });
const uninstall = (host: ServiceHost) => cli(["uninstall"], null, { serviceHost: host });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "annex-install-"));
  calls = [];
  statuses = {};
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("generated files", () => {
  it("builds a systemd unit that runs the core from its package folder", () => {
    const unit = buildSystemdUnit(hostFor("linux"), undefined);
    expect(unit).toContain(`ExecStart="/usr/bin/node" "${join(root, "repo/packages/core/dist/main.js")}"`);
    expect(unit).toContain(`WorkingDirectory=${join(root, "repo/packages/core")}`);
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

  it("builds a LaunchAgent plist with the label, run at load and keep alive", () => {
    const plist = buildLaunchAgentPlist(hostFor("darwin"), undefined);
    expect(plist).toContain("<key>Label</key>\n  <string>ai.annex.core</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(plist).not.toContain("EnvironmentVariables");
    expect(plist).not.toMatch(/token/i);
  });

  it("escapes XML in the plist and keeps spaces in paths", () => {
    const host = hostFor("darwin", { nodePath: "/Users/A & B/node", corePath: "/Users/A & B/<core>/it's/dist/main.js" });
    const plist = buildLaunchAgentPlist(host, '/c/"x" & y.yaml');
    expect(plist).toContain("<string>/Users/A &amp; B/node</string>");
    expect(plist).toContain("<string>/Users/A &amp; B/&lt;core&gt;/it&apos;s/dist/main.js</string>");
    expect(plist).toContain("<string>/c/&quot;x&quot; &amp; y.yaml</string>");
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
    expect(calls).toEqual(["systemctl --user daemon-reload", "systemctl --user enable annex.service", "systemctl --user restart annex.service"]);
    expect(r.out).toContain("loginctl enable-linger");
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
  it("writes the plist, replaces any loaded copy and bootstraps it", async () => {
    const host = hostFor("darwin");
    const r = await install(host);
    expect(r.code).toBe(0);
    const plistPath = join(root, "home/Library/LaunchAgents/ai.annex.core.plist");
    expect(readFileSync(plistPath, "utf8")).toContain("ai.annex.core");
    expect(calls).toEqual(["launchctl bootout gui/501/ai.annex.core", `launchctl bootstrap gui/501 ${plistPath}`]);
    expect(existsSync(join(root, "home/Library/Logs/annex"))).toBe(true);
  });

  it("ignores a failing bootout on the first install but not a failing bootstrap", async () => {
    statuses = { "launchctl bootout": 113 };
    expect((await install(hostFor("darwin"))).code).toBe(0);
    statuses = { "launchctl bootstrap": 5 };
    expect((await install(hostFor("darwin"))).code).toBe(1);
  });
});

describe("annex install --print", () => {
  it("shows the path and content and writes and runs nothing", async () => {
    const host = hostFor("linux");
    const r = await install(host, ["--print"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(join(root, "home/.config/systemd/user/annex.service"));
    expect(r.out).toContain("[Service]");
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
        expect(r.err).toContain("not supported");
        expect(r.err).toContain("node dist/main.js");
      }
      expect(calls).toEqual([]);
    });
  }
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
    expect(calls).toEqual(["launchctl bootout gui/501/ai.annex.core"]);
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
  });
});
