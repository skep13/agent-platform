import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as nativeJoin, posix, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand, SYSTEM_UNIT_PATH, type CommandRunner, type ServiceHost } from "../src/install.js";
import { buildSystemInstallScript, buildSystemUnit, buildSystemUninstallScript, CONFIG_READER, refusePerUserServices, refuseLinkedToken, refuseUnsafeConfig, SHARED_WORK_DIR, SYSTEM_HOME } from "../src/system-service.js";
import { buildMacInstallScript } from "../src/system-service-macos.js";
import { cli } from "./harness.js";

const { join } = posix;
const onWindows = process.platform === "win32";
const onLinux = process.platform === "linux";
const posixPath = (path: string) => path.split(sep).join("/").replace(/^[A-Za-z]:/, "");

let root: string;
let realRoot: string;
let calls: string[];

const runner: CommandRunner = async (command, args) => {
  calls.push([command, ...args].join(" "));
  return { status: 0, output: "ran" };
};

function hostFor(platform: NodeJS.Platform, overrides: Partial<ServiceHost> = {}): ServiceHost {
  const corePath = join(root, "repo", "packages", "core", "dist", "main.js");
  mkdirSync(join(root, "repo", "packages", "core", "dist"), { recursive: true });
  writeFileSync(corePath, "");
  return { platform, home: "/home/alice", env: { USER: "alice" }, nodePath: "/usr/bin/node", corePath, uid: 1000, cwd: root, run: runner, sleep: async () => undefined, ...overrides };
}

const asRoot = (overrides: Partial<ServiceHost> = {}) => hostFor("linux", { uid: 0, home: "/root", env: { SUDO_USER: "alice", USER: "root" }, ...overrides });
const run = (args: string[], host: ServiceHost) => cli(args, null, { serviceHost: host });
const checkSyntax = (script: string) =>
  new Promise<number>((done) => execFile("/bin/sh", ["-n", "-c", script], (error) => done(error ? 1 : 0)));
const runShell = (script: string) =>
  new Promise<{ code: number; err: string }>((done) => execFile("/bin/sh", ["-c", script], (error, _out, err) => done({ code: error ? 1 : 0, err })));
const RUN_AS_SERVICE = "runuser -u annex -- env HOME=/var/lib/annex";

beforeEach(() => {
  realRoot = mkdtempSync(nativeJoin(tmpdir(), "annex-system-"));
  root = posixPath(realRoot);
  calls = [];
});
afterEach(() => rmSync(realRoot, { recursive: true, force: true }));

describe("the system unit", () => {
  const unit = buildSystemUnit("/usr/bin/node");
  const lines = unit.split("\n");

  it("runs the copied core as the annex account from its own home", () => {
    expect(lines).toContain("User=annex");
    expect(lines).toContain("Group=annex");
    expect(lines).toContain(`WorkingDirectory=${SYSTEM_HOME}`);
    expect(lines).toContain('ExecStart="/usr/bin/node" "/opt/annex/packages/core/dist/main.js"');
    expect(lines).toContain('Environment="AGENT_PLATFORM_CONFIG=/var/lib/annex/config.yaml"');
    expect(lines).toContain("EnvironmentFile=-/etc/annex/env");
    expect(lines).toContain("WantedBy=multi-user.target");
  });

  it("is locked down", () => {
    for (const line of ["NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes", "CapabilityBoundingSet=", "SystemCallFilter=@system-service @mount"]) {
      expect(lines).toContain(line);
    }
    expect(lines).toContain(`ReadWritePaths=${SYSTEM_HOME} -${SHARED_WORK_DIR}`);
    expect(lines).toContain("ReadOnlyPaths=-/var/lib/annex/config.yaml");
  });

  it("lets the bubblewrap jail make its namespaces and mounts", () => {
    expect(lines).toContain("RestrictNamespaces=user mnt pid net ipc uts cgroup");
    expect(lines).toContain("SystemCallFilter=@system-service @mount");
    expect(unit).not.toContain("RestrictNamespaces=yes");
    expect(unit).not.toContain("RestrictSUIDSGID");
  });

  it("leaves out MemoryDenyWriteExecute, which Node's JIT cannot run under", () => {
    expect(unit).not.toContain("MemoryDenyWriteExecute");
  });

  it("holds no token or key", () => {
    expect(unit).not.toMatch(/token|apiKey/i);
  });
});

