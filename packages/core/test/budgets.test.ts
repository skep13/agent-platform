import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig, type Config } from "../src/config.js";
import { estimateFailedCall } from "../src/failed-calls.js";
import { Guard, unmeteredSpendLimits } from "../src/guard.js";
import { EvalStore } from "../src/eval-store.js";
import { EvalRunner } from "../src/evals.js";
import { JobQueue } from "../src/queue.js";
import { chatTurn, ToolsUnsupportedError, type AgentMessage, type ChatFn, type TurnFn, type Usage } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore, type Task, type TaskEvent, type TaskOptions } from "../src/tasks.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
  { id: "spare", baseUrl: "http://spare.test/v1" },
];

const SERVED: Record<string, string[]> = { home: ["small"], cloud: ["big"], spare: ["alt"] };

const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "spare/alt": { roles: ["worker"], score: 0.5 },
  "cloud/big": { roles: ["worker"], score: 0.9 },
};

const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 10, 12);

function waitFor(store: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const t = store.get(id)!;
      if (t.status !== "queued" && t.status !== "running") resolve(t);
      else setTimeout(check, 5);
    };
    check();
  });
}

interface Setup {
  config: Config;
  registry: Registry;
  guard: Guard;
  store: TaskStore;
  sent: string[];
  clock: { now: number };
  ledger: string;
  run: (options?: TaskOptions, by?: Parameters<TaskStore["create"]>[2]) => Promise<Task>;
}

async function setup(extra: Record<string, unknown> = {}, usage: Record<string, Usage | undefined> = {}): Promise<Setup> {
  const config = normalizeConfig({ providers: PROVIDERS, models: MODELS, ...extra });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const clock = { now: START };
  const ledger = join(mkdtempSync(join(tmpdir(), "annex-budget-data-")), "usage.jsonl");
  const guard = new Guard(() => registry.list(), config, ledger, () => clock.now);
  const sent: string[] = [];
  const chat: ChatFn = async (req) => {
    const id = `${req.provider.id}/${req.model}`;
    sent.push(id);
    const reported = usage[id];
    if (reported) req.onUsage?.(reported);
    if (req.messages[0]!.content.includes("oversee")) return '{"verdict":"approve","notes":""}';
    return "answer";
  };
  const store = new TaskStore(registry, chat, null, undefined, undefined, undefined, undefined, guard);
  const run = async (options?: TaskOptions, by?: Parameters<TaskStore["create"]>[2]) => waitFor(store, store.create("Say hello", options, by).id);
  return { config, registry, guard, store, sent, clock, ledger, run };
}

const workerOf = (task: Task) => task.events.findLast((e) => e.type === "assigned" && e.role === "worker");
const budgetEvents = (task: Task) => task.events.filter((e): e is Extract<TaskEvent, { type: "budget" }> => e.type === "budget");
const failure = (task: Task) => (task.events.at(-1) as { error?: string }).error;

describe("install-wide data policy", () => {
  it("applies dataPolicy to tasks that do not name a level", async () => {
    const { sent, run } = await setup({ dataPolicy: "local-only" });
    expect(workerOf(await run())).toMatchObject({ model: "home/small" });
    expect(sent.every((m) => m.startsWith("home/"))).toBe(true);
  });

  it("lets a named token tighten it but not loosen it, while the owner may choose per task", async () => {
    const { run } = await setup({ dataPolicy: "local-only" });
    const phone = { kind: "named", name: "phone" } as const;
    expect(workerOf(await run({ data: "allow" }, phone))).toMatchObject({ model: "home/small" });
    expect(workerOf(await run({ data: "allow" }))).toMatchObject({ model: "cloud/big" });
  });
});

