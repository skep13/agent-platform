import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { peekDiff } from "../src/peek-diff.js";
import { distrust, forgetDistrustAfterEachTest, git, leaveMark, worktree } from "./fixtures/routing.js";

forgetDistrustAfterEachTest();

describe("peekDiff", () => {
  it("never runs a filter the repository's settings name", async () => {
    const { root, repo, box } = await worktree();
    const marker = join(root, "FILTER");
    git(repo, "config", "filter.planted.clean", `${leaveMark(marker)}; cat`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=planted\n");
    writeFileSync(join(box.path, "a.txt"), "changed\n");
    await peekDiff(box, "HEAD");
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a folder whose git files a sandboxed command changed", async () => {
    const { box } = await worktree();
    distrust(box.path);
    await expect(peekDiff(box, "HEAD")).rejects.toThrow(/will not run git/);
  });

  it("refuses a repository the job planted inside the working copy", async () => {
    const { box } = await worktree();
    const inner = join(box.path, "vendor");
    mkdirSync(inner);
    git(inner, "init", "-q", "-b", "main");
    await expect(peekDiff(box, "HEAD")).rejects.toThrow(/repositories Annex did not make/);
  });
});
