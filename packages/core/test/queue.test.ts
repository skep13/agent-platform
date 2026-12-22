import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { StoppedError } from "../src/gate.js";
import { Guard } from "../src/guard.js";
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
    const q = new JobQueue({ perModel: 1, models: { big: 2 }, agingMinutes: 0 });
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
    const q = new JobQueue({ perModel: 2, models: {}, agingMinutes: 0 });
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

  it("moves a job that has waited long enough up one priority, then another", async () => {
    let clock = 0;
    const q = new JobQueue({ perModel: 1, models: {}, agingMinutes: 10 }, () => clock);
    const signal = new AbortController().signal;
    await q.take("a", "m", "normal", signal);
    void q.take("low", "m", "low", signal);
    void q.take("n1", "m", "normal", signal);
    expect(q.placeOf("low")?.position).toBe(2);
    clock = 10 * 60_000;
    void q.take("n2", "m", "normal", signal);
    void q.take("h", "m", "high", signal);
    expect(q.snapshot().waiting.map((w) => w.id)).toEqual(["n1", "h", "low", "n2"]);
    clock = 20 * 60_000;
    expect(q.snapshot().waiting.map((w) => w.id)).toEqual(["low", "n1", "n2", "h"]);
    expect(new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 }).limitOf("m")).toBe(1);
  });

  it("starts the estimate from how long the running jobs have run, leaving out time spent waiting for an approval", async () => {
    let clock = 0;
    const q = new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 }, () => clock);
    const signal = new AbortController().signal;
    await q.take("a", "m", "normal", signal);
    void q.take("b", "m", "normal", signal);
    q.recordDuration("m", 100_000);
    clock = 60_000;
    expect(q.placeOf("b")?.estimatedWaitSeconds).toBe(40);
    const resume = q.pause("a");
    clock = 120_000;
    expect(q.activeMs("a")).toBe(60_000);
    resume();
    clock = 130_000;
    expect(q.activeMs("a")).toBe(70_000);
    expect(q.placeOf("b")?.estimatedWaitSeconds).toBe(30);
    clock = 500_000;
    expect(q.placeOf("b")?.estimatedWaitSeconds).toBe(0);
  });

  it("drops a waiter that is stopped", async () => {
    const q = new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 });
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
    const { tasks, app } = await store(held.chat, { perModel: 1, models: {}, agingMinutes: 0 });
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
    const first = await store(before.chat, { perModel: 1, models: {}, agingMinutes: 0 }, dir);
    const running = first.tasks.create("job a", CODE);
    await until(() => before.held().includes("job a"));
    const waiting = first.tasks.create("job b", { ...CODE, priority: "low" });
    await until(() => first.tasks.withQueue(first.tasks.get(waiting.id)!).queue?.position === 1);

    const after = heldChat();
    const second = await store(after.chat, { perModel: 1, models: {}, agingMinutes: 0 }, dir);
    expect(statusOf(second.tasks, running.id)).toBe("failed");
    expect(second.tasks.get(waiting.id)!.events.map((e) => e.type)).toContain("requeued");
    expect(second.tasks.get(waiting.id)!.options?.priority).toBe("low");
    await after.release("job b");
    await until(() => statusOf(second.tasks, waiting.id) === "awaiting_approval");
    expect(second.tasks.get(waiting.id)!.events.filter((e) => e.type === "routed")).toHaveLength(1);
  });

  it("leaves the time a finished job spent waiting for approvals out of the estimate", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-queue-wait-"));
    const at = (s: number) => new Date(Date.UTC(2026, 11, 11, 10, 0, s)).toISOString();
    const finished = {
      id: "f0f0f0f0-0000-0000-0000-000000000001",
      prompt: "old",
      status: "approved",
      skill: "code",
      createdAt: at(0),
      updatedAt: at(100),
      result: "ok",
      started: { at: at(0), model: MODEL },
      events: [
        { type: "approval", at: at(10), id: "q1", command: "git push", reason: "r", tier: "publish" },
        { type: "approval_answer", at: at(70), id: "q1", decision: "once", by: "owner" },
        { type: "done", at: at(100), result: "ok" },
      ],
    };
    writeFileSync(join(dir, "tasks.json"), JSON.stringify([finished]));
    const held = heldChat();
    const { tasks } = await store(held.chat, { perModel: 1, models: {}, agingMinutes: 0 }, dir);
    tasks.create("job a", CODE);
    await until(() => held.held().includes("job a"));
    const b = tasks.create("job b", CODE);
    const wait = await until(() => tasks.withQueue(tasks.get(b.id)!).queue?.estimatedWaitSeconds ?? undefined);
    expect(wait).toBeGreaterThan(35);
    expect(wait).toBeLessThanOrEqual(40);
  });

  describe("moving a task that waited too long", () => {
    const FULL = "home/coder";
    const SPARE = "spare/helper";
    const SOON = 0.0005;

    async function twoModels(overflow: QueueSettings["overflow"], extra: { spare?: Record<string, unknown>; budgets?: unknown } = {}) {
      const { chat, release } = heldChat();
      const asked: string[] = [];
      const cfg = normalizeConfig({
        server: { auth: "off" },
        providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }, { id: "spare", baseUrl: "http://spare.test/v1", data: "local-only", ...extra.spare }],
        models: { [FULL]: { roles: ["worker", "overseer"], skills: ["code"], score: 0.9 }, [SPARE]: { roles: ["worker"], skills: ["code"], score: 0.4 } },
        ...(extra.budgets ? { budgets: extra.budgets } : {}),
      });
      const reg = new Registry(cfg, async (p) => [p.id === "home" ? "coder" : "helper"]);
      await reg.refresh();
      const tasks = new TaskStore(reg, (req) => (asked.push(`${req.provider.id}/${req.model}`), chat(req)), null, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, { perModel: 1, models: {}, agingMinutes: 0, overflow }, new Guard(() => reg.list(), cfg, null));
      const first = tasks.create("first", CODE);
      await until(() => statusOf(tasks, first.id) === "running");
      const movedOf = (id: string) => tasks.get(id)!.events.find((e) => e.type === "moved");
      const staysWaiting = async (id: string) => {
        await new Promise((r) => setTimeout(r, 150));
        expect(movedOf(id)).toBeUndefined();
        expect(statusOf(tasks, id)).toBe("queued");
      };
      return { tasks, release, asked, movedOf, staysWaiting };
    }

    it("moves it to a listed model with a free slot, says so on the timeline, and works there", async () => {
      const s = await twoModels({ afterMinutes: SOON, models: [SPARE] });
      const second = s.tasks.create("second", CODE);
      await until(() => statusOf(s.tasks, second.id) === "running");
      expect(s.movedOf(second.id)).toMatchObject({ from: FULL, to: SPARE, waitedSeconds: expect.any(Number) });
      expect(s.tasks.get(second.id)!.started?.model).toBe(SPARE);
      await s.release("second");
      await until(() => statusOf(s.tasks, second.id) === "awaiting_approval");
      expect(s.tasks.get(second.id)!.events).toContainEqual(expect.objectContaining({ type: "assigned", role: "worker", model: SPARE }));
      const third = s.tasks.create("third", CODE);
      await until(() => s.movedOf(third.id));
      const fourth = s.tasks.create("fourth", CODE);
      await s.staysWaiting(fourth.id);
      await s.release("first");
      await until(() => statusOf(s.tasks, fourth.id) === "running");
      expect(s.tasks.get(fourth.id)!.started?.model).toBe(FULL);
      expect(s.tasks.queueSnapshot().waiting).toEqual([]);
    });

    it("stays off unless it is set, and never moves a task that names its model", async () => {
      const off = await twoModels(undefined);
      await off.staysWaiting(off.tasks.create("second", CODE).id);
      const on = await twoModels({ afterMinutes: SOON, models: [SPARE] });
      await on.staysWaiting(on.tasks.create("second", { ...CODE, model: FULL }).id);
      const unlisted = await twoModels({ afterMinutes: SOON, models: ["other/one"] });
      await unlisted.staysWaiting(unlisted.tasks.create("second", CODE).id);
    });

    it("never moves it past its data level, provider rule or budget", async () => {
      const cloud = { spare: { data: "allow" } };
      const overflow = { afterMinutes: SOON, models: [SPARE] };
      const level = await twoModels(overflow, cloud);
      await level.staysWaiting(level.tasks.create("second", { ...CODE, data: "local-only" }).id);
      const rule = await twoModels(overflow, cloud);
      await rule.staysWaiting(rule.tasks.create("second", { ...CODE, providers: { forbid: ["spare"] } }).id);
      const budget = await twoModels(overflow, { ...cloud, budgets: { providers: { spare: { monthly: 0 } } } });
      await budget.staysWaiting(budget.tasks.create("second", CODE).id);
      expect([...level.asked, ...rule.asked, ...budget.asked]).not.toContain(SPARE);
    });

    it("lets a waiting task be cancelled", async () => {
      const s = await twoModels({ afterMinutes: 1, models: [SPARE] });
      const second = s.tasks.create("second", CODE);
      await until(() => s.tasks.queueSnapshot().waiting.length === 1);
      s.tasks.cancel(second.id);
      expect(statusOf(s.tasks, second.id)).toBe("stopped");
      await until(() => s.tasks.queueSnapshot().waiting.length === 0);
    });

    it("is checked in the config", () => {
      const overflowOf = (overflow: unknown) => normalizeConfig({ tasks: { queue: { overflow } } }).tasks.queue.overflow;
      expect(overflowOf({ afterMinutes: 15, models: [SPARE] })).toEqual({ afterMinutes: 15, models: [SPARE] });
      expect(overflowOf(undefined)).toBeUndefined();
      for (const bad of [{}, { afterMinutes: 0, models: [SPARE] }, { afterMinutes: 1.5, models: [SPARE] }, { afterMinutes: 5, models: [] }, { afterMinutes: 5, models: ["helper"] }, { afterMinutes: 5 }, { afterMinutes: 5, models: [SPARE], ask: true }, 5]) {
        expect(() => overflowOf(bad)).toThrow(/tasks\.queue\.overflow/);
      }
    });
  });

  it("checks tasks.queue in config", () => {
    const base = { providers: [{ id: "h", baseUrl: "http://h.test/v1" }] };
    expect(normalizeConfig(base).tasks.queue).toEqual(DEFAULT_QUEUE);
    expect(normalizeConfig({ ...base, tasks: { queue: { perModel: 3, models: { "h/big": 1 } } } }).tasks.queue).toEqual({ perModel: 3, models: { "h/big": 1 }, agingMinutes: 30 });
    expect(normalizeConfig({ ...base, tasks: { queue: { agingMinutes: 0 } } }).tasks.queue.agingMinutes).toBe(0);
    expect(() => normalizeConfig({ ...base, tasks: { queue: { agingMinutes: -1 } } })).toThrow(/tasks.queue.agingMinutes/);
    expect(() => normalizeConfig({ ...base, tasks: { queue: { perModel: 0 } } })).toThrow(/tasks.queue.perModel/);
    expect(() => normalizeConfig({ ...base, tasks: { queue: { models: { "h/big": 1.5 } } } })).toThrow(/tasks.queue.models/);
  });
});
