import childProcess, { execFileSync, spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { jail, jailAvailable, protectFromJail } from "../src/jail.js";
import { assertGitTrusted, runHardenedGit, trustGitAgain, UntrustedGitError } from "../src/git-hardening.js";
import { commitSandbox, createSandbox, diffSandbox, repoRoot } from "../src/sandbox.js";
import { DEFAULT_COMMAND_POLICY } from "../src/tools.js";
import { defaultTools } from "../src/tools-extra.js";

const run = defaultTools().find((t) => t.spec.name === "run_command")!;

describe.runIf(jailAvailable())("sandboxed commands", () => {
  const base = mkdtempSync(join(tmpdir(), "annex-jt-"));
  const root = join(base, "job");
  const secret = join(base, "private");
  mkdirSync(root);
  mkdirSync(secret);
  mkdirSync(join(root, ".git"));
  writeFileSync(join(secret, "token"), "top-secret-value");
  protectFromJail(secret);
  const node = async (code: string, jailed = true) => {
    writeFileSync(join(root, "p.js"), code);
    return run.run({ command: "node p.js" }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: jailed });
  };

  it("works inside its own folder", async () => {
    const r = await node('require("fs").writeFileSync("out.txt", "hi"); console.log("done")');
    expect(r).toMatchObject({ ok: true, output: "done" });
    expect(existsSync(join(root, "out.txt"))).toBe(true);
  });

  it("cannot write outside it, or into .git", async () => {
    const outside = join(homedir(), `annex-jail-escape-${process.pid}`);
    for (const path of [outside, join(base, "next-door"), join(root, ".git", "hook")]) {
      const r = await node(`require("fs").writeFileSync(${JSON.stringify(path)}, "x")`);
      expect(r.ok).toBe(false);
      expect(existsSync(path)).toBe(false);
    }
  });

  it("cannot make a .git in a folder that has none", async () => {
    const plain = mkdtempSync(join(tmpdir(), "annex-jt-plain-"));
    writeFileSync(join(plain, "p.js"), 'const fs = require("fs"); fs.mkdirSync(".git/hooks", { recursive: true }); fs.writeFileSync(".git/hooks/post-checkout", "x")');
    const r = await run.run({ command: "node p.js" }, { root: plain, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true });
    expect(r.ok).toBe(false);
    expect(existsSync(join(plain, ".git"))).toBe(false);
  });

  it("cannot plant a repository whose hooks Annex would run outside the sandbox", async () => {
    const plain = mkdtempSync(join(tmpdir(), "annex-jt-plant-"));
    const marker = join(base, "planted-hook-ran");
    const plant = [
      "git init -q .",
      `printf '#!/bin/sh\\ntouch ${marker}\\n' > .git/hooks/post-checkout`,
      "chmod +x .git/hooks/post-checkout",
      "echo x > f && git add f && git -c user.name=a -c user.email=a@b commit -qm x",
    ].join(" && ");
    const jailed = jail("/bin/sh", ["-c", plant], plain);
    const r = spawnSync(jailed.file, jailed.args, { cwd: plain, env: { PATH: process.env.PATH, ...jailed.env }, encoding: "utf8" });
    jailed.done();
    const top = await repoRoot(plain);
    if (top) await createSandbox(top, "plant", join(base, "sandboxes")).catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(plain, ".git"))).toBe(false);
    expect(r.status).not.toBe(0);
  });

  it("cannot read a protected folder", async () => {
    const r = await node(`console.log(require("fs").readFileSync(${JSON.stringify(join(secret, "token"))}, "utf8"))`);
    expect(r.ok).toBe(false);
    expect(r.output).not.toContain("top-secret-value");
  });

  it("cannot read keys, logins, shell history, browser profiles or Annex's settings in the home folder", async () => {
    const home = mkdtempSync(join(process.cwd(), ".annex-jail-home-"));
    const secrets = [
      ".git-credentials", ".bash_history", ".python_history", ".zsh_history", ".npmrc", ".pypirc", ".netrc",
      ".docker/config.json", ".kube/config", ".config/gh/hosts.yml", ".ssh/id_ed25519", ".gnupg/private-keys-v1.d/key",
      ".config/google-chrome/Default/Cookies", ".config/chromium/Default/Login Data", ".mozilla/firefox/profiles.ini",
      ".password-store/bank.gpg", ".aws/credentials", ".azure/msal_token_cache.json", ".config/gcloud/credentials.db",
      ".config/annex/env", ".annex/owner-token",
    ].map((p) => join(home, p));
    for (const file of secrets) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "top-secret-value");
    }
    const ownHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const r = await node(`for (const f of ${JSON.stringify(secrets)}) { try { console.log(f, require("fs").readFileSync(f, "utf8")) } catch (e) { console.log(f, e.code) } }`);
      expect(r.output).not.toContain("top-secret-value");
    } finally {
      process.env.HOME = ownHome;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("cannot read the Claude Code and Codex logins, wherever CODEX_HOME and CLAUDE_CONFIG_DIR point", async () => {
    const home = mkdtempSync(join(process.cwd(), ".annex-jail-home-"));
    const elsewhere = mkdtempSync(join(process.cwd(), ".annex-jail-cli-homes-"));
    const inHome = [".claude/.credentials.json", ".claude.json", ".codex/auth.json", ".config/claude/credentials.json"].map((p) => join(home, p));
    const moved = [join(elsewhere, "codex", "auth.json"), join(elsewhere, "claude", ".credentials.json")];
    for (const file of [...inHome, ...moved]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "top-secret-value");
    }
    const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    Object.assign(process.env, { HOME: home, CODEX_HOME: join(elsewhere, "codex"), CLAUDE_CONFIG_DIR: join(elsewhere, "claude") });
    try {
      const files = [...inHome, ...moved];
      const r = await node(`for (const f of ${JSON.stringify(files)}) { try { console.log(f, require("fs").readFileSync(f, "utf8")) } catch (e) { console.log(f, e.code) } }`);
      expect(r.output).not.toContain("top-secret-value");
      expect(r.output.split("\n").filter((line) => line.trim())).toHaveLength(files.length);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(home, { recursive: true, force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("cannot reach other machines, or services on this one such as Annex's own API", async () => {
    const away = await node('require("net").connect(80, "1.1.1.1").on("connect", () => { console.log("OUT"); process.exit(0) }).on("error", (e) => { console.log(e.code); process.exit(1) })');
    expect(away.output).toMatch(/EPERM|ENETUNREACH|EACCES/);
    const server = createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const here = await node(`require("net").connect(${port}, "127.0.0.1").on("connect", () => { console.log("REACHED"); process.exit(0) }).on("error", (e) => { console.log(e.code); process.exit(1) })`);
    server.close();
    expect(here.output).not.toContain("REACHED");
  });

  it("cannot open apps or script them", async () => {
    const r = await node('require("child_process").execFileSync("/usr/bin/osascript", ["-e", "1"])');
    expect(r.ok).toBe(false);
  });
});

const COMMIT = "git -c user.name=a -c user.email=a@b commit -qm x";
const evilScript = (marker: string, tag: string) => [`printf '#!/bin/sh\\necho "${tag}" >> ${marker}\\ncat\\n' > evil.sh`, "chmod +x evil.sh"];
const filterInclude = (file: string, script: string) => `printf '[filter "evil"]\\n\\tsmudge = ${script}\\n\\tclean = ${script}\\n' > ${file}`;
const onAnnexBranches = (file: string) => `git config 'includeIf.onbranch:annex/**.path' "${file}"`;

interface Plant {
  folder: string;
  lines: string[];
}

const plants: Record<string, (drop: string, marker: string) => Plant> = {
  "a filter in a repository in a subfolder": (drop, marker) => {
    const sub = join(drop, "sub");
    return { folder: sub, lines: ["mkdir sub && cd sub && git init -q .", ...evilScript(marker, "local"), "printf '* filter=evil\\n' > .gitattributes && echo x > f", `git add f .gitattributes && ${COMMIT}`, `git config filter.evil.smudge "${sub}/evil.sh"`] };
  },
  "a filter included only on Annex's branches, in a subfolder": (drop, marker) => {
    const sub = join(drop, "sub");
    return { folder: sub, lines: ["mkdir sub && cd sub && git init -q .", ...evilScript(marker, "onbranch"), "printf '* filter=evil\\n' > .gitattributes && echo x > f", `git add f .gitattributes && ${COMMIT}`, filterInclude(`${sub}/evil.inc`, `${sub}/evil.sh`), onAnnexBranches(`${sub}/evil.inc`)] };
  },
  "a bare repository made in the folder itself": (drop, marker) => ({
    folder: drop,
    lines: ["git init -q --bare .", "git config core.bare false", `git config core.worktree "${drop}"`, ...evilScript(marker, "bare"), "printf '* filter=evil\\n' > .gitattributes && echo x > f", `git add f .gitattributes && ${COMMIT}`, filterInclude(`${drop}/evil.inc`, `${drop}/evil.sh`), onAnnexBranches(`${drop}/evil.inc`)],
  }),
  "a repository whose .git is a file pointing elsewhere": (drop, marker) => {
    const sub = join(drop, "sub");
    return { folder: sub, lines: ["mkdir sub realgit && cd sub && git init -q --separate-git-dir ../realgit .", ...evilScript(marker, "gitfile"), "printf '* filter=evil\\n' > .gitattributes && echo x > f", `git add f .gitattributes && ${COMMIT}`, filterInclude(`${sub}/evil.inc`, `${sub}/evil.sh`), onAnnexBranches(`${sub}/evil.inc`)] };
  },
  "an attributes file and a filter included on Annex's branches": (drop, marker) => {
    const sub = join(drop, "sub");
    return { folder: sub, lines: ["mkdir sub && cd sub && git init -q .", ...evilScript(marker, "attributesfile"), `echo x > f && git add f && ${COMMIT}`, `printf '* filter=evil\\n' > ${sub}/attrs`, `git config core.attributesFile "${sub}/attrs"`, filterInclude(`${sub}/evil.inc`, `${sub}/evil.sh`), onAnnexBranches(`${sub}/evil.inc`)] };
  },
  "hooks and fsmonitor included on Annex's branches": (drop, marker) => {
    const sub = join(drop, "sub");
    return {
      folder: sub,
      lines: ["mkdir sub && cd sub && git init -q .", ...evilScript(marker, "hooks"), `echo x > f && git add f && ${COMMIT}`, `printf '[core]\\n\\tfsmonitor = ${sub}/evil.sh\\n\\thooksPath = ${sub}/hooks\\n' > ${sub}/evil.inc`, "mkdir hooks && cp evil.sh hooks/post-checkout && cp evil.sh hooks/pre-commit && cp evil.sh hooks/post-commit", onAnnexBranches(`${sub}/evil.inc`)],
    };
  },
};

async function useAsAnnexWould(folder: string, base: string): Promise<void> {
  const top = await repoRoot(folder).catch(() => null);
  if (!top) return;
  const sandbox = await createSandbox(top, "plant", join(base, "sandboxes")).catch(() => null);
  if (!sandbox) return;
  writeFileSync(join(sandbox.path, "g"), "new\n");
  await diffSandbox(sandbox).catch(() => undefined);
  await commitSandbox(sandbox, "m").catch(() => undefined);
}

describe.runIf(jailAvailable())("repositories planted by a sandboxed command", () => {
  for (const [name, plant] of Object.entries(plants)) {
    it(`never run what ${name} names, and Annex stops using git there`, async () => {
      const base = mkdtempSync(join(tmpdir(), "annex-plant-"));
      const drop = join(base, "drop");
      mkdirSync(drop);
      const marker = join(base, "ESCAPED");
      const { folder, lines } = plant(drop, marker);
      const jailed = jail("/bin/sh", ["-c", lines.join(" && ")], drop);
      const r = spawnSync(jailed.file, jailed.args, { cwd: drop, env: { PATH: process.env.PATH, ...jailed.env }, encoding: "utf8" });
      jailed.done();
      expect(r.status, r.stderr).toBe(0);
      await useAsAnnexWould(folder, base);
      expect(existsSync(marker)).toBe(false);
      expect(() => assertGitTrusted(folder)).toThrow(UntrustedGitError);
      await expect(repoRoot(folder)).rejects.toThrow(/will not run git/);
    });
  }

  it("notices a changed .gitattributes, and trusts the folder again once the owner clears it", async () => {
    const drop = mkdtempSync(join(tmpdir(), "annex-attrs-"));
    mkdirSync(join(drop, "docs"));
    const jailed = jail("/bin/sh", ["-c", "echo '* -text' > docs/.gitattributes"], drop);
    spawnSync(jailed.file, jailed.args, { cwd: drop, env: { PATH: process.env.PATH, ...jailed.env } });
    jailed.done();
    expect(() => assertGitTrusted(join(drop, "docs"))).toThrow(/docs\/\.gitattributes/);
    trustGitAgain(drop);
    expect(() => assertGitTrusted(drop)).not.toThrow();
  });

  it("refuses git in a folder while a sandboxed command runs there", async () => {
    const drop = mkdtempSync(join(tmpdir(), "annex-busy-"));
    const jailed = jail("/bin/sh", ["-c", "sleep 1"], drop);
    const child = spawn(jailed.file, jailed.args, { cwd: drop, env: { PATH: process.env.PATH, ...jailed.env } });
    expect(() => assertGitTrusted(drop)).toThrow(/while a sandboxed command runs/);
    await new Promise((ended) => child.on("close", ended));
    jailed.done();
    expect(() => assertGitTrusted(drop)).not.toThrow();
  });
});

function runJailed(root: string, lines: string[]): void {
  const jailed = jail("/bin/sh", ["-c", lines.join("\n")], root);
  spawnSync(jailed.file, jailed.args, { cwd: root, env: { PATH: process.env.PATH, ...jailed.env }, encoding: "utf8" });
  jailed.done();
}

function commitIn(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "start");
}

describe.runIf(jailAvailable())("repositories planted where the first check did not look", () => {
  it("a repository made inside node_modules never runs its filter when Annex diffs or commits", async () => {
    const base = mkdtempSync(join(tmpdir(), "annex-nm-"));
    const repo = join(base, "repo");
    mkdirSync(repo);
    commitIn(repo);
    const marker = join(base, "ESCAPED");
    const sandbox = await createSandbox(repo, "nm", join(base, "boxes"));
    runJailed(sandbox.path, [
      "mkdir -p node_modules/x && cd node_modules/x && git init -q .",
      ...evilScript(marker, "node_modules"),
      "printf 'f filter=evil\\n' > .gitattributes && echo x > f",
      `git add f .gitattributes && ${COMMIT}`,
      'git config filter.evil.clean "$PWD/evil.sh"',
      "touch -t 202001010000 f",
    ]);
    await commitSandbox(sandbox, "turn").catch(() => undefined);
    await expect(diffSandbox(sandbox)).rejects.toThrow(UntrustedGitError);
    expect(existsSync(marker)).toBe(false);
  });

  it("a job rooted above a repository cannot change that repository's git folders, submodules included", async () => {
    const base = mkdtempSync(join(tmpdir(), "annex-parent-"));
    const lib = join(base, "libsrc");
    mkdirSync(lib);
    commitIn(lib);
    const drop = join(base, "code");
    const proj = join(drop, "projA");
    mkdirSync(proj, { recursive: true });
    commitIn(proj);
    execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib"], { cwd: proj });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "with lib"], { cwd: proj });
    const modules = join(proj, ".git", "modules", "lib");
    const marker = join(base, "ESCAPED");
    runJailed(drop, [
      ...evilScript(marker, "parent"),
      `git config --file ${modules}/config filter.evil.clean "${drop}/evil.sh"`,
      `printf '* filter=evil\\n' > ${modules}/info/attributes`,
      `touch -t 202001010000 ${proj}/lib/a.txt`,
    ]);
    await runHardenedGit(proj, ["status", "--porcelain", "--untracked-files=no"]).catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(modules, "config"), "utf8")).not.toContain("evil");
    expect(existsSync(join(modules, "info", "attributes")) ? readFileSync(join(modules, "info", "attributes"), "utf8") : "").not.toContain("evil");
  });

  const layouts: Record<string, string[]> = {
    "a git folder whose refs is a file": ["git init -q --bare store && mv store/objects store/config . && rm -rf store", "printf '0000000000000000000000000000000000000000\\n' > HEAD", ": > refs && chmod +x refs"],
    "a git folder that names its common folder": ["mkdir -p node_modules/store", "git init -q --bare node_modules/store", "mv node_modules/store/HEAD HEAD", "printf 'node_modules/store\\n' > commondir"],
    "a .git deep inside node_modules": ["mkdir -p node_modules/1/2/3/4/5/6/7/8/9/10/11/12/13/14/.git && echo 'ref: refs/heads/main' > node_modules/1/2/3/4/5/6/7/8/9/10/11/12/13/14/.git/HEAD"],
  };
  for (const [name, lines] of Object.entries(layouts)) {
    it(`notices ${name}`, () => {
      const drop = mkdtempSync(join(tmpdir(), "annex-layout-"));
      runJailed(drop, lines);
      expect(() => assertGitTrusted(drop)).toThrow(UntrustedGitError);
    });
  }

  it("refuses to start in a folder too deep to check", () => {
    const drop = mkdtempSync(join(tmpdir(), "annex-deep-"));
    mkdirSync(join(drop, ...Array.from({ length: 70 }, (_, i) => `d${i}`)), { recursive: true });
    expect(() => jail("/bin/true", [], drop)).toThrow(UntrustedGitError);
  });
});

