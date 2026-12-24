import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Principal } from "../src/auth.js";
import { bottleneckRoutes } from "../src/ops-routes.js";
import type { Env } from "../src/server.js";
import { Alerts } from "../src/alerts.js";
import { createAssistant } from "../src/assistant.js";
import { findBottlenecks, type BottleneckInput } from "../src/bottlenecks.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { TurnFn } from "../src/llm.js";
import { isQuietAt, normalizeQuietHours } from "../src/ops-config.js";
import { opsDoctorChecks } from "../src/ops-doctor.js";
import { Registry } from "../src/registry.js";
import { RunStore } from "../src/runs.js";
import { createApp } from "../src/server.js";
import type { SubscriptionUsage } from "../src/subscriptions.js";
import { TaskStore } from "../src/tasks.js";
import type { Tracker } from "../src/trackers.js";
import { Watchers } from "../src/watchers.js";

const tmp = () => mkdtempSync(join(tmpdir(), "annex-ops-"));
const at = (clock: string) => new Date(`2026-12-17T${clock}:00`);

describe("quiet hours", () => {
  it("reads from and to as HH:MM", () => {
    expect(normalizeQuietHours(undefined)).toBeNull();
    expect(normalizeQuietHours({ from: "22:00", to: "07:30" })).toEqual({ from: "22:00", to: "07:30" });
    expect(() => normalizeQuietHours({ from: "10pm", to: "07:00" })).toThrow(/HH:MM/);
    expect(() => normalizeQuietHours({ from: "24:00", to: "07:00" })).toThrow(/HH:MM/);
    expect(() => normalizeQuietHours({ from: "07:00", to: "07:00" })).toThrow(/differ/);
    expect(() => normalizeQuietHours({ from: "22:00", to: "07:00", days: [] })).toThrow(/unknown keys/);
  });

  it("covers hours over midnight and within a day", () => {
    const night = { from: "22:00", to: "07:00" };
    expect([at("21:59"), at("22:00"), at("03:00"), at("06:59"), at("07:00")].map((d) => isQuietAt(night, d))).toEqual([false, true, true, true, false]);
    const lunch = { from: "12:00", to: "13:00" };
    expect([at("11:59"), at("12:30"), at("13:00")].map((d) => isQuietAt(lunch, d))).toEqual([false, true, false]);
    expect(isQuietAt(null, at("03:00"))).toBe(false);
  });

  it("holds alerts while quiet and sends them as one message after", async () => {
    let quiet = true;
    const sent: string[] = [];
    const alerts = new Alerts(() => [{ name: "test", send: async (t) => void sent.push(t) }], () => new Date(), () => quiet);
    await alerts.raise("Run a", "finished");
    await alerts.raise("Watcher b", "CI failing");
    expect(sent).toEqual([]);
    expect(alerts.recent().every((a) => a.held)).toBe(true);
    await alerts.sendHeld();
    expect(sent).toEqual([]);
    quiet = false;
    await alerts.sendHeld();
    expect(sent).toEqual(["During quiet hours (2):\n- Run a: finished\n- Watcher b: CI failing"]);
    expect(alerts.recent().map((a) => [a.held, a.sent])).toEqual([[false, ["test"]], [false, ["test"]]]);
    await alerts.sendHeld();
    expect(sent).toHaveLength(1);
    await alerts.raise("Run c", "failed");
    expect(sent[1]).toBe("Run c: failed");
  });

  it("counts held alerts it had to drop, in the digest", async () => {
    let quiet = true;
    const sent: string[] = [];
    const alerts = new Alerts(() => [{ name: "test", send: async (t) => void sent.push(t) }], () => new Date(), () => quiet);
    for (let i = 0; i < 203; i++) await alerts.raise("Run", `alert ${i}`);
    quiet = false;
    await alerts.sendHeld();
    expect(sent[0]!.split("\n")[0]).toBe("During quiet hours (203):");
    expect(sent[0]).toContain("3 older alerts were dropped to keep the last 200.");
    expect(sent[0]).toContain("- Run: alert 3");
    expect(sent[0]).not.toContain("- Run: alert 2\n");
  });

  it("keeps held alerts for the next try when every channel fails", async () => {
    let quiet = true;
    let up = false;
    const sent: string[] = [];
    const alerts = new Alerts(() => [{ name: "discord", send: async (t) => (up ? void sent.push(t) : Promise.reject(new Error("offline"))) }], () => new Date(), () => quiet);
    await alerts.raise("Run a", "finished");
    quiet = false;
    await alerts.sendHeld();
    expect(alerts.heldCount()).toBe(1);
    expect(alerts.recent()[0]!.held).toBe(true);
    up = true;
    await alerts.sendHeld();
    expect(sent).toEqual(["During quiet hours (1):\n- Run a: finished"]);
    expect(alerts.heldCount()).toBe(0);
    expect(alerts.recent()[0]).toMatchObject({ held: false, sent: ["discord"], failed: ["discord: offline"] });
  });

  it("does not ask to stop a bad run during quiet hours", async () => {
    let asked = 0;
    const repo = tmp();
    const runs = new RunStore({ dataDir: tmp(), resolveRepo: () => repo, trackers: () => ({}), alerts: new Alerts(() => []), approver: () => ({ reachable: () => true, channel: () => "discord", confirm: async () => (asked++, { yes: true, who: "owner" }) }), quiet: () => true });
    const run = runs.start({ name: "nan", command: [process.execPath, "-e", "console.log('loss=nan'); setTimeout(() => {}, 20000)"], actions: ["stop"] });
    const end = Date.now() + 8_000;
    while (!runs.get(run.id).notes.some((n) => n.text.startsWith("Quiet hours")) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(runs.get(run.id).notes.map((n) => n.text).join("\n")).toContain("Quiet hours: did not ask to stop it");
    expect(asked).toBe(0);
    expect(runs.get(run.id).status).toBe("running");
    runs.stopAll();
  });
});

describe("bottleneck warnings", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const base = (over: Partial<BottleneckInput> = {}): BottleneckInput => ({ queue: { slots: [{ model: "gpu/big", limit: 1, running: ["t0"] }], waiting: [] }, models: [{ id: "gpu/big", online: true }], awaiting: [], now, ...over });
  const waiting = (n: number, model = "gpu/big", wait: number | null = 60) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, model, priority: "normal" as const, position: i + 1, estimatedWaitSeconds: wait === null ? null : wait * (i + 1) }));

  it("finds nothing when the queue is short", () => {
    expect(findBottlenecks(base({ queue: { slots: [], waiting: waiting(2) } }))).toEqual([]);
  });

  it("names the model holding work up, with its slot limit", () => {
    expect(findBottlenecks(base({ queue: { slots: [{ model: "gpu/big", limit: 1, running: ["t0"] }], waiting: waiting(3) } }))).toEqual([
      { kind: "backlog", model: "gpu/big", text: "gpu/big is the bottleneck: 3 tasks wait, the last in about 3 min. It runs 1 at a time (queue.models in config.yaml)." },
    ]);
    expect(findBottlenecks(base({ queue: { slots: [], waiting: waiting(1, "gpu/big", 20 * 60) } }))[0]!.kind).toBe("backlog");
  });

  it("warns when work waits for a model that is not answering", () => {
    expect(findBottlenecks(base({ models: [{ id: "gpu/big", online: false }], queue: { slots: [], waiting: waiting(1) } }))).toEqual([{ kind: "offline", model: "gpu/big", text: "1 task waits for gpu/big, which is not answering." }]);
  });

  it("warns about a subscription that cannot take work, and approvals left waiting", () => {
    const usage: SubscriptionUsage = { enabled: true, available: false, hour: 5, day: 5, runsPerHour: 5, runsPerDay: 20, maxRunTimeMs: 1, resetsAt: "2026-12-17T13:00:00Z", reason: "5 of 5 runs this hour" };
    const found = findBottlenecks(base({ models: [{ id: "subscription/claude-code", online: false, usage }, { id: "subscription/codex-cli", online: false, usage: { ...usage, enabled: false } }], awaiting: [{ id: "a", updatedAt: "2026-12-17T09:00:00Z" }, { id: "b", updatedAt: "2026-12-17T11:30:00Z" }] }));
    expect(found.map((b) => b.text)).toEqual([
      "subscription/claude-code cannot take work: 5 of 5 runs this hour (until 2026-12-17T13:00:00Z).",
      "1 task has waited over 2 hours for your approval (the oldest 3 h). See annex list.",
    ]);
  });

  it("feeds a queue watcher", async () => {
    let found = [{ kind: "backlog" as const, model: "gpu/big", text: "gpu/big is the bottleneck." }];
    const sent: string[] = [];
    const watchers = new Watchers({ dataDir: tmp(), settings: [{ name: "queue", kind: "queue", every: 5, actions: [] }], alerts: new Alerts(() => [{ name: "t", send: async (t) => void sent.push(t) }]), resolveRepo: () => null, bottlenecks: () => found });
    await watchers.check("queue");
    found = [];
    await watchers.check("queue");
    expect(sent).toEqual(["Watcher queue: gpu/big is the bottleneck.", "Watcher queue: back to normal. No bottlenecks."]);
  });
});

