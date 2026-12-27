import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { assertGitTrusted, findGitFolders, GitDidNotAnswer, holdGitIn, NO_DIFF_PROGRAMS, runHardenedGit, UntrustedGitError, type PinnedGitDir } from "./git-hardening.js";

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
  gitDir?: string;
  base?: string;
}

export interface DiffResult {
  /** Files changed, as "M path", "A path" or "D path". */
  files: string[];
  patch: string;
}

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

function git(cwd: string, args: string[], signal?: AbortSignal, pinned?: PinnedGitDir, writes?: string[]): Promise<string> {
  return runHardenedGit(cwd, args, { signal, pinned, writes });
}

export const pinnedTo = (sandbox: Sandbox): PinnedGitDir | undefined => (sandbox.gitDir ? { gitDir: sandbox.gitDir, workTree: sandbox.path } : undefined);
export const inSandbox = (sandbox: Sandbox, args: string[], signal?: AbortSignal): Promise<string> => git(sandbox.path, args, signal, pinnedTo(sandbox));
const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";
const folderKey = (path: string): string => {
  const full = existsSync(path) ? realpathSync.native(path) : resolve(path);
  return NAMES_IGNORE_CASE ? full.toLowerCase() : full;
};
const sameFolder = (a: string, b: string): boolean => folderKey(a) === folderKey(b);

async function worktreeGitDir(repo: string, path: string, signal?: AbortSignal): Promise<string> {
  const common = (await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal)).trim();
  const admin = join(common, "worktrees");
  const found = existsSync(admin)
    ? readdirSync(admin).find((name) => {
        const pointer = join(admin, name, "gitdir");
        return existsSync(pointer) && sameFolder(dirname(readFileSync(pointer, "utf8").trim()), path);
      })
    : undefined;
  if (!found) throw new Error(`The repository ${repo} has no record of the working copy ${path}.`);
  return join(admin, found);
}

const GITLINK_MODE = "160000";

const COMMIT_ID = /\b[0-9a-f]{40,64}\b/;

async function submoduleEntries(sandbox: Sandbox, args: string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const listing = await inSandbox(sandbox, args, signal);
  const entries = listing.split("\0").filter((line) => line.startsWith(`${GITLINK_MODE} `));
  return new Map(entries.map((line) => [line.slice(line.indexOf("\t") + 1), COMMIT_ID.exec(line.slice(0, line.indexOf("\t")))?.[0] ?? ""]));
}

function repositoriesInside(folder: string): string[] {
  const found = findGitFolders(folder);
  if (!found) throw new UntrustedGitError(`Annex will not run git in ${folder}: it holds too many files or folders to check for repositories inside it.`);
  const ownGitFile = join(folder, ".git");
  return found.filter((path) => path !== ownGitFile).map((path) => relative(folder, path));
}

const strangersFound = (folder: string, strangers: string[]): UntrustedGitError =>
  new UntrustedGitError(`Annex will not run git in ${folder}: it holds repositories Annex did not make (${strangers.slice(0, 5).join(", ")}). Remove them, then try again.`);

export function refuseRepositoriesInside(folder: string): void {
  const strangers = repositoriesInside(folder);
  if (strangers.length) throw strangersFound(folder, strangers);
}

export async function refuseRepositoriesAnnexDidNotMake(sandbox: Sandbox, signal?: AbortSignal): Promise<void> {
  const embedded = repositoriesInside(sandbox.path);
  const started = sandbox.base ? await submoduleEntries(sandbox, ["ls-tree", "-r", "-z", sandbox.base], signal) : new Map<string, string>();
  const added = [...(await submoduleEntries(sandbox, ["ls-files", "--stage", "-z"], signal))].filter(([path, commit]) => started.get(path) !== commit).map(([path]) => path);
  const strangers = [...embedded, ...added];
  if (strangers.length) throw strangersFound(sandbox.path, strangers);
}

