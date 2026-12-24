import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const onWindows = process.platform === "win32";
const gitCore = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim();
const gitTop = join(gitCore, "..", "..", "..");
const SHELL = onWindows ? join(gitTop, "bin", "sh.exe") : "/bin/sh";
const SCRIPT = fileURLToPath(new URL("../../../scripts/install.sh", import.meta.url));
const source = readFileSync(SCRIPT, "utf8").replace(/\r\n/g, "\n");
/** The path as the script's own shell writes it: Git's sh has /c/x for C:\x. */
const posix = (path: string) => path.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replace(/\\/g, "/");

const YAML = dirname(createRequire(new URL("../../core/package.json", import.meta.url)).resolve("yaml/package.json"));

const FAKES: Record<string, string> = {
  uname: "echo Linux",
  id: "echo 1000",
  node: `case "$1" in -p) echo 22 ;; --input-type=*) exec '${posix(process.execPath)}' "$@" ;; */main.js) echo "annex $2, config $AGENT_PLATFORM_CONFIG" >> "$FAKE_LOG" ;; *) echo v22.0.0 ;; esac`,
  npm: `echo "npm $*" >> "$FAKE_LOG"
[ "$1" != ci ] || { rm -rf node_modules && mkdir -p packages/core node_modules && ln -s '${posix(YAML)}' node_modules/yaml; }`,
  git: `echo "git $*" >> "$FAKE_LOG"
case "$*" in
  *"clone "*) for last; do :; done; mkdir -p "$last/.git/info" "$last/packages/cli/dist" ;;
  *" fetch "*) [ ! -e "$FAKE_LOG.offline" ] || exit 1 ;;
  *" init "*) mkdir -p "$2/.git" ;;
  *" rev-parse "*) [ -e "$2/.git/started" ] ;;
  *" commit "*) [ ! -e "$FAKE_LOG.nocommit" ] || exit 1; : > "$2/.git/started" ;;
esac`,
};

const REAL_GIT_NPM = `[ ! -e "$FAKE_LOG.$1-fails" ] || { rm -rf node_modules packages/cli/dist; exit 1; }
case "$1" in
  ci) rm -rf node_modules; mkdir node_modules; ln -s '${posix(YAML)}' node_modules/yaml; cp version.txt node_modules/version.txt ;;
  run) mkdir -p packages/cli/dist; cp version.txt packages/cli/dist/main.js; [ ! -d built-core ] || cp -R built-core packages/core/dist ;;
esac`;

