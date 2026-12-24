import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { captureHardenedGit, inheritedGitConfigCount, UntrustedGitError, type PinnedGitDir } from "./git-hardening.js";
import { helperFolders, helperProgram, HELPER_LANGUAGE } from "./helpers.js";
import { commandsNeedShield, shield } from "./jail.js";
import { pinnedTo, type Sandbox } from "./sandbox.js";

export interface GitHubSettings {
  remote: string;
  repo: string | null;
  apiUrl: string;
  tokenEnv: string;
  gh: boolean;
}

export const DEFAULT_GITHUB: GitHubSettings = { remote: "origin", repo: null, apiUrl: "https://api.github.com", tokenEnv: "ANNEX_GITHUB_TOKEN", gh: true };

export const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/;
export const REMOTE_NAME = /^[\w.-]+$/;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

export type TokenSource = (settings: GitHubSettings) => Promise<string | null>;

export interface PullRequestRef {
  slug: string;
  number: number;
  url: string;
}

export interface CheckState {
  name: string;
  state: "passing" | "failing" | "pending" | "skipped";
  url: string | null;
}

export type CiSummary = "passing" | "failing" | "pending" | "none";

export interface PullRequestStatus {
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  head: string;
  ci: CiSummary;
  checks: CheckState[];
}

export interface ReviewComment {
  id: string;
  author: string;
  association: string;
  where: string | null;
  body: string;
  hash: string;
}

export interface ChosenComment {
  id: string;
  hash: string;
}

const WRITE_ACCESS = new Set(["OWNER", "COLLABORATOR"]);

export const COMMENT_HASH = /^[0-9a-f]{64}$/;

const hashOf = (comment: Omit<ReviewComment, "hash">): string =>
  createHash("sha256").update(JSON.stringify([comment.author, comment.where, comment.body])).digest("hex");

export const fromWriter = (comment: ReviewComment): boolean => WRITE_ACCESS.has(comment.association);

export const REVIEW_COMMENT_ID = /^(review|line|comment)-\d{1,20}$/;

export class GitHubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubError";
  }
}

export class GitRefusedError extends GitHubError {
  constructor(message: string) {
    super(message);
    this.name = "GitRefusedError";
  }
}

export class NotGitHubError extends GitHubError {
  constructor(host: string) {
    super(`The remote's host ${host} is not GitHub (github.com or the host of tasks.github.apiUrl), so the GitHub token is not sent there. Nothing was pushed.`);
    this.name = "NotGitHubError";
  }
}

const GITHUB_HOST = "github.com";

export function requireGitHubHost(remoteUrl: string, settings: GitHubSettings): void {
  if (!/^https:\/\//.test(remoteUrl)) return;
  const host = new URL(remoteUrl).host.toLowerCase();
  if (host === GITHUB_HOST || host === new URL(settings.apiUrl).host.toLowerCase()) return;
  throw new NotGitHubError(host);
}

export const NO_TOKEN =
  "No GitHub token: set the variable named by tasks.github.tokenEnv (ANNEX_GITHUB_TOKEN by default) or GITHUB_TOKEN for the service, or sign in with gh.";

const GH_TIMEOUT_MS = 10_000;
const PUSH_TIMEOUT_MS = 120_000;
const API_TIMEOUT_MS = 30_000;
const ERROR_CHARS = 300;
const PAGE_SIZE = 100;
const FAILED_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);
const SKIPPED_CONCLUSIONS = new Set(["skipped", "neutral"]);

const GH_TOKEN_ARGS = ["auth", "token"];

function ghStart(): { file: string; args: string[]; env: NodeJS.ProcessEnv; done(): void } {
  if (!commandsNeedShield()) return { file: "gh", args: GH_TOKEN_ARGS, env: { ...process.env, GH_PROMPT_DISABLED: "1" }, done: () => undefined };
  const signIn = join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "gh");
  const keyring = `/run/user/${process.getuid?.()}/bus`;
  const started = shield(helperProgram("gh"), GH_TOKEN_ARGS, null, { isHelper: true, hasNetwork: false, visible: [signIn, keyring] });
  return { ...started, env: { PATH: helperFolders().join(delimiter), LANG: HELPER_LANGUAGE, ...started.env, GH_CONFIG_DIR: signIn, GH_PROMPT_DISABLED: "1", DBUS_SESSION_BUS_ADDRESS: `unix:path=${keyring}` } };
}

