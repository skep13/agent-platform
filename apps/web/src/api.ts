import { learnLook } from "./look";
import { isPairingCode } from "./phone-lib";
import type { Preview } from "./preview-pane";

export type Skill = "answer" | "code" | "research" | "ops";
export type Role = "router" | "worker" | "overseer";
export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "done"
  | "approved"
  | "rejected"
  | "stopped"
  | "failed";

export interface UploadInfo {
  id: string;
  name: string;
  kind: "image" | "text";
  type: string;
  size: number;
}

export interface UploadBody {
  name: string;
  data: string;
}

export const UPLOAD_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.txt,.md,.log,.json,.csv,.pdf";

const BASE64_CHUNK = 0x8000;

export function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) binary += String.fromCharCode(...bytes.subarray(at, at + BASE64_CHUNK));
  return btoa(binary);
}

const MAX_UPLOAD_MB = 4;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

export async function uploadBodies(files: File[]): Promise<UploadBody[]> {
  const tooBig = files.find((file) => file.size > MAX_UPLOAD_BYTES);
  if (tooBig) throw new Error(`${tooBig.name} is over ${MAX_UPLOAD_MB} MB, the most one upload can be`);
  return Promise.all(files.map(async (file) => ({ name: file.name, data: base64Of(new Uint8Array(await file.arrayBuffer())) })));
}

export const uploadUrl = (taskId: string, uploadId: string) => `/api/tasks/${encodeURIComponent(taskId)}/uploads/${encodeURIComponent(uploadId)}`;

type BaseEvent =
  | { type: "created"; at: string; prompt: string; uploads?: UploadInfo[] }
  | { type: "routed"; at: string; skill: Skill; reason: string; by: string | null }
  | { type: "assigned"; at: string; role: "worker" | "overseer"; model: string }
  | { type: "output"; at: string; model: string; attempt: number; text: string }
  | { type: "review"; at: string; model: string; verdict: "approve" | "revise"; notes: string; unread?: true }
  | { type: "done"; at: string; result: string }
  | { type: "stopped"; at: string }
  | { type: "approved"; at: string }
  | { type: "rejected"; at: string }
  | { type: "message"; at: string; note: string; uploads?: UploadInfo[] }
  | { type: "failed"; at: string; error: string };

export type SubtaskEvent = Extract<BaseEvent, { type: "assigned" | "output" | "review" | "done" | "stopped" | "failed" }>;

export interface PlannedSubtask {
  id: string;
  title: string;
  instructions: string;
  dependsOn: string[];
  skill: Skill | null;
}

export type TaskEvent =
  | BaseEvent
  | { type: "plan"; at: string; by: string | null; split: boolean; reason: string; subtasks: PlannedSubtask[] }
  | { type: "subtask"; at: string; subtaskId: string; event: SubtaskEvent }
  | { type: "combine"; at: string; model: string | null; used: string[]; failed: string[]; note?: string }
  | { type: "sandbox"; at: string; repo: string; path: string; branch: string }
  | { type: "tool"; at: string; model: string; call: string; ok: boolean; output: string }
  | { type: "diff"; at: string; files: string[]; patch: string }
  | { type: "preview"; at: string; preview: Preview }
  | { type: "secret"; at: string; name: string; use: string }
  | { type: "browser"; at: string; phase: "page"; address: string; title: string }
  | { type: "browser"; at: string; phase: "closed"; reason: string; pages: number; bytes: number }
  | { type: "requeued"; at: string }
  | { type: "moved"; at: string; from: string; to: string; waitedSeconds: number }
  | { type: "pull_request"; at: string; repo: string; number: number; url: string; branch: string; base: string; updated: boolean }
  | { type: "review_comments"; at: string; ids: string[] }
  | { type: "approval"; at: string; id: string; command: string; reason: string; tier?: string }
  | { type: "approval_answer"; at: string; id: string; decision: "once" | "always" | "deny"; by?: string; note?: string }
  | { type: "applied"; at: string; branch: string; merged: boolean };

export type SubtaskStatus = "waiting" | "running" | "done" | "failed" | "stopped";