/** The last thing queued for each repository. Git's worktree commands fail when two run in one repository at once. */
const repoTurns = new Map<string, Promise<unknown>>();

async function takeTurnIn<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const key = folderKey(repo);
  const turn = (repoTurns.get(key) ?? Promise.resolve()).then(work, work);
  const settled = turn.catch(() => undefined);
  repoTurns.set(key, settled);
  try {
    return await turn;
  } finally {
    if (repoTurns.get(key) === settled) repoTurns.delete(key);
  }
}

/** A short branch-safe id: letters and digits from the task id. */
const slug = (id: string) => id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "job";

/** A new id for a chat's working copy: a copy's name keeps 12 characters of it, so all that tells two apart has to fit in them. */
export const newChatCopyId = (): string => `chat${randomBytes(4).toString("hex")}`;

function assertReachable(repo: string): void {
  try {
    statSync(repo);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new Error(`The account the core runs as may not open the workspace "${repo}". A core from annex install --system cannot see your home folder: put the repository in its shared folder and point tasks.workspace there (docs/SERVICE.md).`);
    }
    throw new Error(`The workspace "${repo}" does not exist.`);
  }
}

/** Makes the worktree for a job. The repository must be a git repository with at least one commit. */
export async function createSandbox(repo: string, taskId: string, sandboxesDir: string, signal?: AbortSignal, from?: string): Promise<Sandbox> {
  assertReachable(repo);
  assertGitTrusted(repo);
  const top = resolve((await git(repo, ["rev-parse", "--show-toplevel"], signal).catch((e: unknown) => {
    if (e instanceof GitDidNotAnswer) throw new Error(`Git could not look at the workspace "${repo}": ${e.message}`);
    throw new Error(`The workspace "${repo}" is not a git repository.`);
  })).trim());
  if (from !== undefined && !COMMIT_SHA.test(from)) throw new Error("That is not a commit.");
  const base = from ?? (await git(top, ["rev-parse", "--verify", "HEAD"], signal).catch(() => {
    throw new Error(`The workspace "${repo}" has no commits yet, so a job has nothing to start from.`);
  })).trim();
  mkdirSync(sandboxesDir, { recursive: true });
  const name = slug(taskId);
  const path = join(sandboxesDir, name);
  const branch = `annex/${name}`;
  const gitDir = await takeTurnIn(top, async () => {
    await git(top, ["worktree", "add", "--no-checkout", "-b", branch, path, base], signal, undefined, [sandboxesDir]);
    return worktreeGitDir(top, path, signal);
  });
  const sandbox = { path, branch, repo: top, gitDir, base };
  await inSandbox(sandbox, ["reset", "--hard", "-q", "HEAD"], signal);
  return sandbox;
}

/**
 * Stages what the job changed, leaving out the compiled files Python writes when tests run. In a project
 * without a .gitignore they would show as changes, and two jobs could not both be applied.
 */
export const STAGE_CHANGES = ["add", "-A", "--", ".", ":(exclude,glob)**/__pycache__/**"];

/** Everything the job changed against where it started, including new files. Does not commit. */
export function diffSandbox(sandbox: Sandbox, signal?: AbortSignal, since = "HEAD"): Promise<DiffResult> {
  if (since !== "HEAD" && !COMMIT_SHA.test(since)) return Promise.reject(new Error("That is not a commit."));
  return holdGitIn(sandbox.path, () => diffHeld(sandbox, since, signal));
}

async function diffHeld(sandbox: Sandbox, since: string, signal?: AbortSignal): Promise<DiffResult> {
  await refuseRepositoriesAnnexDidNotMake(sandbox, signal);
  const from = (await inSandbox(sandbox, ["rev-parse", "--verify", "--quiet", `${since}^{commit}`], signal)).trim();
  await inSandbox(sandbox, STAGE_CHANGES, signal);
  const names = await inSandbox(sandbox, ["diff", ...NO_DIFF_PROGRAMS, "--cached", "--name-status", from, "--"], signal);
  let patch = await inSandbox(sandbox, ["diff", ...NO_DIFF_PROGRAMS, "--cached", "--no-color", from, "--"], signal);
  if (patch.length > MAX_PATCH_CHARS) patch = `${patch.slice(0, MAX_PATCH_CHARS)}\n[patch cut: ${patch.length - MAX_PATCH_CHARS} more characters]`;
  const files = names
    .split("\n")
    .map((l) => l.trim().replace(/\s+/, " "))
    .filter(Boolean);
  return { files, patch };
}

