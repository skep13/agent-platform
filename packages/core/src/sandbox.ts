import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hardenedGit } from "./git-hardening.js";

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
  base?: string;
}

export interface DiffResult {
  /** Files changed, as "M path", "A path" or "D path". */
  files: string[];
  patch: string;
}

const GIT_TIMEOUT_MS = 60_000;
const MAX_PATCH_CHARS = 200_000;
const COMMIT_SHA = /^[0-9a-f]{7,64}$/;
const ANNEX_COMMITTER = ["-c", "user.name=Annex", "-c", "user.email=annex@localhost"];

export type ApplyMode = "merge" | "ff" | "patch";

export const APPLY_MODES: ApplyMode[] = ["merge", "ff", "patch"];

export interface ApplyOptions {
  mode?: ApplyMode;
  target?: string;
}

export interface ApplyResult {
  merged: boolean;
  mode: ApplyMode;
  target: string | null;
  patch?: string;
}

export class ApplyConflictError extends Error {
  constructor(
    message: string,
    readonly conflicts: string[],
  ) {
    super(message);
    this.name = "ApplyConflictError";
  }
}

function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      hardenedGit(args),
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
  const base = (await git(top, ["rev-parse", "HEAD"], signal)).trim();
  await git(top, ["worktree", "add", "-b", branch, path, base], signal);
  return { path, branch, repo: top, base };
}

/** Everything the job changed against where it started, including new files. Does not commit. */
export async function diffSandbox(sandbox: Sandbox, signal?: AbortSignal, since = "HEAD"): Promise<DiffResult> {
  if (since !== "HEAD" && !COMMIT_SHA.test(since)) throw new Error("That is not a commit.");
  await git(sandbox.path, ["add", "-A"], signal);
  const names = await git(sandbox.path, ["diff", "--cached", "--name-status", since], signal);
  let patch = await git(sandbox.path, ["diff", "--cached", "--no-ext-diff", "--no-color", since], signal);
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

/** Commits what the job changed on its branch. Returns false when there is nothing to commit. */
export async function commitsSince(sandbox: Sandbox, base: string, signal?: AbortSignal): Promise<number> {
  return Number((await git(sandbox.path, ["rev-list", "--count", `${base}..HEAD`], signal)).trim());
}

export async function commitSandbox(sandbox: Sandbox, message: string, signal?: AbortSignal): Promise<boolean> {
  await git(sandbox.path, ["add", "-A"], signal);
  const staged = await git(sandbox.path, ["diff", "--cached", "--name-only"], signal);
  if (!staged.trim()) return false;
  await git(sandbox.path, ["-c", "user.name=Annex", "-c", "user.email=annex@localhost", "commit", "-q", "-m", message], signal);
  return true;
}

/**
 * Brings the job's branch into the owner's current branch with a merge commit, then removes the
 * worktree. Refuses when the checkout has uncommitted changes, so nothing of the owner's is mixed in.
 */
export async function applySandbox(sandbox: Sandbox, message: string, signal?: AbortSignal, options: ApplyOptions = {}): Promise<ApplyResult> {
  const mode = options.mode ?? "merge";
  if (mode === "patch") {
    await commitSandbox(sandbox, message, signal);
    return { merged: false, mode, target: null, patch: await branchPatch(sandbox, signal) };
  }
  const current = await currentBranch(sandbox.repo, signal);
  const target = options.target ?? current;
  if (!target) throw new Error("Your checkout is not on a branch. Name the branch to apply to.");
  await requireBranch(sandbox.repo, target, signal);
  const checkout = target === current ? sandbox.repo : await checkoutOf(sandbox.repo, target, signal);
  if (checkout !== null && !samePath(checkout, sandbox.repo)) {
    throw new Error(`The branch ${target} is checked out in ${checkout}. Apply from there, or name another branch.`);
  }
  if (checkout !== null) await requireClean(sandbox.repo, signal);
  await commitSandbox(sandbox, message, signal);
  // Work may already be committed on the branch (a checkpoint), so count commits, not staged files.
  const ahead = Number((await git(sandbox.repo, ["rev-list", "--count", `${target}..${sandbox.branch}`], signal)).trim());
  if (!ahead) {
    await removeSandbox(sandbox);
    return { merged: false, mode, target };
  }
  if (mode === "ff") await fastForward(sandbox, target, checkout !== null, signal);
  else if (checkout !== null) await mergeIn(sandbox.repo, sandbox.branch, message, signal);
  else await mergeElsewhere(sandbox, target, message, signal);
  await removeSandbox(sandbox);
  return { merged: true, mode, target };
}

async function branchPatch(sandbox: Sandbox, signal?: AbortSignal): Promise<string> {
  const base = sandbox.base ?? (await git(sandbox.repo, ["merge-base", "HEAD", sandbox.branch], signal)).trim();
  return git(sandbox.repo, ["format-patch", "--stdout", "--no-color", `${base}..${sandbox.branch}`], signal);
}

async function currentBranch(repo: string, signal?: AbortSignal): Promise<string | null> {
  return (await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal).catch(() => "")).trim() || null;
}

