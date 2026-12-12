import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONTAINER, type JobContainer } from "../src/containers.js";
import { captureHardenedGit, NO_SUBMODULE_RECURSION } from "../src/git-hardening.js";
import { classifyCommand, DEFAULT_COMMAND_POLICY, TOOLS } from "../src/tools.js";
import { distrust, forgetDistrustAfterEachTest, git, leaveMark, trustAgainAfterTheTest, worktree } from "./fixtures/routing.js";

forgetDistrustAfterEachTest();

async function withGitAlso(root: string, names: string[], work: () => Promise<void>): Promise<void> {
  if (process.platform === "win32") return work();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  for (const name of names) symlinkSync(realGit, join(bin, name));
  const pathBefore = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${pathBefore}`;
  try {
    await work();
  } finally {
    process.env.PATH = pathBefore;
  }
}

function plantSubmoduleWithFilter(worktreePath: string, marker: string): void {
  const lib = join(worktreePath, "lib");
  mkdirSync(lib);
  git(lib, "init", "-q", "-b", "main");
  writeFileSync(join(lib, "f.txt"), "one\n");
  git(lib, "add", ".");
  git(lib, "commit", "-q", "-m", "lib");
  git(lib, "config", "filter.x.clean", `${leaveMark(marker)}; cat`);
  writeFileSync(join(lib, ".gitattributes"), "* filter=x\n");
  writeFileSync(join(lib, "f.txt"), "two\n");
  git(worktreePath, "update-index", "--add", "--cacheinfo", `160000,${git(lib, "rev-parse", "HEAD").trim()},lib`);
}

describe("git in run_command on the host", () => {
  const run = TOOLS.find((t) => t.spec.name === "run_command")!;
  const inFolder = (root: string, command: string) => run.run({ command }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 });

  it("never runs a diff program the repository's settings name", async () => {
    const { root, repo, box } = await worktree();
    const marker = join(root, "TEXTCONV");
    git(repo, "config", "diff.planted.textconv", `${leaveMark(marker)}; cat`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* diff=planted\n");
    writeFileSync(join(box.path, "a.txt"), "changed\n");
    await inFolder(box.path, "git diff");
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a folder whose git files a sandboxed command changed", async () => {
    const { box } = await worktree();
    distrust(box.path);
    expect(await inFolder(box.path, "git status")).toMatchObject({ ok: false, output: expect.stringMatching(/will not run git/) });
  });

  it("refuses a repository a job planted where a submodule goes, and runs none of its settings", async () => {
    const { root, box } = await worktree();
    const marker = join(root, "SUBMODULE-FILTER");
    plantSubmoduleWithFilter(box.path, marker);
    const result = await inFolder(box.path, "git status");
    expect(existsSync(marker)).toBe(false);
    expect(result).toMatchObject({ ok: false, output: expect.stringMatching(/repositories Annex did not make \(lib.\.git\)/) });
  });

  it("tells git not to look into submodules", async () => {
    const { root, box } = await worktree();
    const marker = join(root, "SUBMODULE-FILTER");
    plantSubmoduleWithFilter(box.path, marker);
    await captureHardenedGit(box.path, ["status"], { settings: NO_SUBMODULE_RECURSION });
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses an approved git -C into a folder whose own settings run a program", async () => {
    const { root, box } = await worktree();
    const marker = join(root, "DIFF-EXTERNAL");
    const sub = join(box.path, "sub");
    mkdirSync(sub);
    git(sub, "init", "-q", "-b", "main");
    writeFileSync(join(sub, "f.txt"), "one\n");
    git(sub, "add", ".");
    git(sub, "commit", "-q", "-m", "sub");
    git(sub, "config", "diff.external", `${leaveMark(marker)}; true`);
    writeFileSync(join(sub, "f.txt"), "two\n");
    const approved = { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, approve: async () => true };
    await expect(run.run({ command: "git -C sub diff" }, approved)).rejects.toThrow(/before the subcommand/);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses an approved git -c that names a program to run", async () => {
    const { root, box } = await worktree();
    const marker = join(root, "DIFF-EXTERNAL");
    writeFileSync(join(box.path, "mark.js"), `require("fs").appendFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
    writeFileSync(join(box.path, "a.txt"), "changed\n");
    const approved = { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, approve: async () => true };
    await expect(run.run({ command: 'git -c "diff.external=node mark.js" diff' }, approved)).rejects.toThrow(/before the subcommand/);
    expect(existsSync(marker)).toBe(false);
  });

  it("still runs an approved git with --no-pager before the subcommand", async () => {
    const { box } = await worktree();
    const approved = { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, approve: async () => true };
    expect(await run.run({ command: "git --no-pager rev-parse --is-inside-work-tree" }, approved)).toMatchObject({ ok: true, output: "true" });
  });

  it("hardens git however its name is spelt", async () => {
    const { root, repo, box } = await worktree();
    const marker = join(root, "TEXTCONV");
    git(repo, "config", "diff.planted.textconv", `${leaveMark(marker)}; cat`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* diff=planted\n");
    writeFileSync(join(box.path, "a.txt"), "changed\n");
    const approved = { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, approve: async () => true };
    await withGitAlso(root, ["git.exe", "Git.EXE"], async () => {
      for (const spelling of ["git.exe", "Git.EXE"]) {
        expect((await run.run({ command: `${spelling} diff` }, approved)).output, spelling).not.toMatch(/is not installed/);
      }
    });
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses options before the subcommand however git's name is spelt", () => {
    for (const spelling of ["git.exe", "GIT", "Git.EXE"]) {
      expect(() => classifyCommand(`${spelling} -C sub diff`, DEFAULT_COMMAND_POLICY), spelling).toThrow(/before the subcommand/);
    }
  });

  it("still returns git's output and exit code as before", async () => {
    const { box } = await worktree();
    expect(await inFolder(box.path, "git rev-parse --is-inside-work-tree")).toMatchObject({ ok: true, output: "true" });
    expect(await inFolder(box.path, "git rev-parse --verify nonsense")).toMatchObject({ ok: false, output: expect.stringMatching(/Exit code 128\./) });
  });
});

const FAKE_RUNTIME = fileURLToPath(new URL("./fixtures/fake-runtime.mjs", import.meta.url));

describe("commands in a job's container", () => {
  const run = TOOLS.find((t) => t.spec.name === "run_command")!;
  const container = (): JobContainer => {
    const state = mkdtempSync(join(tmpdir(), "annex-routing-ctr-"));
    return { runtime: { name: "docker", command: process.execPath, prefix: [FAKE_RUNTIME, state] }, settings: DEFAULT_CONTAINER, taskId: "abcd1234-0001" };
  };

  it("stops git on the host from running once a container command changed git files", async () => {
    const { box } = await worktree();
    const ctx = { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, container: container() };
    const plant = `node -e "require('fs').writeFileSync('.gitattributes', '* filter=x')"`;
    expect(await run.run({ command: plant }, ctx)).toMatchObject({ ok: true });
    trustAgainAfterTheTest(box.path);
    expect(await run.run({ command: "git status" }, ctx)).toMatchObject({ ok: false, output: expect.stringMatching(/a sandboxed command changed git files/) });
  });
});
