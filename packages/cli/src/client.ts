import type { EvalPlan, EvalSelection, EvalView } from "./eval-command.js";
import { RequestError, StreamLostError } from "./errors.js";
import { readSse } from "./sse.js";
import type { AllowedHostChange } from "./tunnel.js";
import type { AlertEntry, RunComparison, RunDetail, RunSummary, WatcherView } from "./runs-view.js";
import type { ActionEntry, PullRequestStatus, QueueSnapshot, ReviewComment, ReviewPreview, ChatEvent, ChatMessage, ChatSummary, CreatedToken, Project, ProjectSettings, Task, TaskDiff, TaskEventMessage, TaskSummary, TokenInfo, TokenList, PhoneCode, NetworkFix, NetworkStatus, Share, SharedItem, ShareReach, RepairedList, RunningCommand, StoredSecret } from "./types.js";
import type { RunningChoice, SecretSettings } from "./secret-args.js";

const REQUEST_TIMEOUT_MS = 30_000;
const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_PREFIX = /^[0-9a-f-]+$/;

export type FetchFn = typeof fetch;

export interface UploadBody {
  name: string;
  data: string;
}

export interface StartOptions {
  files?: UploadBody[];
  repo?: string;
  model?: string;
  skill?: "code";
  interactive?: boolean;
  review?: boolean;
  container?: boolean;
  tier?: "read-only" | "workspace-write" | "commands" | "ask";
  priority?: "low" | "normal" | "high";
  project?: string;
  browser?: BrowserAccess;
}

export interface BrowserAccess {
  sites: string[];
  local: string[];
}

const BAD_PORT = "bad port";

function causeText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = e.cause as { code?: string; message?: string } | undefined;
  return cause?.code ?? cause?.message ?? e.message;
}

class IdleLimit {
  private controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  expired = false;

  constructor(readonly seconds: number | undefined) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  touch(): void {
    if (this.seconds === undefined) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.expired = true;
      this.controller.abort();
    }, this.seconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}

export class Client {
  constructor(
    readonly server: string,
    private fetchFn: FetchFn = fetch,
    private token?: string,
  ) {}

  private authHeaders(): Record<string, string> {
    return this.token === undefined ? {} : { authorization: `Bearer ${this.token}` };
  }

