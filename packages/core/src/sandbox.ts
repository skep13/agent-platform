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
export async function diffSandbox(sandbox: Sandbox, signal?: AbortSignal, since = "HEAD"): Promise<DiffResult> {
  if (since !== "HEAD" && !/^[0-9a-f]{7,40}$/.test(since)) throw new Error("That is not a commit.");
  await git(sandbox.path, ["add", "-A"], signal);
  const names = await git(sandbox.path, ["diff", "--cached", "--name-status", since], signal);
  let patch = await git(sandbox.path, ["diff", "--cached", "--no-color", since], signal);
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

/** Who the agent is in git. Set once at start from config `identity`. */
let agent: { name: string; email: string } = { name: "Annex", email: "annex@localhost" };

export function setAgentIdentity(id: { name: string; email: string }): void {
  agent = { ...id };
}

export function coAuthorLine(): string {
  return `Co-Authored-By: ${agent.name} <${agent.email}>`;
}

/** The owner's own git name and email in this repository, if set. */
async function ownerIdentity(repo: string): Promise<{ name: string; email: string } | null> {
  const name = (await git(repo, ["config", "user.name"]).catch(() => "")).trim();
  const email = (await git(repo, ["config", "user.email"]).catch(() => "")).trim();
  return name && email ? { name, email } : null;
}

/** Commits what the job changed on its branch. Returns false when there is nothing to commit. */
export async function commitSandbox(sandbox: Sandbox, message: string, signal?: AbortSignal): Promise<boolean> {
  await git(sandbox.path, ["add", "-A"], signal);
  const staged = await git(sandbox.path, ["diff", "--cached", "--name-only"], signal);
  if (!staged.trim()) return false;
  await git(sandbox.path, ["-c", `user.name=${agent.name}`, "-c", `user.email=${agent.email}`, "commit", "-q", "-m", message], signal);
  return true;
}

/**
 * Brings the job's branch into the owner's current branch with a merge commit, then removes the
 * worktree. Refuses when the checkout has uncommitted changes, so nothing of the owner's is mixed in.
 */
export async function applySandbox(sandbox: Sandbox, message: string, signal?: AbortSignal): Promise<{ merged: boolean }> {
  const dirty = (await git(sandbox.repo, ["status", "--porcelain", "--untracked-files=no"], signal)).trim();
  if (dirty) throw new Error("Your checkout has uncommitted changes. Commit or stash them, then apply again.");
  await commitSandbox(sandbox, message, signal);
  // Work may already be committed on the branch (a checkpoint), so count commits, not staged files.
  const ahead = Number((await git(sandbox.repo, ["rev-list", "--count", `HEAD..${sandbox.branch}`], signal)).trim());
  if (!ahead) {
    await removeSandbox(sandbox);
    return { merged: false };
  }
  try {
    // The merge is the owner's, with the agent as co-author; without an owner identity it is the agent's own.
    const owner = await ownerIdentity(sandbox.repo);
    const who = owner ?? agent;
    const text = owner ? `${message}\n\n${coAuthorLine()}` : message;
    await git(sandbox.repo, ["-c", `user.name=${who.name}`, "-c", `user.email=${who.email}`, "merge", "--no-ff", "-m", text, sandbox.branch], signal);
  } catch (e) {
    await git(sandbox.repo, ["merge", "--abort"]).catch(() => undefined);
    throw new Error(`The branch ${sandbox.branch} does not merge cleanly. It is kept; merge it by hand. (${e instanceof Error ? e.message : String(e)})`);
  }
  await removeSandbox(sandbox);
  return { merged: true };
}

/** The commit the worktree is at. */
export async function headSha(sandbox: Sandbox, signal?: AbortSignal): Promise<string> {
  return (await git(sandbox.path, ["rev-parse", "HEAD"], signal)).trim();
}

/** Puts the worktree back at an earlier commit of its own branch, dropping later changes. */
export async function resetSandbox(sandbox: Sandbox, sha: string, signal?: AbortSignal): Promise<void> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error("That is not a commit.");
  await git(sandbox.path, ["reset", "--hard", "-q", sha], signal);
  await git(sandbox.path, ["clean", "-fdq"], signal);
}

/** The top folder of the repository that holds a directory, or null when it is not in one. */
export async function repoRoot(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  return (await git(dir, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() || null;
}

/** Re-opens a working copy made earlier, if its folder and branch are both still there. */
export async function reopenSandbox(repo: string, path: string, branch: string): Promise<Sandbox | null> {
  if (!existsSync(path)) return null;
  const ok = await git(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]).then(() => true, () => false);
  return ok ? { path, branch, repo } : null;
}