export interface SubtaskState {
  id: string;
  title: string;
  status: SubtaskStatus;
  model: string | null;
  result: string | null;
  error: string | null;
}

export function subtaskStates(events: TaskEvent[]): SubtaskState[] {
  const states = new Map<string, SubtaskState>();
  for (const e of events) {
    if (e.type === "plan") {
      for (const s of e.subtasks) {
        states.set(s.id, { id: s.id, title: s.title, status: "waiting", model: null, result: null, error: null });
      }
    }
    if (e.type !== "subtask") continue;
    const state = states.get(e.subtaskId);
    if (!state) continue;
    const inner = e.event;
    if (inner.type === "assigned" && inner.role === "worker") {
      state.status = "running";
      state.model = inner.model;
    } else if (inner.type === "done") {
      state.status = "done";
      state.result = inner.result;
    } else if (inner.type === "failed") {
      state.status = "failed";
      state.error = inner.error;
    } else if (inner.type === "stopped") {
      state.status = "stopped";
    }
  }
  return [...states.values()];
}

export interface TaskSummary {
  id: string;
  prompt: string;
  status: TaskStatus;
  skill: Skill | null;
  createdAt: string;
  updatedAt: string;
  result: string | null;
  queue?: { model: string | null; priority: "low" | "normal" | "high"; position: number | null; estimatedWaitSeconds: number | null };
}

export interface Task extends TaskSummary {
  events: TaskEvent[];
  workedLocalOnly?: true;
}

export type SharedItem = { task: string } | { preview: string };

/** A phone or program with access of its own. */
export interface Holder {
  name: string;
  createdAt: string;
}

export interface PhoneCode {
  name: string;
  address: string;
  code: string;
  expires: string;
  link: string;
  qr: string[];
}

export interface Share {
  id: string;
  of: SharedItem;
  title: string;
  created: string;
  expires: string;
}

export interface ShareReach {
  elsewhere: boolean;
  note: string;
}

export interface Model {
  id: string;
  provider: string;
  name: string;
  roles: Role[];
  skills: Skill[];
  score: number;
  scores: Partial<Record<Skill, number>>;
  online: boolean;
  /** How much of a chat it is given at once. This and `thinks` are missing on older cores. */
  contextTokens?: number;
  /** Whether its replies held reasoning. Missing until it has answered. */
  thinks?: boolean;
  usage?: { enabled: boolean; reason: string | null };
}

export interface ProviderStatus {
  id: string;
  baseUrl: string;
  online: boolean;
  error?: string;
  models: number;
  route?: string;
}

export type Slots = Record<Role, string | null>;

export interface Info {
  name: string;
  /** Missing on older cores. */
  picture?: string | null;
  logo?: string | null;
  version: string;
  auth: "token" | "off";
  /** False when the core has no folder to chat in (tasks.workspace); missing on older cores. */
  chat?: boolean;
  providers: ProviderStatus[];
  slots: Slots;
}

export type StoredValue = number | "NaN" | "Infinity" | "-Infinity";
export type RunStatus = "running" | "finished" | "failed" | "stopped" | "lost" | "unknown";

export interface RunRules {
  nan: boolean;
  metric?: string;
  goal?: "min" | "max";
  stallPoints?: number;
  above?: number;
  below?: number;
}

export interface RunSummary {
  id: string;
  name: string;
  command?: string[];
  repo?: string;
  tracker?: { kind: string; ref: string };
  status: RunStatus;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  params: Record<string, string>;
  rules: RunRules;
  actions: ("stop" | "fix")[];
  fired: string[];
  notes: { at: string; text: string }[];
  restartOf?: string;
  latest: Record<string, StoredValue | null>;
}

export interface RunDetail extends Omit<RunSummary, "latest"> {
  metrics: Record<string, { step: number; value: StoredValue }[]>;
  log: string;
}

export interface RunComparison {
  runs: { id: string; name: string; status: RunStatus; seconds: number | null; params: Record<string, string> }[];
  metrics: { name: string; runs: { id: string; last: number | null; min: number | null; max: number | null; points: number; lastStep: number | null }[] }[];
  paramsDiffer: string[];
}