/** Removes the worktree and its branch. The owner's checkout is not touched. */
export function removeSandbox(sandbox: Sandbox): Promise<void> {
  return takeTurnIn(sandbox.repo, () => removeHeld(sandbox));
}

async function removeHeld(sandbox: Sandbox): Promise<void> {
  await git(sandbox.repo, ["worktree", "remove", "--force", sandbox.path], undefined, undefined, [dirname(sandbox.path)]).catch(() => undefined);
  await git(sandbox.repo, ["branch", "-D", sandbox.branch]).catch(() => undefined);
}

/** Commits what the job changed on its branch. Returns false when there is nothing to commit. */
export async function commitsSince(sandbox: Sandbox, base: string, signal?: AbortSignal): Promise<number> {
  return Number((await inSandbox(sandbox, ["rev-list", "--count", `${base}..HEAD`], signal)).trim());
}

export function commitSandbox(sandbox: Sandbox, message: string, signal?: AbortSignal): Promise<boolean> {
  return holdGitIn(sandbox.path, () => commitHeld(sandbox, message, signal));
}

async function commitHeld(sandbox: Sandbox, message: string, signal?: AbortSignal): Promise<boolean> {
  await refuseRepositoriesAnnexDidNotMake(sandbox, signal);
  await inSandbox(sandbox, STAGE_CHANGES, signal);
  const staged = await inSandbox(sandbox, ["diff", ...NO_DIFF_PROGRAMS, "--cached", "--name-only"], signal);
  if (!staged.trim()) return false;
  await inSandbox(sandbox, ["-c", "user.name=Annex", "-c", "user.email=annex@localhost", "commit", "-q", "-m", message], signal);
  return true;
}

/**
 * Brings the job's branch into the owner's current branch with a merge commit, then removes the
 * worktree. Refuses when the checkout has uncommitted changes, so nothing of the owner's is mixed in.
 */
export function applySandbox(sandbox: Sandbox, message: string, signal?: AbortSignal, options: ApplyOptions = {}): Promise<ApplyResult> {
  return takeTurnIn(sandbox.repo, () => applyHeld(sandbox, message, signal, options));
}

async function applyHeld(sandbox: Sandbox, message: string, signal: AbortSignal | undefined, options: ApplyOptions): Promise<ApplyResult> {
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
    await removeHeld(sandbox);
    return { merged: false, mode, target };
  }
  if (mode === "ff") await fastForward(sandbox, target, checkout !== null, signal);
  else if (checkout !== null) await mergeIn(sandbox.repo, sandbox.branch, message, signal);
  else await mergeElsewhere(sandbox, target, message, signal);
  await removeHeld(sandbox);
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
  const own = mkdtempSync(join(tmpdir(), "annex-apply-"));
  const scratch = join(own, "work");
  try {
    await git(sandbox.repo, ["worktree", "add", "--quiet", scratch, target], signal, undefined, [own]);
    await mergeIn(scratch, sandbox.branch, message, signal);
  } finally {
    await git(sandbox.repo, ["worktree", "remove", "--force", scratch], undefined, undefined, [own]).catch(() => undefined);
    rmSync(own, { recursive: true, force: true });
  }
}

/** Git's hash of every file in the worktree as it is now, new ones included. Equal only when all of them are. */
export function treeOf(sandbox: Sandbox): Promise<string> {
  return holdGitIn(sandbox.path, async () => {
    await refuseRepositoriesAnnexDidNotMake(sandbox);
    await inSandbox(sandbox, STAGE_CHANGES);
    return (await inSandbox(sandbox, ["write-tree"])).trim();
  });
}