describe("bottleneck route", () => {
  it("is for the owner only", async () => {
    const hono = new Hono<Env>();
    let principal: Principal = { kind: "owner" };
    hono.use("*", async (c, next) => (c.set("principal", principal), next()));
    bottleneckRoutes(() => [{ kind: "backlog", model: "gpu/big", text: "gpu/big is the bottleneck." }])(hono);
    expect(((await (await hono.request("/api/bottlenecks")).json()) as { bottlenecks: unknown[] }).bottlenecks).toHaveLength(1);
    principal = { kind: "named", name: "laptop" };
    expect((await hono.request("/api/bottlenecks")).status).toBe(403);
  });
});

describe("annex doctor checks for M3", () => {
  const tracker = (ok: boolean): Tracker => ({ kind: "mlflow", read: async () => ({ state: "running", metrics: {}, params: {} }), ping: async () => (ok ? "MLflow answers" : Promise.reject(new Error("MLflow could not be reached"))) });

  function deps(over: Partial<Parameters<typeof opsDoctorChecks>[0]> = {}) {
    const alerts = new Alerts(() => []);
    return { alerts, runs: new RunStore({ dataDir: tmp(), resolveRepo: () => null, trackers: () => ({}), alerts }), watchers: new Watchers({ dataDir: tmp(), settings: [], alerts, resolveRepo: () => null }), trackers: {}, trackerProblems: [], quietHours: null, bottlenecks: () => [], ...over };
  }

  it("reports bottlenecks, alerts, quiet hours, watchers, runs and trackers", async () => {
    const checks = await opsDoctorChecks(deps({ trackers: { mlflow: tracker(false) }, trackerProblems: ["Weights & Biases is set up but WANDB_API_KEY is empty"], quietHours: { from: "22:00", to: "07:00" }, now: () => at("23:00") }));
    expect(checks.map((c) => [c.name, c.ok])).toEqual([
      ["Bottlenecks", true],
      ["Alerts", null],
      ["Quiet hours", null],
      ["Watchers", null],
      ["Runs", null],
      ["Tracker mlflow", false],
      ["Trackers", false],
    ]);
    expect(checks.find((c) => c.name === "Quiet hours")!.detail).toBe("22:00 to 07:00, server time; quiet now, 0 alerts held.");
    expect(checks.find((c) => c.name === "Tracker mlflow")!.detail).toBe("MLflow could not be reached");
  });

  it("fails on a bottleneck, a watcher that sees a problem and alerts that could not be sent", async () => {
    const alerts = new Alerts(() => [{ name: "discord", send: async () => Promise.reject(new Error("401")) }]);
    await alerts.raise("Run a", "finished");
    const watchers = new Watchers({ dataDir: tmp(), settings: [{ name: "models", kind: "models", every: 5, actions: [] }], alerts, resolveRepo: () => null, models: { providers: () => [{ id: "gpu", baseUrl: "http://127.0.0.1:1", online: false, models: 0 }], slots: () => ({ router: "a", worker: "a", overseer: "a" }) } });
    await watchers.check("models");
    const checks = await opsDoctorChecks(deps({ alerts, watchers, bottlenecks: () => [{ kind: "offline", model: "gpu/big", text: "1 task waits for gpu/big, which is not answering." }] }));
    const byName = Object.fromEntries(checks.map((c) => [c.name, c]));
    expect(byName.Bottlenecks).toMatchObject({ ok: false, detail: "1 task waits for gpu/big, which is not answering." });
    expect(byName.Watchers).toMatchObject({ ok: false, detail: "models: Model servers not answering: gpu." });
    expect(byName.Alerts).toMatchObject({ ok: false, detail: "Recent alerts could not be sent: discord: 401; discord: 401" });
  });

  it("are added to GET /api/doctor after its own checks", async () => {
    const turn: TurnFn = async () => ({ content: "ok", toolCalls: [] });
    const home = tmp();
    const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"] } } });
    const reg = new Registry(cfg, async () => ["m"]);
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null });
    const assistant = createAssistant(chats, home, () => tmp());
    const app = createApp(cfg, reg, new TaskStore(reg, async () => "x", null), undefined, chats, { ...assistant, home }, undefined, undefined, null, undefined, undefined, undefined, { doctorChecks: async () => [{ name: "Bottlenecks", ok: true, detail: "None" }] });
    const { checks } = (await (await app.request("/api/doctor")).json()) as { checks: { name: string }[] };
    const names = checks.map((c) => c.name);
    expect(names.at(-1)).toBe("Bottlenecks");
    expect(names.indexOf("Discord")).toBeGreaterThan(-1);
    expect(names.indexOf("Discord")).toBeLessThan(names.indexOf("Bottlenecks"));
  });

  it("answers GET /api/doctor without a folder to work in, and says what is off", async () => {
    const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"] } } });
    const reg = new Registry(cfg, async () => ["m"]);
    await reg.refresh();
    const app = createApp(cfg, reg, new TaskStore(reg, async () => "x", null), undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, { doctorChecks: async () => [{ name: "Bottlenecks", ok: true, detail: "None" }] });
    const reply = await app.request("/api/doctor");
    expect(reply.status).toBe(200);
    const { checks } = (await reply.json()) as { checks: { name: string; ok: boolean | null; detail: string }[] };
    expect(checks.map((c) => c.name)).toEqual(["Models", "Worker", "Sandbox", "Chats", "Bottlenecks"]);
    expect(checks.find((c) => c.name === "Models")).toMatchObject({ ok: true });
    expect(checks.find((c) => c.name === "Chats")).toMatchObject({ ok: null, detail: expect.stringContaining("tasks.workspace") });
  });
});
