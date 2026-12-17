import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig, type Config } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { chatTurn, type ChatFn, type TurnFn, type Usage } from "../src/llm.js";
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

  it("counts local-only models as free", async () => {
    const { guard, run } = await setup({}, {});
    await run({ data: "local-only" });
    expect(guard.ledger.since(0)[0]).toMatchObject({ model: "home/small", cost: 0, costFrom: "free" });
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