export interface WatcherInfo {
  name: string;
  kind: "ci" | "models" | "schedules" | "queue";
  every: number;
  actions: string[];
  state: "ok" | "bad" | "unknown";
  detail: string;
  lastCheck: string | null;
  error: string | null;
  notes: { at: string; text: string }[];
}

export interface AlertSwitches {
  runs: boolean;
  watchers: boolean;
  bottlenecks: boolean;
}

export interface AlertEntry {
  at: string;
  source: string;
  text: string;
  sent: string[];
  failed: string[];
  held?: boolean;
}

let authRequiredListener: (() => void) | null = null;

export function onAuthRequired(listener: () => void): () => void {
  authRequiredListener = listener;
  return () => {
    authRequiredListener = null;
  };
}

/** Nobody is signed in here, or the token given is not right. */
export class Unauthorized extends Error {}

async function json<T>(res: Response): Promise<T> {
  if (res.status === 401) authRequiredListener?.();
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 401) throw new Unauthorized(body.error === "invalid token" ? "That token isn't right. Check it and try again." : "You're not signed in.");
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

function post<T>(path: string): Promise<T> {
  return fetch(path, { method: "POST" }).then(json<T>);
}

export interface AnnexStatus {
  hub: string;
  linked: boolean;
  reachable: boolean;
  name?: string;
  owner?: string | null;
  emailOk?: boolean;
  sandbox?: boolean;
  desktop?: boolean;
  error?: string;
}

export interface AnnexRun {
  id: number;
  status: string;
  exit_code: number | null;
  ms: number;
  output: string;
  command: string;
  note: string;
}

export interface GuideEntry { id: string; topic: string; title: string; body: string }
export interface AnnexTool {
  name: string;
  title: string;
  about: string;
}

export interface AnnexHandoff {
  id: number;
  status: string;
  project: number;
  title: string;
  brief: string;
  files: { path: string; content: string }[];
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json<T>);
}

