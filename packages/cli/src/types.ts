export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "done"
  | "approved"
  | "rejected"
  | "stopped"
  | "failed";

export interface PlannedSubtask {
  id: string;
  title: string;
}

export type InnerEvent =
  | { type: "assigned"; at: string; role: "worker" | "overseer"; model: string }
  | { type: "output"; at: string; model: string; attempt: number; text: string }
  | { type: "review"; at: string; model: string; verdict: "approve" | "revise"; notes: string; unread?: true }
  | { type: "done"; at: string; result: string }
  | { type: "stopped"; at: string }
  | { type: "skipped"; at: string; role: "worker" | "overseer"; model: string; reason: string }
  | { type: "failed"; at: string; error: string };

export interface UploadInfo {
  id: string;
  name: string;
  kind: "image" | "text";
  type: string;
  size: number;
  data: string;
}

export type TaskEvent =
  | InnerEvent
  | { type: "created"; at: string; prompt: string; uploads?: UploadInfo[] }
  | { type: "routed"; at: string; skill: string; reason: string; by: string | null }
  | { type: "approved"; at: string }
  | { type: "rejected"; at: string }
  | { type: "message"; at: string; note: string; uploads?: UploadInfo[] }
  | { type: "plan"; at: string; by: string | null; split: boolean; reason: string; subtasks: PlannedSubtask[] }
  | { type: "subtask"; at: string; subtaskId: string; event: InnerEvent }
  | { type: "combine"; at: string; model: string | null; used: string[]; failed: string[]; note?: string }
  | { type: "sandbox"; at: string; repo: string; path: string; branch: string; base?: string }
  | { type: "tool"; at: string; model: string; call: string; ok: boolean; output: string }
  | { type: "diff"; at: string; files: string[]; patch: string }
  | { type: "preview"; at: string; preview: { id: string; kind: string; title: string } }
  | { type: "secret"; at: string; name: string; use: string }
  | { type: "browser"; at: string; phase: "page"; address: string; title: string }
  | { type: "browser"; at: string; phase: "closed"; reason: string; pages: number; bytes: number }
  | { type: "approval"; at: string; id: string; command: string; reason: string; tier?: string }
  | { type: "approval_answer"; at: string; id: string; decision: "once" | "always" | "deny"; by?: string }
  | { type: "requeued"; at: string }
  | { type: "moved"; at: string; from: string; to: string; waitedSeconds: number }
  | { type: "pull_request"; at: string; repo: string; number: number; url: string; branch: string; base: string; updated: boolean }
  | { type: "review_comments"; at: string; ids: string[] }
  | { type: "applied"; at: string; branch: string; merged: boolean; mode?: "merge" | "ff" | "patch"; target?: string | null }
  | { type: "container"; at: string; runtime: string | null; image: string; network: boolean; cpus: number; memory: string; notice?: string }
  | { type: "subscription"; at: string; model: string; routeLabel: string; phase: "started" | "finished" | "refused" | "failed"; usage: SubscriptionUsage; isolation?: "container" | "jail" | "unsandboxed"; reason?: string }
  | { type: "budget"; at: string; scope: string; limit: "monthly" | "daily" | "monthlyTokens" | "dailyTokens" | "taskSpend" | "taskTokens"; phase: "warning" | "reached"; used: number; of: number };

export interface SubscriptionUsage {
  enabled: boolean;
  available: boolean;
  hour: number;
  day: number;
  runsPerHour: number;
  runsPerDay: number;
  maxRunTimeMs: number;
  resetsAt: string | null;
  reason: string | null;
}

export interface PullRequestStatus {
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  head: string;
  ci: "passing" | "failing" | "pending" | "none";
  checks: { name: string; state: "passing" | "failing" | "pending" | "skipped"; url: string | null }[];
}

export interface ReviewComment {
  id: string;
  author: string;
  association: string;
  where: string | null;
  body: string;
  hash: string;
}

export interface ReviewPreview {
  comments: ReviewComment[];
  ignored: number;
}

export interface ActionEntry {
  at: string;
  who: string;
  tier: string | null;
  action: string;
  detail: string;
  result: string;
}

export interface TaskDiff {
  branch: string;
  base: string | null;
  live: boolean;
  files: string[];
  patch: string;
}