describe("annex install --system --print", () => {
  it("prints a root script for the current user and changes nothing", async () => {
    const r = await run(["install", "--system", "--print"], hostFor("linux"));
    expect(r.code).toBe(0);
    expect(r.out.startsWith("#!/bin/sh\nset -eu\nOWNER='alice'\n")).toBe(true);
    expect(r.out).toContain("useradd --system --gid annex --home-dir /var/lib/annex --no-create-home --shell /usr/sbin/nologin");
    expect(r.out).toContain(`cat > ${SYSTEM_UNIT_PATH}.tmp <<'ANNEX_UNIT_END'\n[Unit]`);
    expect(r.out).toContain("systemctl enable annex.service");
    expect(r.out).toContain(`runuser -u annex -- cat /var/lib/annex/data/owner-token | runuser -u "$OWNER" -- sh -c`);
    expect(r.out).toContain(`SOURCE='${join(root, "repo")}'`);
    expect(r.out).toContain(`CONFIG='${join(root, "repo", "config.yaml")}'`);
    expect(calls).toEqual([]);
  });

  it.skipIf(onWindows)("prints a script that sh can parse", async () => {
    const script = buildSystemInstallScript(hostFor("linux", { corePath: "/srv/it's here/packages/core/dist/main.js" }), { print: true, force: false });
    expect(script).toContain(`SOURCE='/srv/it'\\''s here'`);
    expect(await checkSyntax(script)).toBe(0);
    expect(await checkSyntax(buildSystemUninstallScript(hostFor("linux"), { print: true, purge: true }))).toBe(0);
  });

  it("refuses a foreign unit or account unless --force, and a foreign /opt/annex always", () => {
    const guarded = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    const forced = buildSystemInstallScript(hostFor("linux"), { print: true, force: true });
    const foreignUnit = "Move it away, or use --force.";
    const foreignAccount = "Check it, then use --force to take it over.";
    expect(guarded).toContain(foreignUnit);
    expect(guarded).toContain(foreignAccount);
    expect(guarded).toContain("if { id -u annex >/dev/null 2>&1 || [ -e /var/lib/annex ] || [ -e /etc/annex ]; } && [ ! -f /etc/annex/.annex-install ]; then");
    expect(forced).not.toContain(foreignUnit);
    expect(forced).not.toContain(foreignAccount);
    for (const script of [guarded, forced]) {
      expect(script).toContain("if [ -e /opt/annex ] && [ ! -f /opt/annex/.annex-install ]; then");
      expect(script).toContain("if [ -e /opt/annex.new ] && [ ! -f /opt/annex.new/.annex-install ]; then");
    }
  });

  it("checks the config before making anything, and reads it as the owner", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script.indexOf('if [ -L "$CONFIG" ]')).toBeGreaterThan(-1);
    expect(script.indexOf('if [ -L "$CONFIG" ]')).toBeLessThan(script.indexOf("useradd"));
    expect(script).toContain("CONFIG_COPY=$(mktemp /etc/annex/config.XXXXXX)");
    expect(script).toContain(`runuser -u "$OWNER" -- sh -c '`);
    expect(script).toContain(`annex-config "$CONFIG" '/srv/annex-work' > "$CONFIG_COPY"`);
    expect(script).not.toContain('cat "$CONFIG"');
    const trapAt = script.indexOf(`trap 'rm -f "$CONFIG_COPY"' EXIT`);
    expect(trapAt).toBeGreaterThan(script.indexOf("CONFIG_COPY=$(mktemp"));
    expect(trapAt).toBeLessThan(script.indexOf("annex-config"));
    expect(script).toContain("trap 'exit 1' INT TERM HUP");
    expect(script.indexOf("trap - EXIT INT TERM HUP")).toBeGreaterThan(script.indexOf('rm -f "$CONFIG_COPY"'));
    expect(script).toContain('install -o root -g annex -m 0640 "$CONFIG_COPY" /var/lib/annex/config.yaml');
    expect(script).not.toContain('"$CONFIG" /var/lib/annex/config.yaml');
  });

  it("marks what it made, and the staging folder before anything goes in it", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).toMatch(/\[ -f \/etc\/annex\/\.annex-install \] \|\| printf '%s\\n' '[^']+' > \/etc\/annex\/\.annex-install/);
    expect(script.indexOf("touch /opt/annex.new/.annex-install")).toBeLessThan(script.indexOf('cp -a "$SOURCE/package.json"'));
  });

  it.skipIf(onWindows)("copies the built provider adapters to where the links in node_modules point, and skips one that is not built", async () => {
    const source = nativeJoin(realRoot, "adapter source");
    const staging = nativeJoin(realRoot, "staging");
    mkdirSync(nativeJoin(source, "packages", "provider-google", "dist"), { recursive: true });
    mkdirSync(nativeJoin(source, "packages", "provider-anthropic"), { recursive: true });
    mkdirSync(staging);
    for (const file of ["package.json", "dist/index.js"]) writeFileSync(nativeJoin(source, "packages", "provider-google", file), file);
    for (const script of [buildSystemInstallScript(hostFor("linux"), { print: true, force: false }), buildMacInstallScript(hostFor("darwin"), "alice", "/srv/repo", "/srv/repo/config.yaml", { print: true, force: false })]) {
      const copy = script.split("\n").filter((line) => line.includes("provider-"));
      expect(copy).toHaveLength(4);
      expect(script.indexOf(copy[0]!)).toBeLessThan(script.indexOf("chown -R root:"));
      rmSync(nativeJoin(staging, "packages"), { recursive: true, force: true });
      expect((await runShell([`SOURCE='${source}'`, "set -eu", ...copy].join("\n").replaceAll("/opt/annex.new", staging))).code).toBe(0);
      expect(readFileSync(nativeJoin(staging, "packages", "provider-google", "dist", "index.js"), "utf8")).toBe("dist/index.js");
      expect(existsSync(nativeJoin(staging, "packages", "provider-google", "package.json"))).toBe(true);
      expect(existsSync(nativeJoin(staging, "packages", "provider-anthropic"))).toBe(false);
    }
  });

  it("uses Node in place when the service can see it", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).toContain('ExecStart="/usr/bin/node"');
    expect(script).not.toContain('cp "$NODE"');
  });

  it("copies Node when it lives in a home folder the service cannot see", () => {
    for (const nodePath of ["/home/alice/.nvm/versions/node/v22.0.0/bin/node", "/root/.local/bin/node"]) {
      const script = buildSystemInstallScript(hostFor("linux", { nodePath }), { print: true, force: false });
      expect(script, nodePath).toContain('ExecStart="/opt/annex/bin/node"');
      expect(script, nodePath).toContain('cp "$NODE" /opt/annex.new/bin/node');
    }
  });

  it("copies the config given with --config", async () => {
    const r = await run(["install", "--system", "--print", "--config", "my.yaml"], hostFor("linux"));
    expect(r.out).toContain(`CONFIG='${join(root, "my.yaml")}'`);
  });

  it("keeps the shared folder group-writable and trusted by git", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).toContain(`install -d -o "$OWNER" -g annex -m 2770 ${SHARED_WORK_DIR}`);
    expect(script).toContain(`safe.directory '${SHARED_WORK_DIR}/*'`);
  });

  it("runs git as the annex account, never as root on a file in its home", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).toContain(`${RUN_AS_SERVICE} git config --global --add safe.directory '${SHARED_WORK_DIR}/*'`);
    expect(script).not.toContain("git config --file");
    expect(script).not.toMatch(/^\s*(chown|chmod)\b.*\.gitconfig/m);
    for (const line of script.split("\n").filter((l) => /\bgit config\b/.test(l) && !l.includes("echo"))) expect(line, line).toContain(RUN_AS_SERVICE);
  });

  it("trusts the whole shared folder only on git 2.46 or later, and says what to do on older git", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).toContain(`if [ "\${GIT_MAJOR:-0}" -gt 2 ] || { [ "\${GIT_MAJOR:-0}" -eq 2 ] && [ "\${GIT_MINOR:-0}" -ge 46 ]; }; then`);
    expect(script).toContain(`sudo ${RUN_AS_SERVICE} git config --global --add safe.directory ${SHARED_WORK_DIR}/<repo>`);
  });

  it("reads the token as annex and writes the copy as the owner", () => {
    const script = buildSystemInstallScript(hostFor("linux"), { print: true, force: false });
    expect(script).not.toMatch(/install -o "\$OWNER"[^\n]*owner-token/);
    expect(script).toContain("Refusing to copy /var/lib/annex/data/owner-token: it is a link or not a regular file.");
  });

  it("refuses an owner name the script cannot hold safely", async () => {
    for (const USER of ["a b", "x'y", "root", ""]) {
      const r = await run(["install", "--system", "--print"], hostFor("linux", { env: { USER } }));
      expect(r.code, USER).toBe(2);
    }
  });
});