async function ghToken(): Promise<string | null> {
  let start: ReturnType<typeof ghStart>;
  try {
    start = ghStart();
  } catch {
    return null;
  }
  const token = await new Promise<string | null>((resolve) => {
    execFile(start.file, start.args, { timeout: GH_TIMEOUT_MS, windowsHide: true, env: start.env }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
  });
  start.done();
  return token;
}

export const readToken: TokenSource = async (settings) => {
  const fromEnv = process.env[settings.tokenEnv]?.trim() || process.env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  return settings.gh ? ghToken() : null;
};

const hide = (text: string, token: string): string => (token ? text.split(token).join("***") : text);

export function slugOf(remoteUrl: string): string | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?[^/]+\/|ssh:\/\/(?:[^@/]+@)?[^/]+\/|[^@/:]+@[^:]+:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

const IS_HTTPS = /^https:\/\//;

function pushSignIn(remoteUrl: string, token: string, settings: GitHubSettings): [string, string][] {
  if (!IS_HTTPS.test(remoteUrl)) return [];
  requireGitHubHost(remoteUrl, settings);
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return [[`http.${new URL(remoteUrl).origin}/.extraheader`, `AUTHORIZATION: basic ${basic}`]];
}

export function pushEnv(remoteUrl: string, token: string, settings: GitHubSettings): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const [signIn] = pushSignIn(remoteUrl, token, settings);
  if (!signIn) return env;
  const inherited = inheritedGitConfigCount(env);
  return { ...env, GIT_CONFIG_COUNT: String(inherited + 1), [`GIT_CONFIG_KEY_${inherited}`]: signIn[0], [`GIT_CONFIG_VALUE_${inherited}`]: signIn[1] };
}

const NO_SSH_PUSH = "This remote is reached over ssh, and git does not get your ssh keys while a secret is stored. Give the remote its https address, or push the branch yourself.";

async function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv, token: string, pinned: PinnedGitDir | undefined, signal?: AbortSignal, signIn: [string, string][] = []): Promise<string> {
  const run = await captureHardenedGit(cwd, args, { env, signIn, pinned, signal, timeoutMs: PUSH_TIMEOUT_MS }).catch((e: unknown) => {
    if (e instanceof UntrustedGitError) throw new GitRefusedError(e.message);
    throw e;
  });
  if (run.error) throw new GitHubError(`git ${args[0]} failed: ${hide((run.stderr || run.error.message).trim(), token).slice(0, ERROR_CHARS)}`);
  return run.stdout.trim();
}

export async function remoteOf(sandbox: Sandbox, settings: GitHubSettings, signal?: AbortSignal): Promise<{ url: string; slug: string }> {
  const url = await runGit(sandbox.repo, ["remote", "get-url", settings.remote], process.env, "", undefined, signal).catch((e: unknown) => {
    if (e instanceof GitRefusedError) throw e;
    throw new GitHubError(`The repository has no remote called "${settings.remote}".`);
  });
  const slug = settings.repo ?? slugOf(url);
  if (!slug) throw new GitHubError(`Cannot tell the GitHub repository from the remote "${settings.remote}"; set tasks.github.repo to owner/name.`);
  return { url, slug };
}

export async function pushBranch(sandbox: Sandbox, settings: GitHubSettings, remoteUrl: string, token: string, signal?: AbortSignal): Promise<void> {
  if (commandsNeedShield() && !IS_HTTPS.test(remoteUrl)) throw new GitHubError(NO_SSH_PUSH);
  await runGit(sandbox.path, ["push", "--no-verify", "--porcelain", settings.remote, `HEAD:refs/heads/${sandbox.branch}`], pushEnv(remoteUrl, token, settings), token, pinnedTo(sandbox), signal, pushSignIn(remoteUrl, token, settings));
}