describe("spend tracking", () => {
  it("records provider-reported tokens and cost per call, in the file too", async () => {
    const { guard, run, ledger } = await setup({}, { "cloud/big": { inputTokens: 100, outputTokens: 20, cost: 0.25 } });
    await run();
    const status = guard.status();
    expect(status.overall.month).toEqual({ calls: 1, spend: 0.25, unknownCost: 0, tokens: 120, unknownTokens: 0 });
    expect(status.providers.cloud!.day.spend).toBe(0.25);
    const saved = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(saved).toEqual([expect.objectContaining({ provider: "cloud", model: "cloud/big", by: "owner", inputTokens: 100, outputTokens: 20, cost: 0.25, costFrom: "provider" })]);
    if (process.platform !== "win32") expect(statSync(ledger).mode & 0o777).toBe(0o600);
  });

  it("counts a call with no reported cost as unknown, never as zero", async () => {
    const { guard, run } = await setup({}, { "cloud/big": { inputTokens: 10, outputTokens: 5 } });
    await run();
    await run();
    expect(guard.status().overall.month).toMatchObject({ calls: 2, spend: 0, unknownCost: 2, tokens: 30 });
    expect(guard.ledger.since(0).every((e) => e.cost === null && e.costFrom === null)).toBe(true);
  });

  it("works out the cost from the owner's price when the provider sends only tokens", async () => {
    const { guard, run } = await setup({ providers: [PROVIDERS[0], { ...PROVIDERS[1], price: { input: 2, output: 10 } }, PROVIDERS[2]] }, { "cloud/big": { inputTokens: 1_000_000, outputTokens: 100_000 } });
    await run();
    expect(guard.ledger.since(0)[0]).toMatchObject({ cost: 3, costFrom: "price" });
  });

  it("prices cached input apart when the owner gives those prices, and at the input price when not", async () => {
    const usage = { "cloud/big": { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 600_000, cacheWriteTokens: 200_000 } };
    const priced = async (price: Record<string, number>) => {
      const { guard, run } = await setup({ providers: [PROVIDERS[0], { ...PROVIDERS[1], price }, PROVIDERS[2]] }, usage);
      await run();
      return guard.ledger.since(0)[0]!.cost;
    };
    expect(await priced({ input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 })).toBeCloseTo(2 + 0.6 + 2.5);
    expect(await priced({ input: 10, output: 50 })).toBe(10);
    expect(() => normalizeConfig({ providers: [{ ...PROVIDERS[1], price: { input: 1, output: 1, cacheRead: -1 } }] })).toThrow(/price must be/);
  });

  it("records the tokens of a call that fails after the model was paid for them", async () => {
    const { guard } = await setup();
    const paidThenFailed: TurnFn = async (req) => {
      req.onUsage?.({ inputTokens: 40, outputTokens: 2, cost: 0.1 });
      throw new Error("the model refused this request");
    };
    const job = { data: "allow", by: "owner", ref: "job" } as const;
    const provider = { id: "cloud", baseUrl: "http://cloud.test/v1" };
    await expect(guard.turnFn(paidThenFailed, job)({ provider, model: "big", messages: [] })).rejects.toThrow(/refused/);
    await expect(guard.turnFn(async () => Promise.reject(new Error("offline")), job)({ provider, model: "big", messages: [] })).rejects.toThrow(/offline/);
    expect(guard.ledger.since(0)).toEqual([expect.objectContaining({ inputTokens: 40, outputTokens: 2, cost: 0.1 })]);
  });

  it("counts local-only models as free", async () => {
    const { guard, run } = await setup({}, {});
    await run({ data: "local-only" });
    expect(guard.ledger.since(0)[0]).toMatchObject({ model: "home/small", cost: 0, costFrom: "free" });
  });

  it("charges a local-only model the price the owner set on it", async () => {
    const { guard, run } = await setup({ providers: [{ ...PROVIDERS[0], price: { input: 5, output: 5 } }, PROVIDERS[1], PROVIDERS[2]] }, { "home/small": { inputTokens: 1_000_000, outputTokens: 0 } });
    await run({ data: "local-only" });
    expect(guard.ledger.since(0)[0]).toMatchObject({ model: "home/small", cost: 5, costFrom: "price" });
  });

  it("starts the next entry on a new line when the last line was torn, so nothing is lost after a restart", async () => {
    const { config, registry, guard, run, ledger, clock } = await setup({}, { "cloud/big": { cost: 3 } });
    await run();
    appendFileSync(ledger, JSON.stringify(guard.ledger.since(0)[0]).slice(0, 30));
    const restarted = new Guard(() => registry.list(), config, ledger, () => clock.now);
    restarted.record({ id: "cloud/big", provider: "cloud", data: "allow" }, { data: "allow", by: "owner", ref: "next" }, { cost: 5 });
    const again = new Guard(() => registry.list(), config, ledger, () => clock.now);
    expect(again.status().overall.month).toMatchObject({ calls: 2, spend: 8 });
    expect(again.status().ledgerProblem).toMatch(/1 line of .*usage\.jsonl could not be read/);
  });

  it.skipIf(process.platform === "win32")("makes an existing usage file private", () => {
    const ledger = join(mkdtempSync(join(tmpdir(), "annex-budget-mode-")), "usage.jsonl");
    writeFileSync(ledger, "");
    chmodSync(ledger, 0o644);
    new Guard(() => [], normalizeConfig({}), ledger);
    expect(statSync(ledger).mode & 0o777).toBe(0o600);
  });

  it("keeps this month's usage across a restart and reports lines it cannot read", async () => {
    const { config, registry, guard, run, ledger, clock } = await setup({}, { "cloud/big": { cost: 1 } });
    await run();
    appendFileSync(ledger, "not json\n");
    appendFileSync(ledger, `${JSON.stringify({ ...guard.ledger.since(0)[0], at: new Date(START - 40 * DAY_MS).toISOString() })}\n`);
    const again = new Guard(() => registry.list(), config, ledger, () => clock.now);
    expect(again.status().overall.month).toMatchObject({ calls: 1, spend: 1 });
    expect(again.status().ledgerProblem).toMatch(/1 line of .*usage\.jsonl could not be read/);
  });
});

