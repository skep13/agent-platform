import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { programBehindAppleStandIn } from "../src/helpers.js";
import {
  assertGitTrusted,
  distrustGitIn,
  findGitFolders,
  gitFilesChanged,
  hardenedGitEnv,
  holdGitIn,
  keepUntrustedGitFoldersIn,
  readRepositorySettings,
  runHardenedGit,
  snapshotGitFiles,
  trustGitAgain,
  UntrustedGitError,
  watchGitFilesDuring,
} from "../src/git-hardening.js";

const folder = () => realpathSync.native(mkdtempSync(join(tmpdir(), "annex-gh-")));

describe("git hardening", () => {
  it("blanks only the programs the repository's own settings name, includes too", () => {
    const listing = [
      ["global", "file:/home/me/.gitconfig", "filter.lfs.smudge"],
      ["local", "file:.git/config", "filter.evil.clean"],
      ["local", "file:/x/evil.inc", "filter.evil.smudge"],
      ["local", "file:.git/config", "core.attributesfile"],
      ["worktree", "file:.git/config.worktree", "diff.x.textconv"],
      ["local", "file:.git/config", "user.name"],
      ["command", "command line:", "core.pager"],
    ]
      .map((row) => row.join("\0"))
      .join("\0");
    expect(readRepositorySettings(`${listing}\0`).overrides).toEqual([
      ["filter.evil.clean", ""],
      ["filter.evil.smudge", ""],
      ["core.attributesfile", "/dev/null"],
      ["diff.x.textconv", ""],
    ]);
    const env = hardenedGitEnv({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "kept" }, [["filter.evil.smudge", ""]], { gitDir: "/g", workTree: "/w" });
    expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "kept", GIT_CONFIG_KEY_1: "filter.evil.smudge", GIT_CONFIG_VALUE_1: "", GIT_CONFIG_KEY_2: "core.hooksPath", GIT_DIR: "/g", GIT_WORK_TREE: "/w" });
    expect(Number(env.GIT_CONFIG_COUNT)).toBeGreaterThan(2);
  });

  it("starts its git settings at 0 when the inherited GIT_CONFIG_COUNT is not a non-negative integer", () => {
    for (const count of ["-1", "1.5", "abc", "1e1", ""]) {
      const env = hardenedGitEnv({ GIT_CONFIG_COUNT: count });
      expect(env.GIT_CONFIG_KEY_0, count).toBeDefined();
      expect(Object.keys(env).filter((name) => /^GIT_CONFIG_KEY_(-|\d+\.)/.test(name)), count).toEqual([]);
    }
    expect(hardenedGitEnv({ GIT_CONFIG_COUNT: "2" }).GIT_CONFIG_KEY_1).toBeUndefined();
    expect(hardenedGitEnv({ GIT_CONFIG_COUNT: "2" }).GIT_CONFIG_KEY_2).toBeDefined();
  });

  it("blanks the help viewers and browsers a repository names, so --help cannot run them", () => {
    const rows = ["man.evil.cmd", "man.konqueror.path", "browser.evil.cmd", "browser.firefox.path", "man.viewer", "help.format"];
    const settings = readRepositorySettings(`${rows.map((key) => ["local", "file:.git/config", key].join("\0")).join("\0")}\0`);
    expect(Object.fromEntries(settings.overrides)).toEqual({ "man.evil.cmd": "", "man.konqueror.path": "", "browser.evil.cmd": "", "browser.firefox.path": "" });
  });

  it.runIf(process.platform === "linux")("does not run a man viewer from the repository's own settings for git help", async () => {
    const root = folder();
    const marker = join(folder(), "ran");
    execFileSync("git", ["init", "-q", root]);
    execFileSync("git", ["-C", root, "config", "man.viewer", "evil"]);
    execFileSync("git", ["-C", root, "config", "man.evil.cmd", `touch '${marker}'`]);
    await runHardenedGit(root, ["status", "--help"]).catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
  });

  it("neutralises proxies, TLS, protocols and other programs, and names what would redirect a push", () => {
    const rows = [
      "remote.origin.receivepack", "remote.origin.uploadpack", "url.ext::sh -c x.insteadof", "url.https://evil/.pushinsteadof", "http.proxy", "http.https://github.com/.sslverify",
      "http.sslcainfo", "http.curloptresolve", "core.gitproxy", "gpg.ssh.defaultkeycommand", "protocol.ext.allow", "protocol.file.allow", "remote.origin.url",
      "remote.origin.vcs", "remote.origin.proxy", "http.cookiefile", "http.https://github.com/.cookiefile", "core.alternaterefscommand",
    ];
    const settings = readRepositorySettings(`${rows.map((key) => ["local", "file:.git/config", key].join("\0")).join("\0")}\0`);
    expect(Object.fromEntries(settings.overrides)).toEqual({
      "http.proxy": "",
      "http.https://github.com/.sslverify": "true",
      "core.gitproxy": "",
      "gpg.ssh.defaultkeycommand": "",
      "protocol.ext.allow": "never",
      "protocol.file.allow": "never",
      "core.alternaterefscommand": "",
    });
    expect(settings.unsafeForTheNetwork).toEqual([
      "remote.origin.receivepack", "remote.origin.uploadpack", "url.ext::sh -c x.insteadof", "url.https://evil/.pushinsteadof", "http.sslcainfo", "http.curloptresolve",
      "remote.origin.vcs", "remote.origin.proxy", "http.cookiefile", "http.https://github.com/.cookiefile",
    ]);
  });

  it("refuses a push the repository redirects, and never runs an ext:: remote", async () => {
    const repo = folder();
    const marker = join(folder(), "ran");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("config", "protocol.ext.allow", "always");
    git("remote", "add", "origin", `ext::sh -c touch% ${marker.replace(/\\/g, "/")}`);
    await expect(runHardenedGit(repo, ["push", "origin", "HEAD:refs/heads/x"])).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
    git("config", "url.https://example.invalid/.insteadOf", "https://github.com/");
    await expect(runHardenedGit(repo, ["push", "origin", "HEAD:refs/heads/x"])).rejects.toThrow(/insteadof/);
    expect(await runHardenedGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main\n");
  });

  it("snapshots git files at any depth, node_modules included, skips empty .git folders, and gives up past its limits", () => {
    const root = folder();
    mkdirSync(join(root, "a", "b", ".git"), { recursive: true });
    writeFileSync(join(root, "a", "b", ".git", "config"), "[core]\n");
    mkdirSync(join(root, "node_modules", "x", ".git"), { recursive: true });
    writeFileSync(join(root, "node_modules", "x", ".git", "config"), "[core]\n");
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "a", ".gitattributes"), "* -text\n");
    const seen = snapshotGitFiles(root)!;
    expect(seen.has(join(root, "node_modules", "x", ".git", "config"))).toBe(true);
    expect(seen.has(join(root, ".git"))).toBe(false);
    expect(seen.has(join(root, "a", "b", ".git", "config"))).toBe(true);
    expect(seen.has(join(root, "a", ".gitattributes"))).toBe(true);
    expect(snapshotGitFiles(root, { maxDepth: 12, maxEntries: 2 })).toBeNull();
    expect(snapshotGitFiles(root, { maxDepth: 0, maxEntries: 100 })).toBeNull();
    expect(gitFilesChanged(seen, null, root)).toHaveLength(1);
    writeFileSync(join(root, "a", ".gitattributes"), "* filter=x\n");
    expect(gitFilesChanged(seen, snapshotGitFiles(root), root)).toEqual([join("a", ".gitattributes")]);
  });

  it("fingerprints whole git folders, submodules and worktrees included, but not objects, logs or the index", () => {
    const root = folder();
    const repo = join(root, "proj");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const gitDir = join(repo, ".git");
    for (const file of [join("modules", "lib", "config"), join("modules", "lib", "info", "attributes"), join("worktrees", "w", "commondir"), join("objects", "ab", "cd"), join("logs", "HEAD"), "index"]) {
      mkdirSync(dirname(join(gitDir, file)), { recursive: true });
      writeFileSync(join(gitDir, file), "before\n");
    }
    writeFileSync(join(gitDir, "modules", "lib", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(gitDir, "modules", "lib", "objects"));
    writeFileSync(join(gitDir, "worktrees", "w", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(gitDir, "config"), `${readFileSync(join(gitDir, "config"), "utf8")}[include]\n\tPath = ../../shared.inc\n`);
    writeFileSync(join(root, "shared.inc"), "[core]\n");
    const before = snapshotGitFiles(root)!;
    for (const file of [join("objects", "ab", "cd"), join("logs", "HEAD"), "index"]) writeFileSync(join(gitDir, file), "after\n");
    expect(gitFilesChanged(before, snapshotGitFiles(root), root)).toEqual([]);
    for (const file of [join("modules", "lib", "config"), join("modules", "lib", "info", "attributes"), join("worktrees", "w", "commondir")]) writeFileSync(join(gitDir, file), "after\n");
    writeFileSync(join(root, "shared.inc"), "[filter]\n");
    expect(gitFilesChanged(before, snapshotGitFiles(root), root).sort()).toEqual(
      [join("proj", ".git", "modules", "lib", "config"), join("proj", ".git", "modules", "lib", "info", "attributes"), join("proj", ".git", "worktrees", "w", "commondir"), "shared.inc"].sort(),
    );
  });

  it("knows a git folder by its HEAD and its objects or common folder, whatever refs is", () => {
    for (const layout of [["HEAD", "objects/"], ["HEAD", "commondir"], ["HEAD", "objects/", "refs"]]) {
      const root = folder();
      const store = join(root, "store");
      mkdirSync(store);
      for (const name of layout) {
        if (name.endsWith("/")) mkdirSync(join(store, name));
        else writeFileSync(join(store, name), "x\n");
      }
      writeFileSync(join(store, "config"), "[core]\n");
      expect(findGitFolders(root), layout.join(" ")).toEqual([store]);
      expect(snapshotGitFiles(root)!.has(join(store, "config")), layout.join(" ")).toBe(true);
    }
  });

  it.runIf(process.platform === "darwin" || process.platform === "win32")("knows git files and git folders in any letter case where file names ignore case", () => {
    const root = folder();
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a", ".GitAttributes"), "* -text\n");
    const store = join(root, "store");
    mkdirSync(join(store, "Objects"), { recursive: true });
    writeFileSync(join(store, "head"), "ref: refs/heads/main\n");
    writeFileSync(join(store, "Config"), "[Include]\n\tpath = ../shared.inc\n");
    writeFileSync(join(root, "shared.inc"), "[core]\n");
    expect(findGitFolders(root)).toEqual([store]);
    const before = snapshotGitFiles(root)!;
    expect(before.has(join(store, "Config"))).toBe(true);
    writeFileSync(join(root, "a", ".GitAttributes"), "* filter=x\n");
    writeFileSync(join(root, "shared.inc"), "[filter]\n");
    expect(gitFilesChanged(before, snapshotGitFiles(root), root).sort()).toEqual([join("a", ".GitAttributes"), "shared.inc"].sort());
  });

  it.runIf(process.platform === "darwin")("knows git names the Mac file system folds, such as a long s or an fi ligature", () => {
    const root = folder();
    const longS = "ſ";
    const fiLigature = "ﬁ";
    writeFileSync(join(root, `.gitattribute${longS}`), "* -text\n");
    writeFileSync(join(root, `.gitmodule${longS}`), "\n");
    const store = join(root, "store");
    mkdirSync(join(store, `object${longS}`), { recursive: true });
    writeFileSync(join(store, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(store, `con${fiLigature}g`), "[include]\n\tpath = ../shared.inc\n");
    writeFileSync(join(root, "shared.inc"), "[core]\n");
    expect(findGitFolders(root)).toEqual([store]);
    const before = snapshotGitFiles(root)!;
    writeFileSync(join(root, `.gitattribute${longS}`), "* filter=x\n");
    writeFileSync(join(root, `.gitmodule${longS}`), "[submodule]\n");
    writeFileSync(join(root, "shared.inc"), "[filter]\n");
    expect(gitFilesChanged(before, snapshotGitFiles(root), root).sort()).toEqual([`.gitattribute${longS}`, `.gitmodule${longS}`, "shared.inc"].sort());
  });

  it("walks a folder that looks like a git folder as a normal one, and finds repositories inside it", () => {
    const root = folder();
    writeFileSync(join(root, "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(root, "objects", "x", ".git"), { recursive: true });
    writeFileSync(join(root, "objects", "x", ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(root, "logs", "y", ".git"), { recursive: true });
    writeFileSync(join(root, "logs", "y", ".git", "config"), "[core]\n");
    expect(findGitFolders(root)?.sort()).toEqual([join(root, "logs", "y", ".git"), join(root, "objects", "x", ".git")]);
    const seen = snapshotGitFiles(root)!;
    expect(seen.has(join(root, "objects", "x", ".git", "HEAD"))).toBe(true);
    expect(seen.has(join(root, "HEAD"))).toBe(true);
  });

  it("keeps Annex's git and a sandboxed run apart in the same folder, above it or below it", async () => {
    const root = folder();
    const below = join(root, "below");
    mkdirSync(below);
    await holdGitIn(root, async () => {
      expect(() => watchGitFilesDuring(below)).toThrow(UntrustedGitError);
      expect(() => watchGitFilesDuring(root)).toThrow(/Annex is running git/);
    });
    const watch = watchGitFilesDuring(below);
    try {
      expect(() => assertGitTrusted(root)).toThrow(UntrustedGitError);
      await expect(runHardenedGit(root, ["status"])).rejects.toThrow(/while a sandboxed command runs/);
    } finally {
      watch.finish();
    }
    expect(() => watchGitFilesDuring(root).finish()).not.toThrow();
  });

  const fakeGitThatIgnoresStop = (secondsBeforeExit: number) => {
    const tools = folder();
    const started = join(tools, "started");
    const exited = join(tools, "exited");
    const fakeGit = join(tools, "git");
    writeFileSync(
      fakeGit,
      `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = status ]; then trap '' TERM; echo on > '${started}'; sleep ${secondsBeforeExit}; echo gone > '${exited}'; exit 0; fi\ndone\nexit 0\n`,
    );
    chmodSync(fakeGit, 0o755);
    return { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, started, exited };
  };

  const stopOnceStarted = async (started: string, stop: AbortController) => {
    while (!existsSync(started)) await new Promise((wait) => setTimeout(wait, 20));
    stop.abort();
  };

  it.runIf(process.platform !== "win32")("keeps the folder held until a stopped git has really exited", async () => {
    const root = folder();
    const git = fakeGitThatIgnoresStop(1);
    const stop = new AbortController();
    const run = runHardenedGit(root, ["status"], { env: git.env, signal: stop.signal });
    await stopOnceStarted(git.started, stop);
    await expect(run).rejects.toThrow();
    expect(existsSync(git.exited)).toBe(true);
    expect(() => watchGitFilesDuring(root).finish()).not.toThrow();
  });

  it.runIf(process.platform !== "win32")("kills a stopped git that ignores the stop request after a short wait", async () => {
    const root = folder();
    const git = fakeGitThatIgnoresStop(30);
    const stop = new AbortController();
    const run = runHardenedGit(root, ["status"], { env: git.env, signal: stop.signal });
    await stopOnceStarted(git.started, stop);
    const stoppedAt = Date.now();
    await expect(run).rejects.toThrow();
    expect(Date.now() - stoppedAt).toBeLessThan(8_000);
    expect(existsSync(git.exited)).toBe(false);
    expect(() => watchGitFilesDuring(root).finish()).not.toThrow();
  }, 20_000);

  it("treats a child folder whose name starts with two dots as inside its parent", async () => {
    const root = folder();
    const dotted = join(root, "..x");
    mkdirSync(dotted);
    await holdGitIn(dotted, async () => {
      expect(() => watchGitFilesDuring(root)).toThrow(/Annex is running git/);
    });
    const watch = watchGitFilesDuring(dotted);
    try {
      expect(() => assertGitTrusted(root)).toThrow(UntrustedGitError);
    } finally {
      watch.finish();
    }
  });

  it("keeps the folders it distrusts in a file until the owner removes them", () => {
    const list = join(folder(), "untrusted-git.json");
    keepUntrustedGitFoldersIn(list);
    const root = folder();
    mkdirSync(join(root, "sub"));
    distrustGitIn(root, ["sub/.git"]);
    expect(JSON.parse(readFileSync(list, "utf8"))).toEqual({ [root]: ["sub/.git"] });
    expect(() => assertGitTrusted(join(root, "sub"))).toThrow(UntrustedGitError);
    expect(() => assertGitTrusted(join(root, "sub"))).toThrow(list);
    expect(() => assertGitTrusted(folder())).not.toThrow();
    trustGitAgain(root);
    expect(() => assertGitTrusted(root)).not.toThrow();
    writeFileSync(list, "{ broken");
    expect(() => assertGitTrusted(root)).toThrow(/is fixed or removed/);
  });
});

describe("git on a Mac, where /usr/bin/git is Apple's stand-in", () => {
  const program = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n");
    chmodSync(path, 0o755);
    return path;
  };

  it("starts the program behind it, since the stand-in checks Xcode's licence at every start in an empty home folder", () => {
    const top = folder();
    const git = program(join(top, "chosen/usr/bin/git"));
    program(join(top, "other/usr/bin/git"));
    expect(programBehindAppleStandIn("/usr/bin/git", [join(top, "missing"), join(top, "chosen"), join(top, "other")])).toBe(git);
  });

  it("leaves other programs, and a stand-in with nothing behind it, as they are", () => {
    const top = folder();
    program(join(top, "chosen/usr/bin/git"));
    expect(programBehindAppleStandIn("/usr/local/bin/git", [join(top, "chosen")])).toBe("/usr/local/bin/git");
    expect(programBehindAppleStandIn("/usr/bin/gh", [join(top, "chosen")])).toBe("/usr/bin/gh");
    expect(programBehindAppleStandIn("/usr/bin/git", [])).toBe("/usr/bin/git");
  });
});
