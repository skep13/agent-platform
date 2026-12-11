import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { StoppedError } from "../src/gate.js";
import type { ChatFn } from "../src/llm.js";
import { DEFAULT_QUEUE, JobQueue, type QueueSettings } from "../src/queue.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";

const NO_SPLIT = { enabled: false, maxSubtasks: 2, maxConcurrency: 4 };
const MODEL = "home/coder";

const until = async <T>(fn: () => T | undefined | false): Promise<T> => {
  for (let i = 0; i < 500; i++) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

function heldChat() {
  const waiting = new Map<string, () => void>();
  const chat: ChatFn = async ({ messages, json }) => {
    if (json) return '{"verdict":"approve","notes":"ok"}';
    const prompt = String(messages.at(-1)?.content ?? "");
    await new Promise<void>((resolve) => waiting.set(prompt, resolve));
    return `done: ${prompt}`;
  };
  const release = async (prompt: string) => (await until(() => waiting.get(prompt)))();
  return { chat, release, held: () => [...waiting.keys()] };
}

async function store(chat: ChatFn, queue: QueueSettings, dataDir: string | null = null) {
  const cfg = normalizeConfig({
    server: { auth: "off" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { [MODEL]: { roles: ["worker", "overseer"], skills: ["code"], score: 0.9 } },
  });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  const tasks = new TaskStore(reg, chat, dataDir, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, queue);
  return { tasks, app: createApp(cfg, reg, tasks) };
}

const CODE = { skill: "code" as const };
const statusOf = (tasks: TaskStore, id: string) => tasks.get(id)!.status;

describe("the job queue", () => {
  it("gives each model its slots, puts high priority first, and keeps order within a priority", async () => {
    const q = new JobQueue({ perModel: 1, models: { big: 2 } });
    const signal = new AbortController().signal;
    const first = await q.take("a", "m", "normal", signal);
    const order: string[] = [];
    const b = q.take("b", "m", "low", signal).then((r) => (order.push("b"), r));
    const c = q.take("c", "m", "normal", signal).then((r) => (order.push("c"), r));
    const d = q.take("d", "m", "high", signal).then((r) => (order.push("d"), r));
    expect([q.placeOf("d")?.position, q.placeOf("c")?.position, q.placeOf("b")?.position]).toEqual([1, 2, 3]);
    await q.take("x", "big", "normal", signal);
    await q.take("y", "big", "normal", signal);
    expect(q.placeOf("y")).toBeNull();
    first();
    (await d)();
    (await c)();
    (await b)();
    expect(order).toEqual(["d", "c", "b"]);
  });

  it("estimates the wait from how long earlier jobs took, and says when it cannot", async () => {
    const q = new JobQueue({ perModel: 2, models: {} });
    const signal = new AbortController().signal;
    await q.take("a", "m", "normal", signal);
    await q.take("b", "m", "normal", signal);
    void q.take("c", "m", "normal", signal);
    void q.take("d", "m", "normal", signal);
    void q.take("e", "m", "normal", signal);
    expect(q.placeOf("c")?.estimatedWaitSeconds).toBeNull();
    q.recordDuration("m", 60_000);
    q.recordDuration("m", 120_000);
    expect(q.placeOf("c")?.estimatedWaitSeconds).toBe(90);
    expect(q.placeOf("e")?.estimatedWaitSeconds).toBe(180);
  });

  it("drops a waiter that is stopped", async () => {
    const q = new JobQueue({ perModel: 1, models: {} });
    const done = await q.take("a", "m", "normal", new AbortController().signal);
    const stop = new AbortController();
    const waiting = q.take("b", "m", "normal", stop.signal);
    stop.abort();
    await expect(waiting).rejects.toBeInstanceOf(StoppedError);
    expect(q.snapshot().waiting).toEqual([]);
    done();
    expect(q.snapshot().slots).toEqual([]);
  });
});

describe("tasks in the queue", () => {
  it("waits for a slot while queued, shows its place everywhere, and can be cancelled", async () => {
    const held = heldChat();
    const { tasks, app } = await store(held.chat, { perModel: 1, models: {} });
    const a = tasks.create("job a", CODE);
    await until(() => held.held().includes("job a"));
    const b = tasks.create("job b", CODE);
    const c = tasks.create("job c", { ...CODE, priority: "high" });
    await until(() => tasks.withQueue(tasks.get(b.id)!).queue?.position === 2);
    expect(statusOf(tasks, a.id)).toBe("running");
    expect(tasks.withQueue(tasks.get(c.id)!).queue).toEqual({ model: MODEL, priority: "high", position: 1, estimatedWaitSeconds: null });

    const queue = (await (await app.request("/api/queue")).json()) as { slots: unknown[]; waiting: { id: string; position: number }[] };
    expect(queue.slots).toEqual([{ model: MODEL, limit: 1, running: [a.id] }]);
    expect(queue.waiting.map((w) => [w.id, w.position])).toEqual([[c.id, 1], [b.id, 2]]);
    const one = (await (await app.request(`/api/tasks/${b.id}`)).json()) as Task & { queue: { position: number } };
    expect(one.queue.position).toBe(2);
    const listed = (await (await app.request("/api/tasks")).json()) as { tasks: (Task & { queue?: { position: number } })[] };
    expect(listed.tasks.find((t) => t.id === c.id)?.queue?.position).toBe(1);

    expect((await app.request(`/api/tasks/${a.id}/cancel`, { method: "POST" })).status).toBe(409);
    expect((await app.request(`/api/tasks/${b.id}/cancel`, { method: "POST" })).status).toBe(200);
    expect(statusOf(tasks, b.id)).toBe("stopped");

    await held.release("job a");
    await until(() => statusOf(tasks, a.id) === "awaiting_approval");
    await until(() => held.held().includes("job c"));
    expect(statusOf(tasks, c.id)).toBe("running");
    expect(held.held()).not.toContain("job b");
    await held.release("job c");
    await until(() => statusOf(tasks, c.id) === "awaiting_approval");
    expect(tasks.get(c.id)!.started?.model).toBe(MODEL);
  });

  it("refuses an unknown priority", async () => {
    const { app } = await store(heldChat().chat, DEFAULT_QUEUE);
    const res = await app.request("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x", priority: "urgent" }) });
    expect(res.status).toBe(400);
  });

  it("keeps waiting tasks across a restart and runs them, while a running one still fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-queue-data-"));
    const before = heldChat();
    const first = await store(before.chat, { perModel: 1, models: {} }, dir);
    const running = first.tasks.create("job a", CODE);
    await until(() => before.held().includes("job a"));
    const waiting = first.tasks.create("job b", { ...CODE, priority: "low" });
    await until(() => first.tasks.withQueue(first.tasks.get(waiting.id)!).queue?.position === 1);

    const after = heldChat();
    const second = await store(after.chat, { perModel: 1, models: {} }, dir);
    expect(statusOf(second.tasks, running.id)).toBe("failed");
    expect(second.tasks.get(waiting.id)!.events.map((e) => e.type)).toContain("requeued");
    expect(second.tasks.get(waiting.id)!.options?.priority).toBe("low");
    await after.release("job b");
    await until(() => statusOf(second.tasks, waiting.id) === "awaiting_approval");
    expect(second.tasks.get(waiting.id)!.events.filter((e) => e.type === "routed")).toHaveLength(1);
  });

  it("checks tasks.queue in config", () => {
    const base = { providers: [{ id: "h", baseUrl: "http://h.test/v1" }] };
    expect(normalizeConfig(base).tasks.queue).toEqual(DEFAULT_QUEUE);
    expect(normalizeConfig({ ...base, tasks: { queue: { perModel: 3, models: { "h/big": 1 } } } }).tasks.queue).toEqual({ perModel: 3, models: { "h/big": 1 } });
    expect(() => normalizeConfig({ ...base, tasks: { queue: { perModel: 0 } } })).toThrow(/tasks.queue.perModel/);
    expect(() => normalizeConfig({ ...base, tasks: { queue: { models: { "h/big": 1.5 } } } })).toThrow(/tasks.queue.models/);
  });
});