describe("budgets", () => {
  it("leaves an install with no budgets unlimited", async () => {
    const { run } = await setup({}, { "cloud/big": { cost: 1000 } });
    for (let i = 0; i < 3; i++) expect(workerOf(await run())).toMatchObject({ model: "cloud/big" });
  });

  it("warns on the timeline at the threshold and again when the limit is reached", async () => {
    const { run, guard } = await setup({ budgets: { monthly: 1 } }, { "cloud/big": { cost: 0.45 } });
    expect(budgetEvents(await run())).toEqual([]);
    expect(budgetEvents(await run())).toEqual([expect.objectContaining({ scope: "overall", limit: "monthly", phase: "warning", of: 1 })]);
    expect(budgetEvents(await run())).toEqual([expect.objectContaining({ scope: "overall", limit: "monthly", phase: "reached", used: 1.35 })]);
    expect(guard.status().overall.state).toBe("over");
  });

  it("falls back to free and local models once the monthly budget is used up", async () => {
    const { run, sent } = await setup({ budgets: { monthly: 1 } }, { "cloud/big": { cost: 1.2 } });
    expect(workerOf(await run())).toMatchObject({ model: "cloud/big" });
    sent.length = 0;
    const next = await run();
    expect(next.status).toBe("awaiting_approval");
    expect(workerOf(next)).toMatchObject({ model: "home/small" });
    expect(sent).toEqual(["home/small"]);
  });

  it("refuses work instead when onLimit is refuse", async () => {
    const { run, sent } = await setup({ budgets: { monthly: 1, onLimit: "refuse" } }, { "cloud/big": { cost: 1.2 } });
    await run();
    sent.length = 0;
    const next = await run();
    expect(next.status).toBe("failed");
    expect(failure(next)).toMatch(/No worker model may take this job: the monthly budget for overall \(1\.00\) is used up \(1\.20 used\)/);
    expect(sent).toEqual([]);
  });

  it("stops only the provider whose own budget is used up", async () => {
    const { run } = await setup({ budgets: { providers: { cloud: { monthly: 1 } } } }, { "cloud/big": { cost: 1 } });
    await run();
    expect(workerOf(await run())).toMatchObject({ model: "spare/alt" });
  });

  it("starts a new daily budget the next day (UTC)", async () => {
    const { run, clock } = await setup({ budgets: { daily: 1 } }, { "cloud/big": { cost: 1 } });
    await run();
    expect(workerOf(await run())).toMatchObject({ model: "home/small" });
    clock.now += DAY_MS;
    expect(workerOf(await run())).toMatchObject({ model: "cloud/big" });
  });

  it("stops a task mid-way: once the worker spends the budget, the paid overseer is skipped and the answer kept", async () => {
    const models = { ...MODELS, "cloud/big": { roles: ["worker", "overseer"], score: 0.9 } };
    const { run, sent } = await setup({ models, budgets: { monthly: 1, onLimit: "refuse" } }, { "cloud/big": { cost: 1 } });
    const task = await run();
    expect(task.status).toBe("awaiting_approval");
    expect(sent).toEqual(["cloud/big"]);
    expect(task.events.some((e) => e.type === "review")).toBe(false);
  });

  it("holds a named token to its own token limit and leaves the owner and other tokens alone", async () => {
    const { run } = await setup({ budgets: { tokens: { phone: { dailyTokens: 100, monthly: 50 } } } }, { "cloud/big": { inputTokens: 80, outputTokens: 40 }, "home/small": { inputTokens: 1, outputTokens: 1 } });
    const phone = { kind: "named", name: "phone" } as const;
    expect(workerOf(await run(undefined, phone))).toMatchObject({ model: "cloud/big" });
    const refused = await run(undefined, phone);
    expect(refused.status).toBe("failed");
    expect(failure(refused)).toMatch(/the daily token limit for token phone \(100\) is used up \(120 used\)/);
    expect(workerOf(await run())).toMatchObject({ model: "cloud/big" });
    expect(workerOf(await run(undefined, { kind: "named", name: "laptop" }))).toMatchObject({ model: "cloud/big" });
  });

  it("matches token budgets to token names whatever their case", async () => {
    const { run } = await setup({ budgets: { tokens: { Phone: { dailyTokens: 100 } } } }, { "cloud/big": { inputTokens: 80, outputTokens: 40 } });
    await run(undefined, { kind: "named", name: "phone" });
    const refused = await run(undefined, { kind: "named", name: "phone" });
    expect(failure(refused)).toMatch(/the daily token limit for token phone \(100\) is used up/);
  });

  it("keeps the worker's answer when the budget stops the rework the reviewer asked for", async () => {
    const config = normalizeConfig({ providers: PROVIDERS, models: { "cloud/big": { roles: ["worker", "overseer"], score: 0.9 } }, budgets: { monthly: 1 } });
    const registry = new Registry(config, async (p) => (p.id === "cloud" ? ["big"] : []));
    await registry.refresh();
    const guard = new Guard(() => registry.list(), config, null);
    const sent: string[] = [];
    const chat: ChatFn = async (req) => {
      sent.push(`${req.provider.id}/${req.model}`);
      req.onUsage?.({ cost: 0.6 });
      return req.messages[0]!.content.includes("oversee") ? '{"verdict":"revise","notes":"more"}' : "the worker answer";
    };
    const store = new TaskStore(registry, chat, null, undefined, undefined, undefined, undefined, guard);
    const task = await waitFor(store, store.create("Say hello").id);
    expect(sent).toEqual(["cloud/big", "cloud/big"]);
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toBe("the worker answer");
    expect(task.events).toContainEqual(expect.objectContaining({ type: "skipped", role: "worker", model: "cloud/big", reason: expect.stringMatching(/^Not sent to cloud\/big: the monthly budget for overall \(1\.00\) is used up \(1\.20 used\)\. The changes the reviewer asked for were not finished/) }));
  });

  it("keeps the latest answer when the budget stops a second review", async () => {
    const config = normalizeConfig({ providers: PROVIDERS, models: { "home/small": { roles: ["worker"], score: 0.3 }, "cloud/big": { roles: ["overseer"], score: 0.9 } }, budgets: { monthly: 1 } });
    const registry = new Registry(config, async (p) => (p.id === "spare" ? [] : SERVED[p.id] ?? []));
    await registry.refresh();
    const guard = new Guard(() => registry.list(), config, null);
    let drafts = 0;
    const chat: ChatFn = async (req) => {
      if (req.provider.id === "cloud") {
        req.onUsage?.({ cost: 1 });
        return '{"verdict":"revise","notes":"more"}';
      }
      drafts++;
      return `draft ${drafts}`;
    };
    const store = new TaskStore(registry, chat, null, undefined, undefined, undefined, undefined, guard);
    const task = await waitFor(store, store.create("Say hello").id);
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toBe("draft 2");
    expect(task.events).toContainEqual(expect.objectContaining({ type: "skipped", role: "overseer", model: "cloud/big", reason: expect.stringContaining("The review is skipped") }));
  });
});

