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
  | { type: "review"; at: string; model: string; verdict: "approve" | "revise"; notes: string }
  | { type: "done"; at: string; result: string }
  | { type: "stopped"; at: string }
  | { type: "failed"; at: string; error: string };

export type TaskEvent =
  | InnerEvent
  | { type: "created"; at: string; prompt: string }
  | { type: "routed"; at: string; skill: string; reason: string; by: string | null }
  | { type: "approved"; at: string }
  | { type: "rejected"; at: string }
  | { type: "message"; at: string; note: string }
  | { type: "plan"; at: string; by: string | null; split: boolean; reason: string; subtasks: PlannedSubtask[] }
  | { type: "subtask"; at: string; subtaskId: string; event: InnerEvent }
  | { type: "combine"; at: string; model: string | null; used: string[]; failed: string[]; note?: string }
  | { type: "sandbox"; at: string; repo: string; path: string; branch: string }
  | { type: "tool"; at: string; model: string; call: string; ok: boolean; output: string }
  | { type: "diff"; at: string; files: string[]; patch: string }
  | { type: "approval"; at: string; id: string; command: string; reason: string }
  | { type: "approval_answer"; at: string; id: string; decision: "once" | "always" | "deny" }
  | { type: "applied"; at: string; branch: string; merged: boolean };

export interface TaskSummary {
  id: string;
  prompt: string;
  status: TaskStatus;
  skill: string | null;
  createdAt: string;
  updatedAt: string;
  result: string | null;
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