function machine(changed: Record<string, string | null> = {}) {
  const top = mkdtempSync(join(tmpdir(), "annex-install-sh-"));
  const bin = join(top, "fakes");
  const home = join(top, "home");
  const log = join(top, "log");
  mkdirSync(bin);
  mkdirSync(home);
  for (const [name, body] of Object.entries({ ...FAKES, ...changed })) {
    if (body === null) continue;
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const run = (args: string[] = [], env: Record<string, string> = {}, script = source) => {
    const path = onWindows ? `${posix(bin)}:/usr/bin:/bin` : `${bin}:/usr/bin:/bin`;
    const r = spawnSync(SHELL, ["-s", "--", ...args], { input: `PATH='${path}'; HOME='${env.HOME ?? posix(home)}'\n${script}`, encoding: "utf8", env: { SystemRoot: process.env.SystemRoot ?? "", FAKE_LOG: posix(log), ...env } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { top, home, log, run, calls, code: join(home, ".local/share/agent-platform"), annex: join(home, ".local/bin/annex"), config: join(home, ".annex/config.yaml") };
}

describe.skipIf(!existsSync(SHELL))("scripts/install.sh", () => {
  it("installs, and running it again updates and keeps the config", () => {
    const m = machine();
    const first = m.run();
    expect(first.out).toContain("Installed.");
    expect(first.code).toBe(0);
    expect(readFileSync(m.config, "utf8")).toMatch(/host: 127\.0\.0\.1\n {2}port: 4400\n {2}auth: token/);
    if (!onWindows) expect(statSync(m.config).mode & 0o077).toBe(0);
    expect(readFileSync(m.annex, "utf8")).toContain(`packages/cli/dist/main.js" "$@"`);
    writeFileSync(m.config, `${readFileSync(m.config, "utf8")}# mine\n`);
    const again = m.run(["--ref", "v1.2"]);
    expect(again.code).toBe(0);
    expect(m.calls().match(/clone/g)).toHaveLength(1);
    expect(m.calls()).toContain("fetch --quiet --tags origin v1.2");
    expect(readFileSync(m.config, "utf8")).toContain("# mine");
  });

  it("does nothing at all when the download is cut off, wherever that is", () => {
    const lines = source.trimEnd().split("\n");
    const m = machine();
    for (const kept of [Math.floor(lines.length / 3), Math.floor(lines.length / 2), Math.floor(lines.length * 0.8), lines.length - 1]) {
      m.run([], {}, `${lines.slice(0, kept).join("\n")}\n`);
      expect(m.calls(), `${kept} lines`).toBe("");
      expect(existsSync(join(m.home, ".local")), `${kept} lines`).toBe(false);
    }
  }, 60_000);

  it("refuses a version git would read as an option, before git runs", () => {
    const m = machine();
    for (const [args, env] of [[["--ref", "--upload-pack=touch owned"], {}], [[], { ORIEL_REF: "-x" }], [["--ref", ""], {}], [["--ref", "main:main"], {}], [[], { ORIEL_REPO: "--config=x" }], [[], { ORIEL_PORT: "1; x" }]] as [string[], Record<string, string>][]) {
      expect(m.run(args, env).code, JSON.stringify([args, env])).toBe(1);
    }
    expect(m.calls()).toBe("");
  }, 60_000);

  it.each(["0", "00", "080", "65536", "99999", "123456", "18446744073709551617", "-1", "+80", "80.5", "1e3", "0x50", " 80", "80\n", "http"])("refuses %j as ORIEL_PORT, before it changes anything", (port) => {
    const m = machine();
    const r = m.run([], { ORIEL_PORT: port });
    expect(r.code).toBe(1);
    expect(r.out).toContain("ORIEL_PORT must be a whole number from 1 to 65535");
    expect(m.calls()).toBe("");
    expect(readdirSync(m.home)).toEqual([]);
  });

  it.each(["1", "65535"])("takes %s as ORIEL_PORT", (port) => {
    const m = machine();
    expect(m.run([], { ORIEL_PORT: port }).code).toBe(0);
    expect(readFileSync(m.config, "utf8")).toContain(`port: ${port}\n`);
  });

  it("refuses folders whose names would run as commands in the files it writes", () => {
    const m = machine();
    for (const dir of ['/x/$(touch owned)', "/x/`id`", '/x/a"b', "/x/a\\b", "/x/a\nb", "relative"]) expect(m.run(["--dir", dir]).code, dir).toBe(1);
    expect(m.run([], { HOME: `${posix(m.home)}/$(id)` }).code).toBe(1);
    expect(m.calls()).toBe("");
  }, 60_000);

  it("can be run again after the version was wrong or the network went away", () => {
    const m = machine();
    writeFileSync(`${m.log}.offline`, "");
    expect(m.run(["--ref", "nope"]).code).not.toBe(0);
    rmSync(`${m.log}.offline`);
    const again = m.run();
    expect(again.out).not.toContain("did not make it");
    expect(again.code).toBe(0);
  });

  it("finishes the folder chats work in when its first commit failed before", () => {
    const m = machine();
    writeFileSync(`${m.log}.nocommit`, "");
    expect(m.run().code).not.toBe(0);
    rmSync(`${m.log}.nocommit`);
    expect(m.run().code).toBe(0);
    expect(existsSync(join(m.home, "annex-files/.git/started"))).toBe(true);
    expect(m.calls()).toContain("commit.gpgsign=false");
  });

  it("leaves alone a folder and a command it did not make", () => {
    const m = machine();
    mkdirSync(m.code, { recursive: true });
    writeFileSync(join(m.code, "mine.txt"), "mine");
    expect(m.run().out).toContain("this script did not make it");
    expect(m.calls()).toBe("");
    rmSync(m.code, { recursive: true });
    mkdirSync(dirname(m.annex), { recursive: true });
    writeFileSync(m.annex, "mine");
    expect(m.run().code).toBe(1);
    expect(readFileSync(m.annex, "utf8")).toBe("mine");
  });

  it("points the annex command at the port in the config, also after an update", () => {
    const m = machine();
    expect(m.run([], { ORIEL_PORT: "5123" }).code).toBe(0);
    expect(readFileSync(m.config, "utf8")).toContain("port: 5123");
    expect(readFileSync(m.annex, "utf8")).toContain("http://127.0.0.1:5123");
    expect(m.run().code).toBe(0);
    expect(readFileSync(m.annex, "utf8")).toContain("http://127.0.0.1:5123");
  });

  it("starts on login through the command it wrote", () => {
    const m = machine();
    const r = m.run(["--service"]);
    expect(r.out).toContain("Starting the core on login");
    expect(r.code).toBe(0);
    expect(m.calls()).toContain(`annex install, config ${posix(m.home)}/.annex/config.yaml`);
    const without = machine();
    expect(without.run().code).toBe(0);
    expect(without.calls()).not.toContain("annex install");
  });

  it("is not offered as a download from a branch that changes: the manuals check out a tag and install that tag", () => {
    const manual = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
    for (const path of ["README.md", "docs/SERVICE.md"]) {
      expect(manual(path), path).not.toMatch(/scripts\/install\.sh \| sh/);
      expect(manual(path), path).toMatch(/git checkout <tag>\r?\nsh scripts\/install\.sh --ref <tag>/);
    }
    expect(source).not.toMatch(/curl[^\n]*\| sh/);
  });

  it.each([
    ["a remark after it", "server:\n  port: 45871 # mine\n", "45871"],
    ["other spacing and quotes", 'dataDir: ./data\nserver:\n      auth: token\n      "port":   "45871"\n', "45871"],
    ["the section on one line", "server: { host: 127.0.0.1, port: 45871 }\n", "45871"],
    ["a port of something else first", "other:\n  port: 9\nserver:\n  port: 45871\n", "45871"],
    ["no port, which is the core's own default", "server:\n  auth: token\n", "4400"],
  ])("reads the port of a config with %s", (_what, config, port) => {
    const m = machine();
    mkdirSync(dirname(m.config));
    writeFileSync(m.config, config);
    const r = m.run([], { ORIEL_PORT: "5123" });
    expect(r.out).toContain("Installed.");
    expect(readFileSync(m.annex, "utf8")).toContain(`http://127.0.0.1:${port}}`);
    expect(readFileSync(m.config, "utf8")).toBe(config);
  });

  it("points both commands at your own AGENT_PLATFORM_CONFIG and at its port", () => {
    const m = machine();
    const mine = join(m.top, "mine.yaml");
    writeFileSync(mine, "server:\n  port: 45871\n");
    expect(m.run([], { AGENT_PLATFORM_CONFIG: posix(mine) }).code).toBe(0);
    expect(readFileSync(m.annex, "utf8")).toContain("http://127.0.0.1:45871");
    for (const command of [m.annex, `${m.annex}-core`]) expect(readFileSync(command, "utf8")).toContain(`AGENT_PLATFORM_CONFIG:=${posix(mine)}}`);
    expect(existsSync(m.config)).toBe(false);
  });

  it("stops before it writes the commands when the config cannot be read", () => {
    const m = machine();
    mkdirSync(dirname(m.config));
    for (const config of ["server: [", ...["soon", "0", "65536", "-1", "80.5", "true", '""'].map((port) => `server:\n  port: ${port}\n`)]) {
      writeFileSync(m.config, config);
      const r = m.run();
      expect(r.code).toBe(1);
      expect(r.out).toContain("cannot read server.port from");
      if (config !== "server: [") expect(r.out, config).toContain("server.port must be a whole number from 1 to 65535");
      expect(existsSync(m.annex)).toBe(false);
    }
  });

  it.each([
    ["as root", { id: "echo 0" }, "not as root"],
    ["with a Node that is too old", { node: 'case "$1" in -p) echo 20 ;; *) echo v20.19.2 ;; esac' }, "Node v20.19.2 is too old"],
  ])("refuses to run %s, before it changes anything", (_how, changed, reason) => {
    const m = machine(changed);
    const r = m.run();
    expect(r.code).toBe(1);
    expect(r.out).toContain(reason);
    expect(m.calls()).toBe("");
    expect(readdirSync(m.home)).toEqual([]);
  });

  it.skipIf(onWindows)("keeps other accounts out of the folder with the config and the owner's token", () => {
    const m = machine();
    expect(m.run().code).toBe(0);
    expect(statSync(dirname(m.config)).mode & 0o777).toBe(0o700);
  });
});

describe.skipIf(onWindows)("scripts/install.sh with a real repository", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

  function published() {
    const m = machine({ git: null, npm: REAL_GIT_NPM });
    const origin = join(m.top, "origin");
    mkdirSync(join(origin, "packages/core"), { recursive: true });
    writeFileSync(join(origin, "packages/core/package.json"), "{}");
    writeFileSync(join(origin, ".gitignore"), "node_modules/\ndist/\ndata/\n");
    git(origin, "init", "-q", "-b", "main");
    const release = (tag: string) => {
      writeFileSync(join(origin, "version.txt"), tag);
      git(origin, "add", "-A");
      git(origin, "commit", "-q", "-m", tag);
      git(origin, "tag", tag);
    };
    release("one");
    const install = (ref: string, args: string[] = []) => m.run(["--ref", ref, ...args], { ORIEL_REPO: origin, HOME: m.home });
    const versions = () => ["version.txt", "node_modules/version.txt", "packages/cli/dist/main.js"].map((file) => (existsSync(join(m.code, file)) ? readFileSync(join(m.code, file), "utf8") : "missing"));
    return { ...m, release, install, versions };
  }

  it.each(["ci", "run"])("keeps the old install whole when npm %s fails in an update, and updates when run again", (step) => {
    const m = published();
    expect(m.install("one").out).toContain("Installed.");
    expect(m.versions()).toEqual(["one", "one", "one"]);
    mkdirSync(join(m.code, "data"));
    writeFileSync(join(m.code, "data/keep.txt"), "mine");
    const command = readFileSync(m.annex, "utf8");

    m.release("two");
    writeFileSync(`${m.log}.${step}-fails`, "");
    expect(m.install("two").code).not.toBe(0);
    expect(m.versions()).toEqual(["one", "one", "one"]);
    expect(readFileSync(m.annex, "utf8")).toBe(command);
    expect(readdirSync(dirname(m.code))).toEqual(["agent-platform"]);

    rmSync(`${m.log}.${step}-fails`);
    expect(m.install("two").out).toContain("Installed.");
    expect(m.versions()).toEqual(["two", "two", "two"]);
    expect(readFileSync(join(m.code, "data/keep.txt"), "utf8")).toBe("mine");
    expect(readdirSync(dirname(m.code))).toEqual(["agent-platform"]);
    expect(git(m.code, "worktree", "list").trim().split("\n")).toHaveLength(1);
  }, 60_000);

  it("with --try, puts a new version in place only when it reads your config and answers", () => {
    const m = published();
    const origin = join(m.top, "origin");
    const core = (config: string, main: string) => {
      mkdirSync(join(origin, "built-core"), { recursive: true });
      writeFileSync(join(origin, "packages/core/package.json"), '{"type":"module"}');
      writeFileSync(join(origin, "built-core/config.js"), `export const loadConfig = () => { ${config} };`);
      writeFileSync(join(origin, "built-core/main.js"), main);
    };
    const answers = 'import { createServer } from "node:http"; import { readFileSync } from "node:fs"; const port = /port: (\\d+)/.exec(readFileSync(process.env.AGENT_PLATFORM_CONFIG, "utf8"))[1]; createServer((q, r) => r.end("ok")).listen(port, "127.0.0.1");';
    expect(m.install("one").code).toBe(0);
    for (const [tag, config, main, said] of [
      ["two", "throw new Error('old setting')", answers, "cannot read"],
      ["three", "", "console.error('broken'); process.exit(1);", "broken"],
    ] as const) {
      core(config, main);
      m.release(tag);
      const r = m.install(tag, ["--try"]);
      expect(r.code, tag).toBe(1);
      expect(r.out).toContain(said);
      expect(r.out).toContain("Nothing was changed.");
      expect(m.versions()).toEqual(["one", "one", "one"]);
    }
    core("", answers);
    m.release("four");
    expect(m.install("four", ["--try"]).out).toContain("Installed.");
    expect(m.versions()).toEqual(["four", "four", "four"]);
    expect(readFileSync(join(m.code, ".installed-by-install-sh"), "utf8").trim()).toBe(join(m.home, ".local/bin"));
  }, 60_000);

  it("refuses to update over changes made in its folder, and keeps them", () => {
    const m = published();
    expect(m.install("one").code).toBe(0);
    writeFileSync(join(m.code, "version.txt"), "changed by hand");
    m.release("two");
    const r = m.install("two");
    expect(r.code).toBe(1);
    expect(r.out).toContain("has changes of its own");
    expect(m.versions()).toEqual(["changed by hand", "one", "one"]);
  });

  it("leaves nothing to commit in its folder, its own marker included", () => {
    const m = published();
    expect(m.install("one").code).toBe(0);
    expect(existsSync(join(m.code, ".installed-by-install-sh"))).toBe(true);
    expect(git(m.code, "status", "--porcelain")).toBe("");
  });

  it("runs none of your own git hooks when it makes the folder chats work in", () => {
    const m = published();
    const hooks = join(m.top, "hooks");
    const ran = join(m.top, "hook-ran");
    mkdirSync(hooks);
    for (const hook of ["pre-commit", "commit-msg", "post-commit"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\n: > '${ran}'\nexit 1\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    writeFileSync(join(m.home, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n`);
    expect(m.install("one").code).toBe(0);
    expect(git(join(m.home, "annex-files"), "log", "--format=%s").trim()).toBe("Start");
    expect(existsSync(ran)).toBe(false);
  });
});