describe("budget settings", () => {
  it("checks every value and keeps today's defaults", () => {
    expect(normalizeConfig({}).budgets).toEqual({ warnAt: 0.8, onLimit: "fallback", providers: {}, tokens: {} });
    const ok = normalizeConfig({ providers: [{ id: "a", baseUrl: "http://a.test" }], budgets: { monthly: 10, dailyTokens: 5000, warnAt: 0.5, providers: { a: { daily: 1 } }, tokens: { phone: { monthlyTokens: 9 } } } });
    expect(ok.budgets).toMatchObject({ monthly: 10, dailyTokens: 5000, warnAt: 0.5, providers: { a: { daily: 1 } }, tokens: { phone: { monthlyTokens: 9 } } });
    expect(() => normalizeConfig({ budgets: { monthly: -1 } })).toThrow(/budgets\.monthly must be an amount of 0 or more/);
    expect(() => normalizeConfig({ budgets: { dailyTokens: 1.5 } })).toThrow(/budgets\.dailyTokens must be a whole number/);
    expect(() => normalizeConfig({ budgets: { yearly: 1 } })).toThrow(/budgets\.yearly is not a known setting/);
    expect(() => normalizeConfig({ budgets: { warnAt: 80 } })).toThrow(/budgets\.warnAt must be a fraction/);
    expect(() => normalizeConfig({ budgets: { onLimit: "stop" } })).toThrow(/budgets\.onLimit must be "fallback" or "refuse"/);
    expect(() => normalizeConfig({ budgets: { providers: { nope: { monthly: 1 } } } })).toThrow(/budgets\.providers\.nope names no provider/);
    expect(() => normalizeConfig({ budgets: { tokens: { owner: { monthly: 1 } } } })).toThrow(/budgets\.tokens\.owner is not a token name/);
    expect(() => normalizeConfig({ budgets: { tokens: { __proto__x: { monthly: 1 } } } })).toThrow(/is not a token name/);
    expect(() => normalizeConfig({ budgets: { tokens: { Owner: { monthly: 1 } } } })).toThrow(/budgets\.tokens\.Owner is not a token name/);
    expect(() => normalizeConfig({ budgets: { tokens: { phone: { monthly: 1 }, PHONE: { daily: 1 } } } })).toThrow(/budgets\.tokens\.PHONE is given twice/);
    expect(() => normalizeConfig({ providers: [{ id: "a", baseUrl: "http://a.test", price: { input: 1 } }] })).toThrow(/providers\[0\]\.price must be \{ input, output \}/);
  });
});

