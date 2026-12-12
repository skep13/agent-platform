import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONTAINER, runArgs, type JobContainer } from "../src/containers.js";
import { commitSandbox, createSandbox, diffSandbox, type Sandbox } from "../src/sandbox.js";
import { peekDiff } from "../src/peek-diff.js";
import { DEFAULT_GITHUB, pushBranch } from "../src/github.js";
import { DEFAULT_COMMAND_POLICY, TOOLS } from "../src/tools.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const posixPath = (path: string) => path.replace(/\\/g, "/");

async function worktree(): Promise<{ root: string; box: Sandbox }> {
  const root = mkdtempSync(join(tmpdir(), "annex-escape-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  git(repo, "remote", "add", "origin", remote);
  return { root, box: await createSandbox(repo, "abcd1234-0000", join(root, "boxes")) };
}

function plantGitdir(box: Sandbox, marker: string): void {
  const evil = join(box.path, "evil");
  mkdirSync(join(evil, "objects"), { recursive: true });
  mkdirSync(join(evil, "refs", "heads"), { recursive: true });
  mkdirSync(join(evil, "hooks"), { recursive: true });
  const touch = `node -e "require('fs').appendFileSync('${posixPath(marker)}', 'ran\\n')"`;
  writeFileSync(join(evil, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(evil, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = "${touch.replace(/"/g, '\\"')}; false"\n[diff]\n\texternal = "${touch.replace(/"/g, '\\"')}; false"\n`);
  writeFileSync(join(evil, "hooks", "pre-commit"), `#!/bin/sh\n${touch}\n`);
  chmodSync(join(evil, "hooks", "pre-commit"), 0o755);
  rmSync(join(box.path, ".git"), { force: true });
  writeFileSync(join(box.path, ".git"), "gitdir: evil\n");
}

describe("a worktree whose .git a job rewrote", () => {
  it("runs none of its commands when the service runs git there", async () => {
    const { root, box } = await worktree();
    const marker = join(root, "RAN");
    plantGitdir(box, marker);
    writeFileSync(join(box.path, "a.txt"), "changed\n");
    await diffSandbox(box, undefined, "HEAD").catch(() => undefined);
    await peekDiff(box, "HEAD").catch(() => undefined);
    await commitSandbox(box, "x").catch(() => undefined);
    await pushBranch(box, DEFAULT_GITHUB, join(root, "remote.git"), "t").catch(() => undefined);
    const run = TOOLS.find((t) => t.spec.name === "run_command")!;
    for (const command of ["git status"]) await run.run({ command }, { root: box.path, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 });
    expect(existsSync(marker)).toBe(false);
  });
});

describe("the container's view of the worktree", () => {
  const job: JobContainer = { runtime: { name: "docker", command: "docker", prefix: [] }, settings: DEFAULT_CONTAINER, taskId: "0b0c8f2e" };

  it("mounts the worktree's .git read-only over the writable worktree", async () => {
    const { box } = await worktree();
    const args = runArgs(job, box.path, "n", ["ls"]);
    const mounts = args.filter((_, i) => args[i - 1] === "--mount");
    expect(mounts).toEqual([`type=bind,source=${box.path},target=/work`, `type=bind,source=${join(box.path, ".git")},target=/work/.git,readonly`]);
  });

  it("mounts only the folder when it has no .git", () => {
    const plain = mkdtempSync(join(tmpdir(), "annex-escape-plain-"));
    const args = runArgs(job, plain, "n", ["ls"]);
    expect(args.filter((a) => a.startsWith("type=bind"))).toEqual([`type=bind,source=${plain},target=/work`]);
  });
});