export const api = {
  annex: () => fetch("/api/annex").then(json<AnnexStatus>),
  annexLink: (token: string) => postJson<AnnexStatus>("/api/annex/link", { token }),
  annexUnlink: () => post<{ ok: true }>("/api/annex/unlink"),
  annexSandbox: (files: { path: string; content: string }[], title: string) => postJson<{ run: number }>("/api/annex/sandbox", { files, title }),
  guide: (q = "") => fetch(`/api/guide${q ? `?q=${encodeURIComponent(q)}` : ""}`).then(json<{ entries: GuideEntry[] }>),
  annexShop: () => fetch("/api/annex/shop").then(json<{ tools: AnnexTool[] }>),
  annexHandoffs: () => fetch("/api/annex/handoffs").then(json<{ handoffs: AnnexHandoff[] }>),
  annexHandoffRun: (id: number) => post<{ task: string }>(`/api/annex/handoffs/${id}/run`),
  annexHandoffReport: (id: number, ok: boolean, note: string) => postJson<{ ok: true }>(`/api/annex/handoffs/${id}/report`, { ok, note }),
  annexHandoffDecline: (id: number) => post<{ ok: true }>(`/api/annex/handoffs/${id}/decline`),
  annexRun: (id: number) => fetch(`/api/annex/sandbox/${id}`).then(json<AnnexRun>),
  login: (token: string) =>
    fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }).then(json<{ ok: true }>),
  pair: (code: string) => postJson<{ name: string }>("/api/pair", { code }),
  /** What someone types to get in: a code from their computer, or the owner token. */
  signIn: (typed: string): Promise<unknown> => (isPairingCode(typed) ? api.pair(typed) : api.login(typed)).then(() => sessionStorage.removeItem("pairing")),
  allowHost: (host: string) => postJson<unknown>("/api/server/allowed-hosts", { host }),
  phoneAddresses: () => fetch("/api/pairing").then(json<{ addresses: string[] }>),
  phoneCode: (name: string, address: string, browser: boolean) => postJson<PhoneCode>("/api/pairing", { address, browser, ...(name ? { name } : {}) }),
  tokens: () => fetch("/api/tokens").then(json<{ tokens: Holder[]; devices?: Holder[] }>),
  revokeToken: (name: string) => fetch(`/api/tokens/${encodeURIComponent(name)}`, { method: "DELETE" }).then(json<{ revoked: string }>),
  shares: () => fetch("/api/shares").then(json<{ shares: Share[]; reach: ShareReach }>),
  makeShare: (item: SharedItem, days: number) => postJson<{ share: Share; url: string; reach: ShareReach }>("/api/shares", { ...item, days }),
  revokeShare: (id: string) => fetch(`/api/shares/${encodeURIComponent(id)}`, { method: "DELETE" }).then(json<{ ok: true }>),
  logout: () => post<{ ok: true }>("/api/logout"),
  info: () =>
    fetch("/api/info").then(json<Info>).then((info) => {
      learnLook(info); // whichever page asks, the name and logo are up to date everywhere
      return info;
    }),
  models: () => fetch("/api/models").then(json<{ models: Model[]; slots: Slots }>),
  refreshModels: () =>
    fetch("/api/models/refresh", { method: "POST" }).then(
      json<{ models: Model[]; slots: Slots; providers: ProviderStatus[] }>,
    ),
  tasks: () => fetch("/api/tasks").then(json<{ tasks: TaskSummary[] }>),
  task: (id: string) => fetch(`/api/tasks/${id}`).then(json<Task>),
  create: (prompt: string, files: UploadBody[] = []) =>
    fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(files.length ? { prompt, files } : { prompt }),
    }).then(json<Task>),
  stop: (id: string) => post<Task>(`/api/tasks/${id}/stop`),
  cancel: (id: string) => post<Task>(`/api/tasks/${id}/cancel`),
  stopAll: () => post<{ stopped: Task[] }>("/api/stop"),
  approve: (id: string) => post<Task>(`/api/tasks/${id}/approve`),
  reject: (id: string) => post<Task>(`/api/tasks/${id}/reject`),
  answerApproval: (id: string, approvalId: string, decision: "once" | "always" | "deny", note?: string) =>
    fetch(`/api/tasks/${id}/approvals/${encodeURIComponent(approvalId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(note ? { decision, note } : { decision }),
    }).then(json<Task>),
  runs: () => fetch("/api/runs").then(json<{ runs: RunSummary[] }>),
  run: (id: string) => fetch(`/api/runs/${encodeURIComponent(id)}`).then(json<RunDetail>),
  compareRuns: (path: string) => fetch(path).then(json<RunComparison>),
  stopRun: (id: string) => post<RunDetail>(`/api/runs/${encodeURIComponent(id)}/stop`),
  fixRun: (id: string) => post<RunDetail>(`/api/runs/${encodeURIComponent(id)}/fix`),
  watchers: () => fetch("/api/watchers").then(json<{ watchers: WatcherInfo[] }>),
  alerts: () => fetch("/api/alerts").then(json<{ alerts: AlertEntry[] }>),
  alertSwitches: () => fetch("/api/push/alerts").then(json<AlertSwitches>),
  setAlertSwitches: (switches: Partial<AlertSwitches>) =>
    fetch("/api/push/alerts", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(switches),
    }).then(json<AlertSwitches>),
  pushPublicKey: () => fetch("/api/push/public-key").then(json<{ publicKey: string }>),
  pushSubscribe: (subscription: PushSubscriptionJSON) =>
    fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subscription),
    }).then(json<{ ok: true }>),
  pushUnsubscribe: (endpoint: string) =>
    fetch("/api/push/unsubscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint }),
    }).then(json<{ ok: true }>),
};

/** Subscribes to every task event. Returns an unsubscribe function. */
export function onTaskEvents(cb: (taskId: string, event: TaskEvent) => void): () => void {
  const es = new EventSource("/api/events");
  es.addEventListener("task", (e) => {
    const { taskId, event } = JSON.parse((e as MessageEvent<string>).data) as { taskId: string; event: TaskEvent };
    cb(taskId, event);
  });
  return () => es.close();
}
