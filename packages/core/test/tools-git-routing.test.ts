import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_POLICY, TOOLS } from "../src/tools.js";
import { distrust, forgetDistrustAfterEachTest, git, leaveMark, worktree } from "./fixtures/routing.js";

forgetDistrustAfterEachTest();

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

  it("still returns git's output and exit code as before", async () => {
    const { box } = await worktree();
    expect(await inFolder(box.path, "git rev-parse --is-inside-work-tree")).toMatchObject({ ok: true, output: "true" });
    expect(await inFolder(box.path, "git rev-parse --verify nonsense")).toMatchObject({ ok: false, output: expect.stringMatching(/Exit code 128\./) });
  });
});
