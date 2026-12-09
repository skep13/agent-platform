import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Skill } from "./config.js";
import type { ChatFn, ChatMessage } from "./llm.js";
import type { Model, Registry } from "./registry.js";
import { route } from "./router.js";

export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "approved"
  | "rejected"
  | "stopped"
  | "failed";

const ACTIVE: TaskStatus[] = ["queued", "running"];

export class TaskStateError extends Error {
  constructor(
    message: string,
    readonly kind: "not_found" | "conflict",
  ) {
    super(message);
    this.name = "TaskStateError";
  }
}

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

export interface Task {
  id: string;
  prompt: string;
  status: TaskStatus;
  skill: Skill | null;
  createdAt: string;
  updatedAt: string;
  result: string | null;
  events: TaskEvent[];
}

const WORKER_SYSTEM: Record<Skill, string> = {
  answer: "You are a helpful, precise assistant. Answer directly and briefly.",
  code: "You are a careful senior software engineer. Give working code and explain only what is needed.",
  research: "You are a research assistant. Be accurate, structured and say what you are unsure about.",
  ops: "You are a site reliability engineer. Give concrete, safe steps and flag anything risky.",
};

const OVERSEER_SYSTEM = `You oversee AI agents and review their work before a person sees it.
Check the answer against the request: is it correct, complete and safe?
Reply with JSON only: {"verdict": "approve" | "revise", "notes": "..."}.
Use "revise" only for real problems; notes say exactly what to fix (under 80 words).`;

/** Reads the overseer's reply. Anything unreadable counts as approval with a note. */
export function parseReview(text: string): { verdict: "approve" | "revise"; notes: string } {
  const match = text.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const obj = JSON.parse(match[0]) as { verdict?: string; notes?: string };
      const verdict = obj.verdict === "revise" ? "revise" : "approve";
      return { verdict, notes: (obj.notes ?? "").slice(0, 1000) };
    } catch {
      /* fall through */
    }
  }
  return { verdict: "approve", notes: "Review reply was unreadable; passed through." };
}

const now = () => new Date().toISOString();

/** Stores tasks, runs them, and emits every event for live views. */
export class TaskStore extends EventEmitter {
  private tasks = new Map<string, Task>();
  private running = new Map<string, AbortController>();
  private file: string | null;

  constructor(
    private registry: Registry,
    private chat: ChatFn,
    dataDir: string | null,
    private maxRevisions = 1,
  ) {
    super();
    this.file = dataDir ? join(dataDir, "tasks.json") : null;
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    const list = JSON.parse(readFileSync(this.file, "utf8")) as Task[];
    for (const t of list) {
      // A task that was running when the service stopped can't resume.
      if (t.status === "running" || t.status === "queued") {
        t.status = "failed";
        t.events.push({ type: "failed", at: now(), error: "Service restarted while the task ran." });
      }
      if ((t.status as string) === "done") t.status = "awaiting_approval";
      this.tasks.set(t.id, t);
    }
  }