export class GitHubApi {
  constructor(
    private readonly settings: GitHubSettings,
    private readonly token: string,
  ) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.settings.apiUrl.replace(/\/+$/, "")}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "annex",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
    } catch (e) {
      throw new GitHubError(`GitHub could not be reached: ${hide(e instanceof Error ? e.message : String(e), this.token)}`);
    }
    const data = (await res.json().catch(() => ({}))) as { message?: string; errors?: { message?: string }[] };
    if (!res.ok) {
      const detail = [data.message, ...(data.errors ?? []).map((e) => e.message)].filter(Boolean).join("; ");
      throw new GitHubError(`GitHub said ${res.status} to ${method} ${path}${detail ? `: ${hide(detail, this.token).slice(0, ERROR_CHARS)}` : ""}`);
    }
    return data as T;
  }

  async defaultBranch(slug: string): Promise<string> {
    return (await this.call<{ default_branch: string }>("GET", `/repos/${slug}`)).default_branch;
  }

  async open(slug: string, pr: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<PullRequestRef> {
    const made = await this.call<{ number: number; html_url: string }>("POST", `/repos/${slug}/pulls`, pr);
    return { slug, number: made.number, url: made.html_url };
  }

  async status(ref: PullRequestRef): Promise<PullRequestStatus> {
    const pr = await this.call<{ number: number; html_url: string; state: "open" | "closed"; merged: boolean; draft?: boolean; head: { sha: string } }>("GET", `/repos/${ref.slug}/pulls/${ref.number}`);
    const sha = pr.head.sha;
    const runs = await this.call<{ check_runs: { name: string; status: string; conclusion: string | null; html_url?: string }[] }>("GET", `/repos/${ref.slug}/commits/${sha}/check-runs?per_page=${PAGE_SIZE}`);
    const combined = await this.call<{ statuses: { context: string; state: string; target_url?: string | null }[] }>("GET", `/repos/${ref.slug}/commits/${sha}/status`);
    const checks: CheckState[] = [
      ...runs.check_runs.map((r) => ({ name: r.name, state: checkRunState(r.status, r.conclusion), url: r.html_url ?? null })),
      ...combined.statuses.map((s) => ({ name: s.context, state: commitStatusState(s.state), url: s.target_url ?? null })),
    ];
    return { number: pr.number, url: pr.html_url, state: pr.merged ? "merged" : pr.state, draft: pr.draft === true, head: sha, ci: summarize(checks), checks };
  }

  async comments(ref: PullRequestRef): Promise<ReviewComment[]> {
    const base = `/repos/${ref.slug}`;
    type Written = { id: number; user: { login: string } | null; author_association?: string };
    const inline = await this.call<(Written & { path: string; line?: number | null; body: string })[]>("GET", `${base}/pulls/${ref.number}/comments?per_page=${PAGE_SIZE}`);
    const reviews = await this.call<(Written & { state: string; body: string | null })[]>("GET", `${base}/pulls/${ref.number}/reviews?per_page=${PAGE_SIZE}`);
    const thread = await this.call<(Written & { body: string })[]>("GET", `${base}/issues/${ref.number}/comments?per_page=${PAGE_SIZE}`);
    const by = (w: Written) => ({ author: w.user?.login ?? "someone", association: w.author_association ?? "NONE" });
    return [
      ...reviews.filter((r) => r.body?.trim()).map((r) => ({ id: `review-${r.id}`, ...by(r), where: null, body: r.body!.trim() })),
      ...inline.map((c) => ({ id: `line-${c.id}`, ...by(c), where: c.line ? `${c.path}:${c.line}` : c.path, body: c.body.trim() })),
      ...thread.map((c) => ({ id: `comment-${c.id}`, ...by(c), where: null, body: c.body.trim() })),
    ]
      .filter((c) => c.body)
      .map((c) => ({ ...c, hash: hashOf(c) }));
  }
}

export function checkRunState(status: string, conclusion: string | null): CheckState["state"] {
  if (status !== "completed") return "pending";
  if (conclusion && FAILED_CONCLUSIONS.has(conclusion)) return "failing";
  if (conclusion && SKIPPED_CONCLUSIONS.has(conclusion)) return "skipped";
  return "passing";
}

export function commitStatusState(state: string): CheckState["state"] {
  if (state === "success") return "passing";
  if (state === "pending") return "pending";
  return "failing";
}

export function summarize(checks: CheckState[]): CiSummary {
  if (checks.some((c) => c.state === "failing")) return "failing";
  if (checks.some((c) => c.state === "pending")) return "pending";
  return checks.some((c) => c.state === "passing") ? "passing" : "none";
}
