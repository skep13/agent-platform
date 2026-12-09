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

export type TaskEvent =
  | { type: "created"; at: string; prompt: string }
  | { type: "routed"; at: string; skill: Skill; reason: string; by: string | null }
  | { type: "assigned"; at: string; role: "worker" | "overseer"; model: string }
  | { type: "output"; at: string; model: string; attempt: number; text: string }
  | { type: "review"; at: string; model: string; verdict: "approve" | "revise"; notes: string }
  | { type: "done"; at: string; result: string }
  | { type: "stopped"; at: string }
  | { type: "approved"; at: string }
  | { type: "rejected"; at: string }
  | { type: "failed"; at: string; error: string };

export interface TaskSummary {
  id: string;
  prompt: string;
  status: TaskStatus;
  skill: Skill | null;
  createdAt: string;
  updatedAt: string;
  result: string | null;
}

export interface Task extends TaskSummary {
  events: TaskEvent[];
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
}

export interface ProviderStatus {
  id: string;
  baseUrl: string;
  online: boolean;
  error?: string;
  models: number;
}

export type Slots = Record<Role, string | null>;

export interface Info {
  name: string;
  version: string;
  providers: ProviderStatus[];
  slots: Slots;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

function post<T>(path: string): Promise<T> {
  return fetch(path, { method: "POST" }).then(json<T>);
}

export const api = {
  info: () => fetch("/api/info").then(json<Info>),
  models: () => fetch("/api/models").then(json<{ models: Model[]; slots: Slots }>),
  refreshModels: () =>
    fetch("/api/models/refresh", { method: "POST" }).then(
      json<{ models: Model[]; slots: Slots; providers: ProviderStatus[] }>,
    ),
  tasks: () => fetch("/api/tasks").then(json<{ tasks: TaskSummary[] }>),
  task: (id: string) => fetch(`/api/tasks/${id}`).then(json<Task>),
  create: (prompt: string) =>
    fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    }).then(json<Task>),
  stop: (id: string) => post<Task>(`/api/tasks/${id}/stop`),
  stopAll: () => post<{ stopped: Task[] }>("/api/stop"),
  approve: (id: string) => post<Task>(`/api/tasks/${id}/approve`),
  reject: (id: string) => post<Task>(`/api/tasks/${id}/reject`),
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