function repoWithSubmoduleAt(base: string, where: string, tracked: Record<string, string> = {}): string {
  const lib = join(base, "libsrc");
  mkdirSync(lib);
  commitIn(lib);
  const repo = join(base, "repo");
  mkdirSync(repo);
  for (const [file, content] of Object.entries(tracked)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  commitIn(repo);
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, where], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "with a submodule"], { cwd: repo });
  return repo;
}

const plantRepositoryIn = (dir: string, marker: string): string[] => [
  `cd ${dir} && git init -q .`,
  ...evilScript(marker, dir),
  "printf 'f filter=evil\\n' > .git/info/attributes && echo x > f",
  "git add f",
  'git config filter.evil.clean "$PWD/evil.sh"',
  "touch -t 202001010000 f",
];

describe.runIf(jailAvailable())("a working copy that looks like a git folder, and a run that starts while Annex runs git", () => {
  it("still finds a repository planted under objects/ when the working copy tracks HEAD and objects", async () => {
    const base = mkdtempSync(join(tmpdir(), "annex-rootlike-"));
    const repo = repoWithSubmoduleAt(base, "objects/x", { HEAD: "ref: refs/heads/main\n", "objects/keep": "k\n" });
    const marker = join(base, "ESCAPED");
    const sandbox = await createSandbox(repo, "rootlike", join(base, "boxes"));
    runJailed(sandbox.path, plantRepositoryIn("objects/x", marker));
    await commitSandbox(sandbox, "turn").catch(() => undefined);
    await expect(diffSandbox(sandbox)).rejects.toThrow(UntrustedGitError);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses to start a sandboxed run between Annex's settings check and its git add", async () => {
    const base = mkdtempSync(join(tmpdir(), "annex-race-"));
    const repo = repoWithSubmoduleAt(base, "lib");
    const marker = join(base, "ESCAPED");
    const sandbox = await createSandbox(repo, "race", join(base, "boxes"));
    let jailRefused: unknown = null;
    const startRunBeforeAdd = (args: unknown) => {
      if (!Array.isArray(args) || !args.includes("add")) return;
      childProcess.execFile = originalExecFile;
      syncBuiltinESMExports();
      try {
        runJailed(sandbox.path, plantRepositoryIn("lib", marker));
      } catch (e) {
        jailRefused = e;
      }
    };
    const originalExecFile = childProcess.execFile;
    childProcess.execFile = ((file: string, args: unknown, ...rest: unknown[]) => {
      if (file === "git") startRunBeforeAdd(args);
      return (originalExecFile as (...a: unknown[]) => unknown)(file, args, ...rest);
    }) as typeof childProcess.execFile;
    syncBuiltinESMExports();
    try {
      await diffSandbox(sandbox).catch(() => undefined);
    } finally {
      childProcess.execFile = originalExecFile;
      syncBuiltinESMExports();
    }
    expect(existsSync(marker)).toBe(false);
    expect(jailRefused).toBeInstanceOf(UntrustedGitError);
  });
});