/** A commit of the worktree as it is now, without moving its branch. Its own HEAD when nothing has changed. */
export async function snapshotOf(sandbox: Sandbox, alsoFrom?: string): Promise<string> {
  const tree = await treeOf(sandbox);
  const head = await headSha(sandbox);
  if (alsoFrom === undefined && tree === (await inSandbox(sandbox, ["rev-parse", "HEAD^{tree}"])).trim()) return head;
  return (await inSandbox(sandbox, [...ANNEX_COMMITTER, "commit-tree", tree, "-p", head, ...(alsoFrom === undefined || alsoFrom === head ? [] : ["-p", alsoFrom]), "-m", "Annex: work so far"])).trim();
}

/**
 * Brings what another copy did since `since` into this one, on top of what is there, uncommitted. All or nothing:
 * with a conflict nothing here changes. Gives the files that changed.
 */
export async function takeWork(into: Sandbox, from: Sandbox, since: string): Promise<string[]> {
  if (!COMMIT_SHA.test(since)) throw new Error("That is not a commit.");
  // With `since` as a second parent, git takes only what the other copy did after it.
  const mine = await snapshotOf(into, since);
  const merged = await takeTurnIn(into.repo, async () => {
    const own = mkdtempSync(join(tmpdir(), "annex-take-"));
    const scratch = join(own, "work");
    try {
      await git(into.repo, ["worktree", "add", "--quiet", "--detach", scratch, mine], undefined, undefined, [own]);
      await mergeIn(scratch, from.branch, "Annex: take work");
      return (await git(scratch, ["rev-parse", "HEAD"])).trim();
    } finally {
      await git(into.repo, ["worktree", "remove", "--force", scratch], undefined, undefined, [own]).catch(() => undefined);
      rmSync(own, { recursive: true, force: true });
    }
  });
  return holdGitIn(into.path, async () => {
    const files = (await inSandbox(into, ["diff", ...NO_DIFF_PROGRAMS, "--name-status", mine, merged, "--"])).split("\n").map((l) => l.trim().replace(/\s+/, " ")).filter(Boolean);
    // Refuses, and changes nothing, when a file here was changed since the look at it above.
    if (files.length) await inSandbox(into, ["read-tree", "-m", "-u", mine, merged]);
    return files;
  });
}

/** The commit the worktree is at. */
export async function headSha(sandbox: Sandbox, signal?: AbortSignal): Promise<string> {
  return (await inSandbox(sandbox, ["rev-parse", "HEAD"], signal)).trim();
}

/** Puts the worktree back at an earlier commit of its own branch, dropping later changes. */
export async function resetSandbox(sandbox: Sandbox, sha: string, signal?: AbortSignal): Promise<void> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error("That is not a commit.");
  await inSandbox(sandbox, ["reset", "--hard", "-q", sha], signal);
  await inSandbox(sandbox, ["clean", "-fdq"], signal);
}

/** The top folder of the repository that holds a directory, or null when it is not in one. */
export async function repoRoot(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  assertGitTrusted(dir);
  const top = (await git(dir, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
  return top ? resolve(top) : null;
}

/** Re-opens a working copy made earlier, if its folder and branch are both still there. */
export async function reopenSandbox(repo: string, path: string, branch: string): Promise<Sandbox | null> {
  if (!existsSync(path)) return null;
  const ok = await git(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]).then(() => true, () => false);
  if (!ok) return null;
  const gitDir = await worktreeGitDir(repo, path).catch(() => null);
  if (!gitDir) return null;
  const base = (await git(repo, ["merge-base", `refs/heads/${branch}`, "HEAD"]).catch(() => "")).trim();
  return { path, branch, repo, gitDir, ...(base ? { base } : {}) };
}