describe("budgets over the API", () => {
  async function api() {
    const s = await setup({ budgets: { monthly: 5, tokens: { phone: { dailyTokens: 1000 } } } }, { "cloud/big": { inputTokens: 10, outputTokens: 10, cost: 0.5 } });
    const auth = new Auth(mkdtempSync(join(tmpdir(), "annex-budget-auth-")));
    const app = createApp(s.config, s.registry, s.store, auth);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const call = (path: string, token: string, method = "GET", body?: unknown) =>
      app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const named = async (name: string) => ((await (await call("/api/tokens", owner, "POST", { name })).json()) as { token: string }).token;
    return { ...s, call, owner, named };
  }

  it("shows budgets and everyone's spend to the owner only", async () => {
    const { call, owner, named, run } = await api();
    await run();
    const phone = await named("phone");
    expect((await call("/api/budgets", phone)).status).toBe(403);
    const res = await call("/api/budgets", owner);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { settings: { monthly: number }; status: { overall: { month: { spend: number } } } };
    expect(body.settings.monthly).toBe(5);
    expect(body.status.overall.month.spend).toBe(0.5);
  });

  it("charges a message on someone else's task to the token that sent it", async () => {
    const { call, owner, named, store, sent, guard } = await api();
    const phone = await named("phone");
    const first = (await (await call("/api/tasks", phone, "POST", { prompt: "hi" })).json()) as Task;
    await waitFor(store, first.id);
    const ownerTask = (await (await call("/api/tasks", owner, "POST", { prompt: "owner job" })).json()) as Task;
    await waitFor(store, ownerTask.id);
    const phoneTask = (await (await call("/api/tasks", phone, "POST", { prompt: "phone job" })).json()) as Task;
    await waitFor(store, phoneTask.id);
    expect(guard.ledger.since(0).map((e) => e.by)).toEqual(["phone", "owner", "phone"]);
    const res = await call(`/api/tasks/${phoneTask.id}/message`, owner, "POST", { note: "longer please" });
    expect(res.status).toBe(200);
    expect((await waitFor(store, phoneTask.id)).status).toBe("awaiting_approval");
    expect(guard.ledger.since(0).at(-1)).toMatchObject({ by: "owner", job: phoneTask.id });
    const tight = await api();
    const phone2 = await tight.named("phone");
    const ownerJob = (await (await tight.call("/api/tasks", tight.owner, "POST", { prompt: "owner job" })).json()) as Task;
    await waitFor(tight.store, ownerJob.id);
    for (let i = 0; i < 50; i++) tight.guard.record({ id: "cloud/big", provider: "cloud", data: "allow" }, { data: "allow", by: "phone", ref: "filler" }, { inputTokens: 10, outputTokens: 10 });
    const before = tight.sent.length;
    const refused = await tight.call(`/api/tasks/${ownerJob.id}/message`, phone2, "POST", { note: "write much more" });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: string }).error).toMatch(/the daily token limit for token phone \(1000\) is used up/);
    expect(tight.sent.length).toBe(before);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("shows a named token budget events and refusals for its own scope only", async () => {
    const s = await setup({ budgets: { monthly: 1, onLimit: "refuse", tokens: { phone: { dailyTokens: 25 } } } }, { "cloud/big": { inputTokens: 10, outputTokens: 10, cost: 0.9 } });
    const phoneTask = await s.run(undefined, { kind: "named", name: "phone" });
    expect(budgetEvents(phoneTask).map((e) => e.scope)).toEqual(["token phone"]);
    const laptopTask = await s.run(undefined, { kind: "named", name: "laptop" });
    expect(workerOf(laptopTask)).toMatchObject({ model: "cloud/big" });
    expect(budgetEvents(laptopTask)).toEqual([]);
    const refused = await s.run(undefined, { kind: "named", name: "laptop" });
    expect(failure(refused)).toMatch(/No worker model may take this job: the monthly budget for overall is used up\./);
    expect(failure(refused)).not.toMatch(/1\.00|1\.80/);
    const ownerRefused = await s.run();
    expect(failure(ownerRefused)).toMatch(/the monthly budget for overall \(1\.00\) is used up \(1\.80 used\)/);
  });

  it("shows a named token only its own usage", async () => {
    const { call, owner, named, run } = await api();
    const phone = await named("phone");
    await named("laptop");
    await run();
    await run(undefined, { kind: "named", name: "phone" });
    await run(undefined, { kind: "named", name: "laptop" });
    const mine = (await (await call("/api/usage", phone)).json()) as Record<string, unknown>;
    expect(mine).toMatchObject({ token: "phone", limits: { dailyTokens: 1000 }, month: { calls: 1, spend: 0.5, tokens: 20 } });
    expect(JSON.stringify(mine)).not.toMatch(/laptop|owner/);
    const all = (await (await call("/api/usage", owner)).json()) as { month: { calls: number }; tokens: Record<string, unknown>; owner: { month: { calls: number } } };
    expect(all.month.calls).toBe(3);
    expect(all.owner.month.calls).toBe(1);
    expect(Object.keys(all.tokens)).toEqual(["laptop", "phone"]);
  });
});

describe("chats", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

  async function chatSetup(extra: Record<string, unknown> = {}) {
    const workspace = mkdtempSync(join(tmpdir(), "annex-budget-repo-"));
    git(workspace, "init", "-q", "-b", "main");
    writeFileSync(join(workspace, "a.txt"), "a\n");
    git(workspace, "add", "-A");
    git(workspace, "commit", "-q", "-m", "start");
    const home = mkdtempSync(join(tmpdir(), "annex-budget-home-"));
    const config = normalizeConfig({ server: { auth: "off" }, providers: PROVIDERS, models: MODELS, ...extra });
    const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
    await registry.refresh();
    const sent: string[] = [];
    const turn: TurnFn = async (req) => (sent.push(`${req.provider.id}/${req.model}`), { content: "hi", toolCalls: [], usage: { cost: 2 } });
    const guard = new Guard(() => registry.list(), config, null);
    const tasks = new TaskStore(registry, async () => "", null, undefined, undefined, { turn, workspace, repos: [] }, undefined, guard);
    const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sbx"), repos: () => tasks.repos(), resolveRepo: (g) => tasks.resolveRepo(g), guard });
    const app = createApp(config, registry, tasks, undefined, chats);
    const api = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
    };
    return { api, chats, sent, guard };
  }

  it("picks a chat's model under its data policy and refuses one the policy does not allow", async () => {
    const { api } = await chatSetup();
    const made = await api("POST", "/api/chats", { data: "local-only" });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ model: "home/small", data: "local-only" });
    const moved = await api("POST", `/api/chats/${made.json.id}/model`, { model: "cloud/big" });
    expect(moved.status).toBe(400);
    expect(moved.json.error).toMatch(/cloud\/big cannot be used in this chat: this job's data policy is local-only/);
    expect((await api("POST", "/api/chats", { data: "secret" })).status).toBe(400);
  });

  it("records a chat's spend and moves it to a free model once the budget is used up", async () => {
    const { api, chats, sent, guard } = await chatSetup({ budgets: { monthly: 1 } });
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    expect(await chats.ask(id, "hello")).toBe("hi");
    expect(guard.status().overall.month.spend).toBe(2);
    expect(await chats.ask(id, "again")).toBe("hi");
    expect(sent).toEqual(["cloud/big", "home/small"]);
    expect((await api("GET", `/api/chats/${id}`)).json.chat.model).toBe("home/small");
  });
});

