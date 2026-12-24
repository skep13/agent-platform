import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { holdGitIn, NO_DIFF_PROGRAMS, runHardenedGit } from "./git-hardening.js";
import { pinnedTo, refuseRepositoriesAnnexDidNotMake, STAGE_CHANGES, type DiffResult, type Sandbox } from "./sandbox.js";

const MAX_PATCH_CHARS = 200_000;
const COMMIT_SHA = /^[0-9a-f]{7,64}$/;

function gitWithIndex(sandbox: Sandbox, args: string[], indexFile: string | null): Promise<string> {
  const env = { ...process.env, ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) };
  return runHardenedGit(sandbox.path, args, { env, pinned: pinnedTo(sandbox) });
}

function cutPatch(patch: string): string {
  if (patch.length <= MAX_PATCH_CHARS) return patch;
  return `${patch.slice(0, MAX_PATCH_CHARS)}\n[patch cut: ${patch.length - MAX_PATCH_CHARS} more characters]`;
}

export async function peekDiff(sandbox: Sandbox, since = "HEAD"): Promise<DiffResult> {
  if (since !== "HEAD" && !COMMIT_SHA.test(since)) throw new Error("That is not a commit.");
  return holdGitIn(sandbox.path, () => peekHeld(sandbox, since));
}

async function peekHeld(sandbox: Sandbox, since: string): Promise<DiffResult> {
  await refuseRepositoriesAnnexDidNotMake(sandbox);
  const realIndex = resolve(sandbox.path, (await gitWithIndex(sandbox, ["rev-parse", "--git-path", "index"], null)).trim());
  const scratch = mkdtempSync(join(tmpdir(), "annex-peek-"));
  const index = join(scratch, "index");
  try {
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, index);
      // git looks twice at files changed around the time its index was written, so the copy keeps that time.
      const { atime, mtime } = statSync(realIndex);
      utimesSync(index, atime, mtime);
    }
    await gitWithIndex(sandbox, STAGE_CHANGES, index);
    const names = await gitWithIndex(sandbox, ["diff", ...NO_DIFF_PROGRAMS, "--cached", "--name-status", since], index);
    const patch = await gitWithIndex(sandbox, ["diff", ...NO_DIFF_PROGRAMS, "--cached", "--no-color", since], index);
    const files = names
      .split("\n")
      .map((line) => line.trim().replace(/\s+/, " "))
      .filter(Boolean);
    return { files, patch: cutPatch(patch) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