export interface TaskSummary {
  id: string;
  prompt: string;
  status: TaskStatus;
  skill: string | null;
  createdAt: string;
  updatedAt: string;
  result: string | null;
  queue?: QueuePlace;
}

export type Priority = "low" | "normal" | "high";

export interface QueuePlace {
  model: string | null;
  priority: Priority;
  position: number | null;
  estimatedWaitSeconds: number | null;
}

export interface QueueSnapshot {
  slots: { model: string; limit: number; running: string[] }[];
  waiting: ({ id: string; model: string; priority: Priority; position: number; estimatedWaitSeconds: number | null })[];
}

export interface Task extends TaskSummary {
  events: TaskEvent[];
}

export interface TaskEventMessage {
  taskId: string;
  event: TaskEvent;
}

export interface TokenInfo {
  name: string;
  createdAt: string;
}

export interface CreatedToken extends TokenInfo {
  token: string;
}

export interface TokenList {
  ownerTokenFile: string;
  tokens: TokenInfo[];
}

export type DataLevel = "local-only" | "no-training" | "allow";

export type ApprovalAction = "apply" | "pullRequest" | "commands";

export type WhoApproves = "owner" | "granted";

export interface Project {
  id: string;
  name: string;
  repo?: string;
  data?: DataLevel;
  approvals: Record<ApprovalAction, WhoApproves>;
  budget?: Record<string, number>;
  tokens?: string[];
  createdAt?: string;
  memory?: string;
}

export interface ProjectSettings {
  id?: string;
  name?: string;
  repo?: string | null;
  data?: DataLevel | null;
  approvals?: Partial<Record<ApprovalAction, WhoApproves>>;
}

export type ChatStatus = "idle" | "running" | "waiting";

export interface ChatSummary {
  id: string;
  title: string;
  repo: string;
  branch: string;
  model: string | null;
  mode: "plan" | "build";
  status: ChatStatus;
  updated: string;
  created: string;
  /** The scheduled job this is a run of. */
  job?: string;
  todos: { text: string; status: string }[];
}

export interface ChatMessage {
  role: "user" | "assistant" | "tool" | "thinking";
  text: string;
}

export type ChatEvent =
  | { type: "secret"; name: string; use: string }
  | { type: "status"; status: ChatStatus }
  | { type: "user"; text: string; attached: string[] }
  | { type: "text"; delta: string }
  | { type: "step"; call: string; ok: boolean; output: string }
  | { type: "approval"; id: string; command: string; reason: string; tier?: string; everyTime?: boolean }
  | { type: "approval_answer"; id: string; decision: string }
  | { type: "todo"; items: { text: string; status: string }[] }
  | { type: "compact"; before: number; after: number }
  | { type: "changes"; files: string[] }
  | { type: "notice"; text: string }
  | { type: "done"; summary: string; stopReason: string; checks?: { state: "passed" | "failed" | "not_run" | "unknown"; command?: string; was?: "passed" | "failed"; after?: string } }
  | { type: "error"; message: string }
  | { type: "mode"; mode: "plan" | "build" }
  | { type: "model"; model: string }
  | { type: "handoff"; task: string; request: string };

export type SharedItem = { task: string } | { preview: string };

export interface Share {
  id: string;
  of: SharedItem;
  title: string;
  created: string;
  expires: string;
}

export interface NetworkStatus {
  hub: string;
  linked: boolean;
  reachable: boolean;
  owner?: string | null;
  emailOk?: boolean;
  error?: string;
}

export interface NetworkFix {
  id: number;
  status: string;
  title: string;
  files: { path: string }[];
}

export interface PhoneCode {
  name: string;
  address: string;
  code: string;
  expires: string;
  link: string;
  qr: string[];
}

export interface ShareReach {
  elsewhere: boolean;
  note: string;
}

export interface StoredSecret {
  name: string;
  createdAt: string;
  hosts: string[];
  header: string;
  programs: string[];
  env: string | null;
  projects: string[];
  jobs: string[];
  tokens: boolean;
  changed?: ChangedProgram[];
}

export interface RepairedList {
  stores: string[];
  setAside: string[];
  stillDamaged?: string[];
}

export interface RunningCommand {
  id: string;
  what: string;
  since: string;
}

export interface ChangedProgram {
  program: string;
  path: string;
  what: string;
}