describe("usage in streamed replies", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  it("reads the usage a provider puts in its last streamed chunk", async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hel" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "lo" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2, cost: 0.01 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const streamed: string[] = [];
    const turn = await chatTurn({ provider: { id: "loop", baseUrl: `http://127.0.0.1:${port}/v1` }, model: "m", messages: [{ role: "user", content: "hi" }], onText: (t) => streamed.push(t) });
    expect(turn.content).toBe("hello");
    expect(turn.usage).toEqual({ inputTokens: 7, outputTokens: 2, cost: 0.01 });
  });
});

describe("usage in streamed replies, chunk by chunk", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  const streamed = async (chunks: string[]) => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const chunk of chunks) res.write(`data: ${chunk}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    return (await chatTurn({ provider: { id: "loop", baseUrl: `http://127.0.0.1:${port}/v1` }, model: "m", messages: [{ role: "user", content: "hi" }], onText: () => undefined })).usage;
  };
  const text = (content: string) => JSON.stringify({ choices: [{ delta: { content } }] });

  it("keeps usage from an earlier chunk when a later one is empty", async () => {
    expect(await streamed([JSON.stringify({ choices: [{ delta: { content: "a" } }], usage: { prompt_tokens: 7, completion_tokens: 2, cost: 0.01 } }), JSON.stringify({ choices: [], usage: {} })])).toEqual({ inputTokens: 7, outputTokens: 2, cost: 0.01 });
  });

  it("keeps the fields a later partial chunk leaves out", async () => {
    expect(await streamed([JSON.stringify({ choices: [{ delta: { content: "a" } }], usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.2 } }), JSON.stringify({ choices: [{ delta: { content: "b" } }], usage: { completion_tokens: 2 } })])).toEqual({ inputTokens: 3, outputTokens: 2, cost: 0.2 });
  });

  it("ignores null usage and a malformed last chunk", async () => {
    expect(await streamed([JSON.stringify({ choices: [{ delta: { content: "a" } }], usage: null }), JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } }), "{not json"])).toEqual({ inputTokens: 3, outputTokens: 4 });
    expect(await streamed([text("a")])).toBeUndefined();
  });
});

describe("evals and budgets", () => {
  async function evalSetup(budgets: Record<string, unknown>) {
    const dataDir = mkdtempSync(join(tmpdir(), "annex-budget-eval-"));
    const config = normalizeConfig({ dataDir, providers: [{ id: "cloud", baseUrl: "http://cloud.test/v1" }], budgets });
    const registry = new Registry(config, async () => ["big"]);
    await registry.refresh();
    const guard = new Guard(() => registry.list(), config, null);
    const calls: string[] = [];
    const turn: TurnFn = async (req) => (calls.push(req.model), { content: "WRONG", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1, cost: 0.5 } });
    const runner = new EvalRunner(registry, new EvalStore(dataDir), new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 }), undefined, turn, guard);
    return { guard, runner, calls };
  }

  it("records eval calls in the ledger as the owner's, under the run's id", async () => {
    const { guard, runner } = await evalSetup({});
    const run = runner.start({ models: ["cloud/big"], skill: "answer" });
    await runner.wait(run.id);
    const entries = guard.ledger.since(0);
    expect(entries.length).toBe(run.total);
    expect(entries.every((e) => e.by === "owner" && e.job === run.id && e.cost === 0.5)).toBe(true);
  });

  it("stops sending eval tasks once a spend limit is reached", async () => {
    const { runner, calls } = await evalSetup({ monthly: 1, onLimit: "refuse" });
    const run = runner.start({ models: ["cloud/big"], skill: "answer" });
    await runner.wait(run.id);
    expect(calls.length).toBe(2);
    expect(run.results[0]!.errors).toBe(run.total - 2);
    expect(run.events).toContainEqual(expect.objectContaining({ type: "failed", error: expect.stringMatching(/was not sent: Not sent to cloud\/big: the monthly budget for overall \(1\.00\) is used up/) }));
  });
});

