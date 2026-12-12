import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { distrustGitIn, trustGitAgain } from "../../src/git-hardening.js";
import { createSandbox, type Sandbox } from "../../src/sandbox.js";

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
export const posixPath = (path: string) => path.replace(/\\/g, "/");
export const leaveMark = (marker: string) => `node -e "require('fs').appendFileSync('${posixPath(marker)}', 'ran\\n')"`;

export function forgetDistrustAfterEachTest(): void {
  afterEach(() => {
    for (const folder of untrusted.splice(0)) trustGitAgain(folder);
  });
}

const untrusted: string[] = [];

export function trustAgainAfterTheTest(folder: string): void {
  untrusted.push(folder);
}

export function distrust(folder: string): void {
  distrustGitIn(folder, ["hooks/post-checkout"]);
  trustAgainAfterTheTest(folder);
}

export async function worktree(): Promise<{ root: string; repo: string; box: Sandbox }> {
  const root = mkdtempSync(join(tmpdir(), "annex-routing-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", "https://github.com/owner/name.git");
  return { root, repo, box: await createSandbox(repo, "abcd1234-0001", join(root, "boxes")) };
}