  private unreachable(e: unknown): RequestError {
    if (e instanceof Error && e.name === "TimeoutError") {
      return new RequestError(`The server at ${this.server} did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds`);
    }
    if (causeText(e) === BAD_PORT) {
      return new RequestError(
        `Node refuses to connect to port ${new URL(this.server).port}, because fetch blocks it as an unsafe port. Run the core on another port (server.port in config.yaml) and point annex at it with --server or ANNEX_SERVER.`,
      );
    }
    return new RequestError(
      `Cannot reach the server at ${this.server} (${causeText(e)}). Is it running? Use --server or ANNEX_SERVER to point at another address.`,
    );
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    try {
      return await this.fetchFn(`${this.server}${path}`, {
        method,
        headers: { ...this.authHeaders(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      throw this.unreachable(e);
    }
  }

  private async refused(res: Response): Promise<RequestError> {
    const text = await res.text().catch(() => "");
    let message = "";
    try {
      message = (JSON.parse(text) as { error?: unknown }).error as string;
    } catch {
      message = "";
    }
    const detail = typeof message === "string" && message ? message : `HTTP ${res.status}`;
    const hint = res.status === 401 ? `. Give a token with --token or ANNEX_TOKEN, or run "annex token" on the machine that holds the owner token file` : "";
    return new RequestError(`The server at ${this.server} answered ${res.status}: ${detail}${hint}`, res.status);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.send(method, path, body);
    if (!res.ok) throw await this.refused(res);
    try {
      return (await res.json()) as T;
    } catch {
      throw new RequestError(`The server at ${this.server} did not answer like an Annex server (the reply was not JSON)`);
    }
  }

  // ---- chats (the same ones the desktop app shows)

  async chats(): Promise<ChatSummary[]> {
    return (await this.call<{ chats: ChatSummary[] }>("GET", "/api/chats")).chats;
  }

  createChat(options: { repo?: string; model?: string; mode?: "plan" | "build"; project?: string }): Promise<ChatSummary> {
    return this.call("POST", "/api/chats", options);
  }

  chat(id: string): Promise<{ chat: ChatSummary; messages: ChatMessage[]; since?: number }> {
    return this.call("GET", `/api/chats/${id}`);
  }

  /** `during`: when the agent is already working, it reads this before its next step instead of the core refusing it. */
  chatSend(id: string, text: string, during = false): Promise<unknown> {
    return this.call("POST", `/api/chats/${id}/messages`, { text, ...(during ? { during } : {}) });
  }

  chatAnswer(id: string, approvalId: string, decision: "once" | "always" | "deny"): Promise<unknown> {
    return this.call("POST", `/api/chats/${id}/approvals/${encodeURIComponent(approvalId)}`, { decision });
  }

  /** The other chat actions: stop, undo, apply, discard, compact, clear, mode, model, diff. */
  chatAction<T = Record<string, unknown>>(id: string, action: string, body?: unknown, method: "GET" | "POST" = "POST"): Promise<T> {
    return this.call(method, `/api/chats/${id}/${action}`, body);
  }

  /** Whether changed code is looked at again before the agent says it is done. Give `on` to change it. */
  async secondLook(on?: boolean): Promise<boolean> {
    return (await this.call<{ on: boolean }>(on === undefined ? "GET" : "PUT", "/api/second-look", on === undefined ? undefined : { on })).on;
  }

  /** What happens in a chat, after a number (0 for everything the server kept). Ends when the signal aborts or the stream closes. */
  async *chatEvents(id: string, since: number, signal: AbortSignal): AsyncGenerator<{ seq: number; event: ChatEvent }> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.server}/api/chats/${id}/events`, { headers: { ...this.authHeaders(), "last-event-id": String(since) }, signal });
    } catch (e) {
      if (signal.aborted) return;
      throw this.unreachable(e);
    }
    if (!res.ok) throw await this.refused(res);
    if (!res.body) throw new RequestError(`The server at ${this.server} sent no event stream`);
    try {
      for await (const m of readSse(res.body)) {
        if (m.event === "chat") yield { seq: Number(m.id ?? 0), event: JSON.parse(m.data) as ChatEvent };
      }
    } catch (e) {
      if (signal.aborted) return;
      throw new StreamLostError(`Lost the connection to the server at ${this.server} (${causeText(e)})`);
    }
  }

  planEval(selection: EvalSelection): Promise<EvalPlan> {
    return this.call("POST", "/api/evals", { ...selection, dryRun: true });
  }

  startEval(selection: EvalSelection): Promise<EvalView> {
    return this.call("POST", "/api/evals", selection);
  }

  eval(id: string): Promise<EvalView> {
    return this.call("GET", `/api/evals/${encodeURIComponent(id)}`);
  }

  stopEval(id: string): Promise<EvalView> {
    return this.call("POST", `/api/evals/${encodeURIComponent(id)}/stop`);
  }

  async tasks(project?: string): Promise<TaskSummary[]> {
    const query = project === undefined ? "" : `?project=${encodeURIComponent(project)}`;
    return (await this.call<{ tasks: TaskSummary[] }>("GET", `/api/tasks${query}`)).tasks;
  }

  async projects(): Promise<Project[]> {
    return (await this.call<{ projects: Project[] }>("GET", "/api/projects")).projects;
  }

  project(id: string): Promise<Project> {
    return this.call("GET", `/api/projects/${encodeURIComponent(id)}`);
  }

  createProject(settings: ProjectSettings): Promise<Project> {
    return this.call("POST", "/api/projects", settings);
  }

  updateProject(id: string, settings: ProjectSettings): Promise<Project> {
    return this.call("PATCH", `/api/projects/${encodeURIComponent(id)}`, settings);
  }

  removeProject(id: string): Promise<{ removed: string; memory: string }> {
    return this.call("DELETE", `/api/projects/${encodeURIComponent(id)}`);
  }

  grantProject(id: string, token: string): Promise<Project> {
    return this.call("POST", `/api/projects/${encodeURIComponent(id)}/tokens`, { name: token });
  }

  revokeProject(id: string, token: string): Promise<Project> {
    return this.call("DELETE", `/api/projects/${encodeURIComponent(id)}/tokens/${encodeURIComponent(token)}`);
  }

  task(id: string): Promise<Task> {
    return this.call("GET", `/api/tasks/${id}`);
  }

  start(prompt: string, options: StartOptions = {}): Promise<Task> {
    return this.call("POST", "/api/tasks", { prompt, ...options });
  }

  apply(id: string, options: { mode?: "merge" | "ff" | "patch"; target?: string } = {}): Promise<Task & { patch?: string }> {
    return this.call("POST", `/api/tasks/${id}/apply`, options);
  }

  pullRequest(id: string, options: { base?: string; title?: string; draft?: boolean }): Promise<Task> {
    return this.call<Task>("POST", `/api/tasks/${id}/pr`, options);
  }

  pullRequestStatus(id: string): Promise<PullRequestStatus> {
    return this.call<PullRequestStatus>("GET", `/api/tasks/${id}/pr`);
  }

  reviewComments(id: string): Promise<ReviewPreview> {
    return this.call<ReviewPreview>("GET", `/api/tasks/${id}/pr/comments`);
  }

  sendReviewComments(id: string, comments: Pick<ReviewComment, "id" | "hash">[]): Promise<{ task: Task; sent: number }> {
    return this.call<{ task: Task; sent: number }>("POST", `/api/tasks/${id}/pr/comments`, { comments: comments.map(({ id: commentId, hash }) => ({ id: commentId, hash })) });
  }

  async actions(id: string): Promise<ActionEntry[]> {
    return (await this.call<{ actions: ActionEntry[] }>("GET", `/api/tasks/${id}/actions`)).actions;
  }

  diff(id: string): Promise<TaskDiff> {
    return this.call("GET", `/api/tasks/${id}/diff`);
  }

  reject(id: string): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/reject`);
  }

  answerApproval(id: string, approvalId: string, decision: "once" | "always" | "deny"): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/approvals/${encodeURIComponent(approvalId)}`, { decision });
  }

  async repos(): Promise<{ name: string; path: string }[]> {
    return (await this.call<{ repos: { name: string; path: string }[] }>("GET", "/api/repos")).repos;
  }

  approve(id: string): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/approve`);
  }

  message(id: string, note: string, files: UploadBody[] = []): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/message`, { note, ...(files.length ? { files } : {}) });
  }

  cancel(id: string): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/cancel`);
  }

  queue(): Promise<QueueSnapshot> {
    return this.call("GET", "/api/queue");
  }

  stop(id: string): Promise<Task> {
    return this.call("POST", `/api/tasks/${id}/stop`);
  }

  async stopAll(): Promise<Task[]> {
    return (await this.call<{ stopped: Task[] }>("POST", "/api/stop")).stopped;
  }

  doctor(): Promise<{ checks: { name: string; ok: boolean | null; detail: string }[] }> {
    return this.call("GET", "/api/doctor");
  }

  runs(): Promise<{ runs: RunSummary[] }> {
    return this.call("GET", "/api/runs");
  }

  run(id: string): Promise<RunDetail> {
    return this.call("GET", `/api/runs/${encodeURIComponent(id)}`);
  }

  startRun(body: Record<string, unknown>): Promise<RunDetail> {
    return this.call("POST", "/api/runs", body);
  }

  trackRun(body: Record<string, unknown>): Promise<RunDetail> {
    return this.call("POST", "/api/runs/track", body);
  }

  runAction(id: string, action: "stop" | "restart"): Promise<RunDetail> {
    return this.call("POST", `/api/runs/${encodeURIComponent(id)}/${action}`);
  }

  compareRuns(ids: string[]): Promise<RunComparison> {
    return this.call("GET", `/api/runs/compare?ids=${ids.map(encodeURIComponent).join(",")}`);
  }

  watchers(): Promise<{ watchers: WatcherView[] }> {
    return this.call("GET", "/api/watchers");
  }

  checkWatcher(name: string): Promise<WatcherView> {
    return this.call("POST", `/api/watchers/${encodeURIComponent(name)}/check`);
  }

  alerts(): Promise<{ alerts: AlertEntry[] }> {
    return this.call("GET", "/api/alerts");
  }

  /** The agent's name from the server's brand.name. */
  async agentName(): Promise<string> {
    const name = (await this.call<{ name?: unknown }>("GET", "/api/info")).name;
    return typeof name === "string" && name.trim() ? name.trim() : "agent";
  }

  async authMode(): Promise<"token" | "off"> {
    return (await this.call<{ auth: "token" | "off" }>("GET", "/api/info")).auth;
  }

  allowHost(host: string): Promise<AllowedHostChange> {
    return this.call<AllowedHostChange>("POST", "/api/server/allowed-hosts", { host });
  }

  async holdsOwnerToken(): Promise<boolean> {
    const res = await this.send("GET", "/api/tokens");
    if (res.ok) return true;
    if (res.status === 403 || res.status === 409) return false;
    throw await this.refused(res);
  }

  tokens(): Promise<TokenList> {
    return this.call("GET", "/api/tokens");
  }

  createToken(name: string): Promise<CreatedToken> {
    return this.call("POST", "/api/tokens", { name });
  }

  async revokeToken(name: string): Promise<void> {
    await this.call<{ revoked: string }>("DELETE", `/api/tokens/${encodeURIComponent(name)}`);
  }

  secrets(): Promise<{ secrets: StoredSecret[]; canStore: boolean; problem: string | null; running?: RunningCommand[] }> {
    return this.call("GET", "/api/secrets");
  }

  async setSecret(name: string, settings: SecretSettings & RunningChoice & { value: string }): Promise<StoredSecret> {
    return (await this.call<{ secret: StoredSecret }>("PUT", `/api/secrets/${encodeURIComponent(name)}`, settings)).secret;
  }

  async removeSecret(name: string): Promise<void> {
    await this.call<{ ok: true }>("DELETE", `/api/secrets/${encodeURIComponent(name)}`);
  }

  repairStoreList(): Promise<RepairedList> {
    return this.call("POST", "/api/secret-stores/repair");
  }

  network(): Promise<NetworkStatus> {
    return this.call("GET", "/api/annex");
  }

  networkLink(token: string): Promise<NetworkStatus> {
    return this.call("POST", "/api/annex/link", { token });
  }

  networkUnlink(): Promise<{ ok: true }> {
    return this.call("POST", "/api/annex/unlink");
  }

  async networkFixes(): Promise<NetworkFix[]> {
    return (await this.call<{ handoffs: NetworkFix[] }>("GET", "/api/annex/handoffs")).handoffs;
  }

  networkFix<T = { ok: true }>(id: number, step: "run" | "report" | "decline", body?: object): Promise<T> {
    return this.call("POST", `/api/annex/handoffs/${id}/${step}`, body);
  }

  phoneCode(wanted: { name?: string; address?: string }): Promise<PhoneCode> {
    return this.call("POST", "/api/pairing", wanted);
  }

  shares(): Promise<{ shares: Share[]; reach: ShareReach }> {
    return this.call("GET", "/api/shares");
  }

  makeShare(item: SharedItem, days: number): Promise<{ share: Share; path: string; url: string; reach: ShareReach }> {
    return this.call("POST", "/api/shares", { ...item, days });
  }

  async revokeShare(id: string): Promise<void> {
    await this.call<{ ok: true }>("DELETE", `/api/shares/${encodeURIComponent(id)}`);
  }

  async resolveId(given: string): Promise<string> {
    const wanted = given.toLowerCase();
    if (FULL_ID.test(wanted)) return wanted;
    const matches = ID_PREFIX.test(wanted) ? (await this.tasks()).filter((t) => t.id.startsWith(wanted)) : [];
    if (matches.length === 1) return matches[0]!.id;
    if (matches.length === 0) throw new RequestError(`No task id starts with "${given}". Run "annex list" to see them.`);
    throw new RequestError(`"${given}" matches ${matches.length} tasks. Give more characters of the id.`);
  }

  async openEvents(signal: AbortSignal, idleSeconds?: number): Promise<AsyncGenerator<TaskEventMessage>> {
    const idle = new IdleLimit(idleSeconds);
    signal.addEventListener("abort", () => idle.stop(), { once: true });
    idle.touch();
    try {
      const res = await this.requestEvents(signal, idle);
      idle.touch();
      return this.taskMessages(res.body!, signal, idle);
    } catch (e) {
      idle.stop();
      throw e;
    }
  }

  private async requestEvents(signal: AbortSignal, idle: IdleLimit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.server}/api/events`, { headers: this.authHeaders(), signal: AbortSignal.any([signal, idle.signal]) });
    } catch (e) {
      if (idle.expired) throw this.idleExpired(idle);
      throw this.unreachable(e);
    }
    if (!res.ok) throw await this.refused(res);
    if (!res.body) throw new RequestError(`The server at ${this.server} sent no event stream`);
    return res;
  }

  private idleExpired(idle: IdleLimit): StreamLostError {
    return new StreamLostError(`Lost the connection to the server at ${this.server} (no data from the server for ${idle.seconds} seconds)`);
  }

  private async *taskMessages(body: ReadableStream<Uint8Array>, signal: AbortSignal, idle: IdleLimit): AsyncGenerator<TaskEventMessage> {
    try {
      idle.touch();
      for await (const message of readSse(body)) {
        idle.touch();
        if (message.event === "task") yield JSON.parse(message.data) as TaskEventMessage;
      }
    } catch (e) {
      if (idle.expired) throw this.idleExpired(idle);
      if (signal.aborted) return;
      throw new StreamLostError(`Lost the connection to the server at ${this.server} (${causeText(e)})`);
    } finally {
      idle.stop();
    }
  }
}