describe.skipIf(onWindows)("the token guard, run for real", () => {
  it("refuses a token that is a symlink, and passes a regular file", async () => {
    const victim = nativeJoin(realRoot, "victim");
    const link = nativeJoin(realRoot, "owner-token");
    const regular = nativeJoin(realRoot, "regular-token");
    writeFileSync(victim, "secret");
    writeFileSync(regular, "token");
    symlinkSync(victim, link);
    const refused = await runShell([...refuseLinkedToken(link), "echo copied"].join("\n"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("it is a link or not a regular file");
    expect((await runShell([...refuseLinkedToken(regular), "true"].join("\n"))).code).toBe(0);
    expect((await runShell([...refuseLinkedToken(realRoot), "true"].join("\n"))).code).toBe(1);
  });
});

describe.skipIf(!onLinux)("the config guard, run for real", () => {
  const guard = (config: string, sharedDir: string) => runShell([`CONFIG='${config}'`, ...refuseUnsafeConfig(sharedDir), "echo passed"].join("\n"));

  it("refuses a linked config and leaves the file it points to alone", async () => {
    const victim = nativeJoin(realRoot, "victim");
    const link = nativeJoin(realRoot, "config.yaml");
    writeFileSync(victim, "secret");
    symlinkSync(victim, link);
    const refused = await guard(link, nativeJoin(realRoot, "srv"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("it is a link or not a regular file");
    expect(readFileSync(victim, "utf8")).toBe("secret");
  });

  it("refuses a folder in place of the config", async () => {
    expect((await guard(realRoot, nativeJoin(realRoot, "srv"))).code).toBe(1);
  });

  it("refuses a config in the shared folder, also through a linked parent", async () => {
    const shared = nativeJoin(realRoot, "srv");
    mkdirSync(shared);
    writeFileSync(nativeJoin(shared, "config.yaml"), "x");
    symlinkSync(shared, nativeJoin(realRoot, "elsewhere"));
    const direct = await guard(nativeJoin(shared, "config.yaml"), shared);
    expect(direct.code).toBe(1);
    expect(direct.err).toContain("where the service can change it");
    expect((await guard(nativeJoin(realRoot, "elsewhere", "config.yaml"), shared)).code).toBe(1);
  });

  it("refuses when realpath cannot resolve the path, instead of passing it", async () => {
    const config = nativeJoin(realRoot, "config.yaml");
    writeFileSync(config, "x");
    const refused = await runShell([`PATH=${nativeJoin(realRoot, "no-tools")}`, `CONFIG='${config}'`, ...refuseUnsafeConfig(nativeJoin(realRoot, "srv")), "echo passed"].join("\n"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("could not resolve");
  });

  it("passes a regular config outside the shared folder, and a missing one", async () => {
    const config = nativeJoin(realRoot, "config.yaml");
    writeFileSync(config, "x");
    expect((await guard(config, nativeJoin(realRoot, "srv"))).code).toBe(0);
    expect((await guard(nativeJoin(realRoot, "missing.yaml"), nativeJoin(realRoot, "srv"))).code).toBe(0);
  });
});

describe.skipIf(!onLinux)("the config reader, run for real as it runs for the owner", () => {
  const read = (config: string, sharedDir: string) =>
    new Promise<{ code: number; out: string; err: string }>((done) =>
      execFile("/bin/sh", ["-c", CONFIG_READER, "annex-config", config, sharedDir], (error, out, err) => done({ code: error ? 1 : 0, out, err })),
    );

  it("reads a regular file through the descriptor it checked", async () => {
    const config = nativeJoin(realRoot, "config.yaml");
    writeFileSync(config, "server: {}\n");
    expect(await read(config, nativeJoin(realRoot, "srv"))).toMatchObject({ code: 0, out: "server: {}\n" });
  });

  it("refuses a path that leads through the shared folder to a file left inside it", async () => {
    const shared = nativeJoin(realRoot, "srv");
    mkdirSync(nativeJoin(shared, "inner"), { recursive: true });
    writeFileSync(nativeJoin(shared, "inner", "config.yaml"), "planted\n");
    symlinkSync(nativeJoin(shared, "inner"), nativeJoin(shared, "hop"));
    symlinkSync(nativeJoin(shared, "hop"), nativeJoin(realRoot, "configs"));
    const refused = await read(nativeJoin(realRoot, "configs", "config.yaml"), shared);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err).toContain("where the service can change");
  });

  const throughSharedAndBack = () => {
    const shared = nativeJoin(realRoot, "srv");
    const real = nativeJoin(realRoot, "real");
    mkdirSync(shared);
    mkdirSync(real);
    writeFileSync(nativeJoin(real, "config.yaml"), "mine\n");
    return { shared, real };
  };

  it("refuses a path through a link in the shared folder, even when it leads back out", async () => {
    const { shared, real } = throughSharedAndBack();
    symlinkSync(real, nativeJoin(shared, "hop"));
    symlinkSync(nativeJoin(shared, "hop"), nativeJoin(realRoot, "configs"));
    const refused = await read(nativeJoin(realRoot, "configs", "config.yaml"), shared);
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("its path passes through");
  });

  it("refuses a relative link into the shared folder further down the path", async () => {
    const { shared, real } = throughSharedAndBack();
    symlinkSync(real, nativeJoin(shared, "hop"));
    mkdirSync(nativeJoin(realRoot, "a"));
    symlinkSync(nativeJoin("..", "srv", "hop"), nativeJoin(realRoot, "a", "b"));
    symlinkSync(nativeJoin("a", "b"), nativeJoin(realRoot, "configs"));
    expect((await read(nativeJoin(realRoot, "configs", "config.yaml"), shared)).code).toBe(1);
  });

  it("refuses the shared folder reached by its real path when its given name is a link", async () => {
    const { shared, real } = throughSharedAndBack();
    const sharedLink = nativeJoin(realRoot, "srv-link");
    symlinkSync(shared, sharedLink);
    symlinkSync(real, nativeJoin(shared, "hop"));
    symlinkSync(nativeJoin(shared, "hop"), nativeJoin(realRoot, "configs"));
    expect((await read(nativeJoin(realRoot, "configs", "config.yaml"), sharedLink)).code).toBe(1);
  });

  it("refuses a link loop and a relative path", async () => {
    symlinkSync(nativeJoin(realRoot, "loop-b"), nativeJoin(realRoot, "loop-a"));
    symlinkSync(nativeJoin(realRoot, "loop-a"), nativeJoin(realRoot, "loop-b"));
    const loop = await read(nativeJoin(realRoot, "loop-a"), nativeJoin(realRoot, "srv"));
    expect(loop.code).toBe(1);
    expect(loop.err).toContain("more than 40 links");
    expect((await read("config.yaml", nativeJoin(realRoot, "srv"))).err).toContain("not absolute");
  });

  it("refuses a /proc/self/root path into the shared folder, whose walk resolves a different process", async () => {
    const { shared, real } = throughSharedAndBack();
    symlinkSync(real, nativeJoin(shared, "hop"));
    const refused = await read(`/proc/self/root${nativeJoin(shared, "hop", "config.yaml")}`, shared);
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("which the walk checked");
  });

  it("refuses a link whose target ends in a newline, which the walk cannot read exactly", async () => {
    const { shared, real } = throughSharedAndBack();
    symlinkSync(real, nativeJoin(shared, "hop"));
    mkdirSync(nativeJoin(realRoot, "t"));
    symlinkSync(nativeJoin(shared, "hop"), nativeJoin(realRoot, "t", "x\n"));
    symlinkSync("x\n", nativeJoin(realRoot, "t", "cfg"));
    const refused = await read(nativeJoin(realRoot, "t", "cfg", "config.yaml"), shared);
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("which the walk checked");
  });

  it("follows links that stay outside the shared folder", async () => {
    const { shared, real } = throughSharedAndBack();
    symlinkSync(real, nativeJoin(realRoot, "configs"));
    expect(await read(nativeJoin(realRoot, "configs", "..", "real", "config.yaml"), shared)).toMatchObject({ code: 0, out: "mine\n" });
    expect(await read(nativeJoin(realRoot, "configs", "config.yaml"), shared)).toMatchObject({ code: 0, out: "mine\n" });
  });

  it("refuses a folder", async () => {
    expect((await read(realRoot, nativeJoin(realRoot, "srv"))).code).toBe(1);
  });
});

describe.skipIf(onWindows)("the per-user port clash guard, run for real", () => {
  const guard = (ownerHome: string, configHomes?: string[]) =>
    runShell([`OWNER=alice`, `OWNER_HOME='${ownerHome}'`, ...refusePerUserServices(configHomes), "echo passed"].join("\n"));
  const withUserUnit = (name: string) => {
    const home = nativeJoin(realRoot, "home");
    mkdirSync(nativeJoin(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(nativeJoin(home, ".config", "systemd", "user", name), "[Unit]\n");
    return home;
  };

  it("stops while the owner has the per-user annex.service", async () => {
    const refused = await guard(withUserUnit("annex.service"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Run annex uninstall as alice first");
  });

  it("stops while the owner has the per-user cteno.service from the Cteno day", async () => {
    const refused = await guard(withUserUnit("cteno.service"));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("systemctl --user disable --now cteno.service");
  });

  it("also looks in the owner's XDG_CONFIG_HOME when the install was started with one", async () => {
    const xdg = nativeJoin(realRoot, "xdg");
    mkdirSync(nativeJoin(xdg, "systemd", "user"), { recursive: true });
    writeFileSync(nativeJoin(xdg, "systemd", "user", "annex.service"), "[Unit]\n");
    const refused = await guard(nativeJoin(realRoot, "home"), ['"$OWNER_HOME/.config"', `'${xdg}'`]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(nativeJoin(xdg, "systemd", "user", "annex.service"));
  });

  it("puts the XDG_CONFIG_HOME check in the install script, quoted", () => {
    const script = buildSystemInstallScript(hostFor("linux", { env: { USER: "alice", XDG_CONFIG_HOME: "/cfg dir" } }), { print: true, force: false });
    expect(script).toContain("unit_dir='/cfg dir'/systemd/user");
    expect(script).toContain('unit_dir="$OWNER_HOME/.config"/systemd/user');
  });

  it("goes on when the owner has neither", async () => {
    expect((await guard(nativeJoin(realRoot, "home"))).code).toBe(0);
  });
});

describe("annex install --system", () => {
  it("asks for sudo instead of running anything as a normal user", async () => {
    const r = await run(["install", "--system"], hostFor("linux"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("sudo annex install --system");
    expect(r.err).toContain("annex install --system --print | sudo sh");
    expect(calls).toEqual([]);
  });

  it("runs the printed script once under sudo, for the user who ran sudo", async () => {
    const host = asRoot();
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(`/bin/sh -c ${buildSystemInstallScript(host, { print: false, force: false })}`);
    expect(calls[0]).toContain("OWNER='alice'");
  });

  it("refuses to guess the owner when run as root without sudo", async () => {
    const r = await run(["install", "--system"], asRoot({ env: {} }));
    expect(r.code).toBe(2);
    expect(calls).toEqual([]);
  });

  it("reports a failing script with its output", async () => {
    const host = asRoot({ run: async () => ({ status: 1, output: "useradd: permission denied" }) });
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(1);
    expect(r.err).toContain("useradd: permission denied");
  });

  it("shows each step while the script still runs, and shows it once", async () => {
    const out: string[] = [];
    let endScript = () => {};
    const untilEnd = new Promise<void>((done) => (endScript = done));
    const runSteps: CommandRunner = async (_command, _args, show) => {
      show?.("1/6 Making the account");
      await untilEnd;
      return { status: 0, output: show ? "" : "1/6 Making the account" };
    };
    const running = cli(["install", "--system"], null, { serviceHost: asRoot({ run: runSteps }), out: (text) => out.push(text) });
    await new Promise((done) => setTimeout(done, 20));
    const shownWhileRunning = [...out];
    endScript();
    expect((await running).code).toBe(0);
    expect(shownWhileRunning).toEqual(["1/6 Making the account"]);
    expect(out).toEqual(["1/6 Making the account"]);
  });

  it("keeps the steps out of --json's own lines", async () => {
    const runSteps: CommandRunner = async (_command, _args, show) => ({ status: 0, output: show ? "" : "1/6 Making the account" });
    const r = await run(["install", "--system", "--json"], asRoot({ run: runSteps }));
    expect(JSON.parse(r.out)).toEqual({ install: ["1/6 Making the account"] });
  });

  it.skipIf(onWindows)("hands over a program's lines as they come and keeps only its errors for the end", async () => {
    const shown: string[] = [];
    const result = await runCommand("/bin/sh", ["-c", "echo one; printf 'tw'; sleep 0.1; echo o; printf three; echo wrong >&2; exit 3"], (line) => shown.push(line));
    expect(shown).toEqual(["one", "two", "three"]);
    expect(result).toEqual({ status: 3, output: "wrong" });
  });

  it.skipIf(onWindows)("ends after a script that says more than a megabyte", async () => {
    let shown = 0;
    const result = await runCommand("/bin/sh", ["-c", "yes 0123456789012345678901234567890 | head -n 60000"], () => { shown += 1; });
    expect(result.status).toBe(0);
    expect(shown).toBe(60000);
  });

  it("answers when the program cannot start at all", async () => {
    const result = await runCommand(nativeJoin(root, "no-such-program"), [], () => undefined);
    expect(result.status).toBe(127);
    expect(result.output).toContain("ENOENT");
  });

  it("refuses before running when the core is not built", async () => {
    const r = await run(["install", "--system"], asRoot({ corePath: join(root, "unbuilt", "packages", "core", "dist", "main.js") }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not built");
    expect(calls).toEqual([]);
  });
});

describe("annex uninstall --system", () => {
  it("keeps the account and data by default, and removes only program folders install made", async () => {
    const r = await run(["uninstall", "--system", "--print"], hostFor("linux"));
    expect(r.out).toContain("if [ -f /opt/annex/.annex-install ]; then rm -rf /opt/annex; elif [ -e /opt/annex ]; then");
    expect(r.out).toContain("if [ -f /opt/annex.new/.annex-install ]; then rm -rf /opt/annex.new;");
    expect(r.out).not.toMatch(/^rm -rf \/opt\/annex/m);
    expect(r.code).toBe(0);
    expect(r.out).toContain("systemctl disable --now annex.service");
    expect(r.out).toContain('rm -f "$OWNER_HOME/.config/annex/owner-token"');
    expect(r.out).not.toContain("userdel");
    expect(r.out).not.toContain(`rm -rf ${SYSTEM_HOME}`);
  });

  it("removes the account and its data with --purge, never the shared folder", async () => {
    const r = await run(["uninstall", "--system", "--purge", "--print"], hostFor("linux"));
    expect(r.out).toContain("userdel annex");
    expect(r.out.indexOf("[ ! -f /etc/annex/.annex-install ]")).toBeLessThan(r.out.indexOf("systemctl disable"));
    expect(r.out).toContain("so --purge leaves them. Nothing was changed.");
    expect(r.out).toContain(`rm -rf ${SYSTEM_HOME} /etc/annex`);
    expect(r.out).not.toMatch(new RegExp(`rm -rf[^\\n]*${SHARED_WORK_DIR}`));
  });

  it("runs as root only", async () => {
    expect((await run(["uninstall", "--system"], hostFor("linux"))).code).toBe(1);
    expect(calls).toEqual([]);
    expect((await run(["uninstall", "--system"], asRoot())).code).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe("other systems", () => {
  it("says other systems are not supported yet", async () => {
    const r = await run(["install", "--system", "--print"], hostFor("freebsd"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not supported");
  });
});

describe("usage", () => {
  it("keeps --system, --purge and uninstall --print where they apply", async () => {
    for (const args of [["list", "--system"], ["uninstall", "--purge"], ["install", "--system", "--purge"], ["uninstall", "--print"], ["uninstall", "--system", "--force"]]) {
      expect((await run(args, hostFor("linux"))).code, args.join(" ")).toBe(2);
    }
  });
});