describe("a budget for one task", () => {
  const PAID = { "cloud/big": { inputTokens: 100, outputTokens: 20, cost: 0.25 } };
  const named = { kind: "named", name: "phone" } as const;

  it("stops the task's paid calls once its spend is used, says so on the timeline, and leaves other tasks alone", async () => {
    const { run, sent, store } = await setup({ slots: { worker: "cloud/big", overseer: "cloud/big" } }, PAID);
    const task = await run({ budget: { spend: 0.25 } });
    expect(budgetEvents(task)).toEqual([expect.objectContaining({ scope: "this task", limit: "taskSpend", phase: "reached", used: 0.25, of: 0.25 })]);
    store.message(task.id, "Shorter");
    const revised = await waitFor(store, task.id);
    expect(sent.filter((m) => m === "cloud/big")).toHaveLength(1);
    expect(revised.events.some((e) => e.type === "assigned" && e.model === "home/small")).toBe(true);
    expect(workerOf(await run())).toMatchObject({ model: "cloud/big" });
  });

  it("stops free models too at its token limit, and names the limit", async () => {
    const { run } = await setup({}, { "home/small": { inputTokens: 90, outputTokens: 20 }, "cloud/big": { inputTokens: 90, outputTokens: 20, cost: 0.1 } });
    const task = await run({ data: "local-only", budget: { tokens: 0 } });
    expect(task.status).toBe("failed");
    expect(failure(task)).toContain("the token budget for this task (0) is used up (0 used)");
  });

  it("counts the task's use from earlier months and before a restart", async () => {
    const { registry, config, ledger, clock, guard } = await setup({}, PAID);
    const job = { data: "allow", by: "owner", ref: "long-task", budget: { spend: 1 } } as const;
    const model = registry.list().find((m) => m.id === "cloud/big")!;
    guard.record(model, job, { inputTokens: 1, outputTokens: 1, cost: 1.5 });
    clock.now += 40 * 86_400_000;
    expect(guard.refusal(model, job)?.reason).toContain("the spend budget for this task (1.00) is used up (1.50 used)");
    const reopened = new Guard(() => registry.list(), config, ledger, () => clock.now);
    expect(reopened.refusal(model, job)?.kind).toBe("budget");
    expect(reopened.refusal(model, { ...job, ref: "other" })).toBeNull();
  });

  it("refuses more paid calls when an earlier one had no known cost or tokens", async () => {
    const { registry, guard } = await setup();
    const model = registry.list().find((m) => m.id === "cloud/big")!;
    const job = { data: "allow", by: "owner", ref: "t" } as const;
    guard.record(model, job, undefined);
    expect(guard.refusal(model, { ...job, budget: { spend: 5 } })?.reason).toMatch(/spend budget for this task \(5\.00\) cannot be kept: 1 earlier call had no known cost/);
    expect(guard.refusal(model, { ...job, budget: { tokens: 5 } })?.reason).toMatch(/token budget for this task \(5\) cannot be kept: 1 earlier call had no known tokens/);
    expect(guard.refusal(registry.list().find((m) => m.id === "home/small")!, { ...job, budget: { spend: 5 } })).toBeNull();
    expect(guard.refusal(model, job)).toBeNull();
  });

  describe("calls that fail and report no usage", () => {
    const job = { data: "allow", by: "owner", ref: "t" } as const;
    const request = { model: "big", messages: [{ role: "user" as const, content: "x".repeat(3500) }], maxTokens: 500 };
    const brokenStream = () => new Error("terminated");
    const httpError = (code: number) => new Error(`cloud/big: HTTP ${code} busy`);
    const connection = (code: string) => new TypeError("fetch failed", { cause: { code } });

    async function failing(budget: { spend?: number; tokens?: number } | undefined, error: () => Error, extra: Record<string, unknown> = {}) {
      const made = await setup({ providers: PROVIDERS.map((p) => (p.id === "cloud" ? { ...p, price: { input: 1000, output: 1000 } } : p)), ...extra });
      let calls = 0;
      const turn = made.guard.turnFn(async () => (calls++, Promise.reject(error())), { ...job, ...(budget ? { budget } : {}) });
      const provider = made.config.providers.find((p) => p.id === "cloud")!;
      const attempt = () => turn({ provider, ...request }).catch((e: Error) => e.message);
      return { ...made, attempt, calls: () => calls };
    }

    it("count for the task's budget with an estimate, over a restart, and for nothing else", async () => {
      const s = await failing({ tokens: 3000 }, brokenStream);
      const said = [await s.attempt(), await s.attempt(), await s.attempt(), await s.attempt()];
      expect(said.slice(0, 2)).toEqual(["terminated", "terminated"]);
      expect(said[3]).toMatch(/the token budget for this task \(3000\) is used up \(30\d\d used\)/);
      expect(s.calls()).toBe(2);
      const reopened = new Guard(() => s.registry.list(), s.config, s.ledger, () => s.clock.now);
      expect(reopened.refusal(s.registry.list().find((m) => m.id === "cloud/big")!, { ...job, budget: { tokens: 3000 } })?.kind).toBe("budget");
      expect(reopened.status().overall.month).toEqual({ calls: 0, spend: 0, unknownCost: 0, tokens: 0, unknownTokens: 0 });
      expect(s.guard.status().overall.month.calls).toBe(0);
    });

    it("cost what the price, or this month's calls to the model, say they would", async () => {
      const priced = await failing({ spend: 2 }, brokenStream);
      for (let i = 0; i < 5; i++) await priced.attempt();
      expect(priced.calls()).toBe(2);
      const learned = await failing({ spend: 2 }, brokenStream, { providers: PROVIDERS });
      learned.guard.record({ id: "cloud/big", provider: "cloud", data: "allow" }, { ...job, ref: "earlier" }, { inputTokens: 500, outputTokens: 500, cost: 1 });
      for (let i = 0; i < 5; i++) await learned.attempt();
      expect(learned.calls()).toBe(2);
      const unknown = await failing({ spend: 2 }, brokenStream, { providers: PROVIDERS });
      await unknown.attempt();
      expect(await unknown.attempt()).toContain("1 earlier call had no known cost");
    });

    it.each<[string, () => Error, number]>([
      ["a reply that broke off", brokenStream, 1505],
      ["an HTTP 503", () => httpError(503), 1005],
      ["an HTTP 408", () => httpError(408), 1505],
      ["an HTTP 429", () => httpError(429), 0],
      ["a request the model turned away", () => new ToolsUnsupportedError("tools"), 0],
      ["a server that was not there", () => connection("ECONNREFUSED"), 0],
      ["a connection that was cut", () => connection("ECONNRESET"), 1505],
    ])("count %s with about the tokens it can have used", async (_what, error, tokens) => {
      const s = await failing({ tokens: 100_000 }, error);
      await s.attempt();
      expect(s.guard.ledger.ofJob("t").tokens).toBe(tokens);
    });

    it("are counted once when the provider did say what they used", async () => {
      const s = await failing({ tokens: 100_000 }, brokenStream);
      const turn = s.guard.turnFn(async (req) => (req.onUsage?.({ inputTokens: 7, outputTokens: 3 }), Promise.reject(brokenStream())), { ...job, budget: { tokens: 100_000 } });
      await expect(turn({ provider: s.config.providers.find((p) => p.id === "cloud")!, ...request })).rejects.toThrow("terminated");
      expect(s.guard.ledger.ofJob("t").tokens).toBe(10);
    });

    it("count the pictures and the notes that went along", async () => {
      const messages: AgentMessage[] = [{ role: "system", content: "", notes: { text: "n".repeat(3500), level: "allow" } }, { role: "user", content: "", images: [{ mediaType: "image/png", base64: "" }] }];
      const used = (sent: AgentMessage[]) => estimateFailedCall(brokenStream(), { messages: sent, maxTokens: 0 }, 0)!.inputTokens;
      const bare = used([{ role: "system", content: "" }, { role: "user", content: "" }]);
      expect(used(messages) - bare).toBeGreaterThanOrEqual(1000 + 1600);
      const s = await failing({ tokens: 100_000 }, brokenStream);
      const turn = s.guard.turnFn(async () => Promise.reject(brokenStream()), { ...job, budget: { tokens: 100_000 } });
      await expect(turn({ provider: s.config.providers.find((p) => p.id === "cloud")!, model: "big", messages, maxTokens: 1 })).rejects.toThrow("terminated");
      expect(s.guard.ledger.ofJob("t").tokens).toBeGreaterThanOrEqual(1000 + 1600);
    });

    it("are not written for a job without a budget of its own", async () => {
      const s = await failing(undefined, brokenStream);
      await s.attempt();
      expect(existsSync(s.ledger)).toBe(false);
    });
  });

  it("is taken on POST /api/tasks, from a named token too, and nothing but whole amounts", async () => {
    const { config, registry, store } = await setup({ server: { auth: "off" } });
    const app = createApp(config, registry, store);
    const post = async (budget: unknown) => app.request("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi", budget }) });
    const made = await post({ spend: 0.5, tokens: 1000 });
    expect(made.status).toBe(201);
    expect(((await made.json()) as Task).options?.budget).toEqual({ spend: 0.5, tokens: 1000 });
    for (const bad of [{}, { spend: -1 }, { tokens: 1.5 }, { monthly: 1 }, 5, null, []]) {
      const refused = await post(bad);
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toMatch(/^budget/);
    }
    expect(() => normalizeConfig({ budgets: { spend: 1 } })).toThrow(/budgets\.spend is not a known setting/);
    const task = await waitFor(store, store.create("hi", { budget: { tokens: 0 } }, named).id);
    expect(failure(task)).toContain("(0) is used up");
  });
});

describe("start-up warnings", () => {
  it("names spend limits that cannot count a provider whose adapter reports no cost, until a price is set", () => {
    const providers = [{ id: "claude", kind: "anthropic", apiKeyEnv: "K" }, { id: "gem", kind: "google", apiKeyEnv: "K" }, { id: "open", baseUrl: "http://open.test/v1" }];
    const warnings = (raw: Record<string, unknown>) => {
      const config = normalizeConfig(raw);
      return unmeteredSpendLimits(config.providers, config.budgets, config.models);
    };
    expect(warnings({ providers, budgets: { providers: { claude: { daily: 1 }, open: { daily: 1 }, gem: { dailyTokens: 5 } } } })).toEqual([expect.stringMatching(/^budgets: the spend limit on providers\.claude cannot count the spend of provider claude: its anthropic adapter reports tokens but no cost and no price is set/)]);
    expect(warnings({ providers, budgets: { monthly: 5 } })).toHaveLength(2);
    expect(warnings({ providers })).toEqual([]);
    const price = { input: 1, output: 2 };
    expect(warnings({ providers: [{ ...providers[0], price }, providers[1]], models: { "gem/pro": { price } }, budgets: { monthly: 5 } })).toEqual([]);
  });
});
