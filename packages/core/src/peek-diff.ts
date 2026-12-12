import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hardenedGit } from "./git-hardening.js";
import type { DiffResult, Sandbox } from "./sandbox.js";

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const MAX_PATCH_CHARS = 200_000;
const COMMIT_SHA = /^[0-9a-f]{7,64}$/;

function gitWithIndex(cwd: string, args: string[], indexFile: string | null): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) };
  return new Promise((done, fail) => {
    execFile("git", hardenedGit(args), { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, env }, (error, stdout, stderr) => {
      if (error) fail(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim().slice(0, 300)}`));
      else done(stdout);
    });
  });
}

function cutPatch(patch: string): string {
  if (patch.length <= MAX_PATCH_CHARS) return patch;
  return `${patch.slice(0, MAX_PATCH_CHARS)}\n[patch cut: ${patch.length - MAX_PATCH_CHARS} more characters]`;
}

export async function peekDiff(sandbox: Sandbox, since = "HEAD"): Promise<DiffResult> {
  if (since !== "HEAD" && !COMMIT_SHA.test(since)) throw new Error("That is not a commit.");
  const realIndex = resolve(sandbox.path, (await gitWithIndex(sandbox.path, ["rev-parse", "--git-path", "index"], null)).trim());
  const scratch = mkdtempSync(join(tmpdir(), "annex-peek-"));
  const index = join(scratch, "index");
  try {
    if (existsSync(realIndex)) copyFileSync(realIndex, index);
    await gitWithIndex(sandbox.path, ["add", "-A"], index);
    const names = await gitWithIndex(sandbox.path, ["diff", "--cached", "--name-status", since], index);
    const patch = await gitWithIndex(sandbox.path, ["diff", "--cached", "--no-ext-diff", "--no-color", since], index);
    const files = names
      .split("\n")
      .map((line) => line.trim().replace(/\s+/, " "))
      .filter(Boolean);
    return { files, patch: cutPatch(patch) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
