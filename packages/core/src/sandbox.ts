import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * A job's own copy of a repository: a git worktree on a new branch, so edits never touch the
 * owner's checkout. This keeps files apart, but it is not a security boundary: commands the
 * job runs still run as the service's user. Containers come later.
 */
export interface Sandbox {
  /** Absolute path of the worktree. */
  path: string;
  branch: string;
  /** The repository the worktree belongs to. */
  repo: string;
}

export interface DiffResult {
  /** Files changed, as "M path", "A path" or "D path". */
  files: string[];
  patch: string;
}

const GIT_TIMEOUT_MS = 60_000;
const MAX_PATCH_CHARS = 200_000;

function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, signal, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim().slice(0, 300)}`));
        else resolve(stdout);
      },
    );
  });
}

/** A short branch-safe id: letters and digits from the task id. */
const slug = (id: string) => id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "job";

/** Makes the worktree for a job. The repository must be a git repository with at least one commit. */
export async function createSandbox(repo: string, taskId: string, sandboxesDir: string, signal?: AbortSignal): Promise<Sandbox> {
  if (!existsSync(repo)) throw new Error(`The workspace "${repo}" does not exist.`);
  const top = (await git(repo, ["rev-parse", "--show-toplevel"], signal).catch(() => {
    throw new Error(`The workspace "${repo}" is not a git repository.`);
  })).trim();
  await git(top, ["rev-parse", "--verify", "HEAD"], signal).catch(() => {
    throw new Error(`The workspace "${repo}" has no commits yet, so a job has nothing to start from.`);
  });
  mkdirSync(sandboxesDir, { recursive: true });
  const name = slug(taskId);
  const path = join(sandboxesDir, name);
  const branch = `annex/${name}`;
  await git(top, ["worktree", "add", "-b", branch, path, "HEAD"], signal);
  return { path, branch, repo: top };
}

/** Everything the job changed against where it started, including new files. Does not commit. */
export async function diffSandbox(sandbox: Sandbox, signal?: AbortSignal): Promise<DiffResult> {
  await git(sandbox.path, ["add", "-A"], signal);
  const names = await git(sandbox.path, ["diff", "--cached", "--name-status", "HEAD"], signal);
  let patch = await git(sandbox.path, ["diff", "--cached", "--no-color", "HEAD"], signal);
  if (patch.length > MAX_PATCH_CHARS) patch = `${patch.slice(0, MAX_PATCH_CHARS)}\n[patch cut: ${patch.length - MAX_PATCH_CHARS} more characters]`;
  const files = names
    .split("\n")
    .map((l) => l.trim().replace(/\s+/, " "))
    .filter(Boolean);
  return { files, patch };
}

/** Removes the worktree and its branch. The owner's checkout is not touched. */
export async function removeSandbox(sandbox: Sandbox): Promise<void> {
  await git(sandbox.repo, ["worktree", "remove", "--force", sandbox.path]).catch(() => undefined);
  await git(sandbox.repo, ["branch", "-D", sandbox.branch]).catch(() => undefined);
}