  private save(): void {
    if (!this.file) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2));
    renameSync(tmp, this.file);
  }

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  private push(task: Task, event: TaskEvent): void {
    task.events.push(event);
    task.updatedAt = event.at;
    this.save();
    this.emit("event", task.id, event);
  }

  /** Creates a task and starts it in the background. */
  create(prompt: string): Task {
    const at = now();
    const task: Task = {
      id: randomUUID(),
      prompt,
      status: "queued",
      skill: null,
      createdAt: at,
      updatedAt: at,
      result: null,
      events: [],
    };
    this.tasks.set(task.id, task);
    this.push(task, { type: "created", at, prompt });
    void this.run(task);
    return task;
  }

  private async ask(model: Model, messages: ChatMessage[], signal: AbortSignal, json = false): Promise<string> {
    const provider = this.registry.provider(model.provider);
    if (!provider) throw new Error(`No provider "${model.provider}"`);
    return this.chat({ provider, model: model.name, messages, json, signal });
  }

  private find(id: string): Task {
    const task = this.tasks.get(id);
    if (!task) throw new TaskStateError(`Task ${id} not found`, "not_found");
    return task;
  }

  private requireStatus(task: Task, allowed: TaskStatus[], action: string): void {
    if (allowed.includes(task.status)) return;
    throw new TaskStateError(`Cannot ${action} a task that is ${task.status}`, "conflict");
  }

  stop(id: string): Task {
    const task = this.find(id);
    this.requireStatus(task, ACTIVE, "stop");
    this.running.get(id)?.abort();
    this.running.delete(id);
    task.status = "stopped";
    this.push(task, { type: "stopped", at: now() });
    return task;
  }

  stopAll(): Task[] {
    return this.list()
      .filter((t) => ACTIVE.includes(t.status))
      .map((t) => this.stop(t.id));
  }

  approve(id: string): Task {
    const task = this.find(id);
    this.requireStatus(task, ["awaiting_approval"], "approve");
    task.status = "approved";
    this.push(task, { type: "approved", at: now() });
    return task;
  }

  reject(id: string): Task {
    const task = this.find(id);
    this.requireStatus(task, ["awaiting_approval"], "reject");
    task.status = "rejected";
    this.push(task, { type: "rejected", at: now() });
    return task;
  }

  /** Router → worker → overseer review → (revision) → done. */
  async run(task: Task): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    this.running.set(task.id, controller);
    task.status = "running";
    try {
      const r = await route(task.prompt, this.registry, this.chat, signal);
      if (signal.aborted) return;
      task.skill = r.skill;
      this.push(task, { type: "routed", at: now(), skill: r.skill, reason: r.reason, by: r.by });

      const worker = this.registry.pick("worker", r.skill);
      if (!worker) throw new Error("No worker model is online. Check the providers in config.yaml.");
      this.push(task, { type: "assigned", at: now(), role: "worker", model: worker.id });

      const messages: ChatMessage[] = [
        { role: "system", content: WORKER_SYSTEM[r.skill] },
        { role: "user", content: task.prompt },
      ];
      let answer = await this.ask(worker, messages, signal);
      if (signal.aborted) return;
      this.push(task, { type: "output", at: now(), model: worker.id, attempt: 1, text: answer });

      // Prefer an overseer that isn't the worker, so the work gets a second opinion.
      const overseer = this.registry.pick("overseer", undefined, [worker.id]) ?? this.registry.pick("overseer");
      if (overseer) {
        this.push(task, { type: "assigned", at: now(), role: "overseer", model: overseer.id });
        for (let attempt = 1; ; attempt++) {
          const review = parseReview(
            await this.ask(overseer, [
              { role: "system", content: OVERSEER_SYSTEM },
              { role: "user", content: `Request:\n${task.prompt}\n\nAnswer from ${worker.id}:\n${answer}` },
            ], signal, true),
          );
          if (signal.aborted) return;
          this.push(task, { type: "review", at: now(), model: overseer.id, ...review });
          if (review.verdict === "approve" || attempt > this.maxRevisions) break;
          messages.push(
            { role: "assistant", content: answer },
            { role: "user", content: `A reviewer asked for changes:\n${review.notes}\n\nGive the full revised answer.` },
          );
          answer = await this.ask(worker, messages, signal);
          if (signal.aborted) return;
          this.push(task, { type: "output", at: now(), model: worker.id, attempt: attempt + 1, text: answer });
        }
      }

      task.status = "awaiting_approval";
      task.result = answer;
      this.push(task, { type: "done", at: now(), result: answer });
    } catch (e) {
      if (signal.aborted) return;
      task.status = "failed";
      this.push(task, { type: "failed", at: now(), error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (this.running.get(task.id) === controller) this.running.delete(task.id);
    }
  }
}