async function requireBranch(repo: string, branch: string, signal?: AbortSignal): Promise<void> {
  const named = await git(repo, ["check-ref-format", "--branch", branch], signal).then(() => true, () => false);
  const exists = named && (await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], signal).then(() => true, () => false));
  if (!exists) throw new Error(`There is no branch called "${branch}" in ${repo}.`);
}

async function checkoutOf(repo: string, branch: string, signal?: AbortSignal): Promise<string | null> {
  const listing = await git(repo, ["worktree", "list", "--porcelain"], signal);
  for (const block of listing.split(/\n\s*\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (path && block.split("\n").includes(`branch refs/heads/${branch}`)) return path;
  }
  return null;
}

const samePath = (a: string, b: string) => resolve(a) === resolve(b);

async function requireClean(repo: string, signal?: AbortSignal): Promise<void> {
  const dirty = (await git(repo, ["status", "--porcelain", "--untracked-files=no"], signal)).trim();
  if (dirty) throw new Error("Your checkout has uncommitted changes. Commit or stash them, then apply again.");
}

async function fastForward(sandbox: Sandbox, target: string, checkedOut: boolean, signal?: AbortSignal): Promise<void> {
  const canForward = await git(sandbox.repo, ["merge-base", "--is-ancestor", target, sandbox.branch], signal).then(() => true, () => false);
  if (!canForward) {
    throw new Error(`${target} has moved on since the job started, so ${sandbox.branch} cannot fast-forward it. Apply with a merge, or as a patch.`);
  }
  if (checkedOut) {
    await git(sandbox.repo, ["merge", "--ff-only", "-q", sandbox.branch], signal);
    return;
  }
  const from = (await git(sandbox.repo, ["rev-parse", `refs/heads/${target}`], signal)).trim();
  const to = (await git(sandbox.repo, ["rev-parse", sandbox.branch], signal)).trim();
  await git(sandbox.repo, ["update-ref", `refs/heads/${target}`, to, from], signal);
}

async function mergeIn(checkout: string, branch: string, message: string, signal?: AbortSignal): Promise<void> {
  try {
    await git(checkout, [...ANNEX_COMMITTER, "merge", "--no-ff", "-m", message, branch], signal);
  } catch (e) {
    const conflicts = (await git(checkout, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ""))
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    await git(checkout, ["merge", "--abort"]).catch(() => undefined);
    const listed = conflicts.length ? ` Conflicts in: ${conflicts.join(", ")}.` : "";
    throw new ApplyConflictError(
      `The branch ${branch} does not merge cleanly. It is kept; merge it by hand.${listed} (${e instanceof Error ? e.message : String(e)})`,
      conflicts,
    );
  }
}

async function mergeElsewhere(sandbox: Sandbox, target: string, message: string, signal?: AbortSignal): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "annex-apply-"));
  try {
    await git(sandbox.repo, ["worktree", "add", "--quiet", scratch, target], signal);
    await mergeIn(scratch, sandbox.branch, message, signal);
  } finally {
    await git(sandbox.repo, ["worktree", "remove", "--force", scratch]).catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  }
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
