import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { chat, chatTurn } from "../src/llm.js";
import { mkdtempSync, readFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig, SKILLS } from "../src/config.js";
import { EVAL_VERSION, evalTasks, grade } from "../src/eval-tasks.js";
import { EvalStore } from "../src/eval-store.js";
import { EvalRunner } from "../src/evals.js";
import { Registry, scoreFor, type Model } from "../src/registry.js";
import { JobQueue } from "../src/queue.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const tempDirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "annex-eval-"));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});
async function setup(settings = {}) {
  const config = normalizeConfig({ dataDir: temp(), providers: [{ id: "fake", baseUrl: "http://127.0.0.1:12345/v1" }], ...settings });
  const registry = new Registry(config, async () => ["right", "wrong"]);
  await registry.refresh();
  const store = new EvalStore(config.dataDir);
  const queue = new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 });
  return { config, registry, store, queue };
}
const correct = (prompt: string) => {
  const task = evalTasks.find((t) => t.prompt === prompt)!;
  const grader = task.grader;
  if (grader.kind === "exact" || grader.kind === "normalized") return grader.answer;
  if (grader.kind === "numeric") return String(grader.answer);
  if (grader.kind === "json") return JSON.stringify(grader.value);
  if (grader.kind === "facts") return grader.facts.join(" ");
  return grader.example;
};

describe("fixed deterministic tasks", () => {
  it("has six to ten unique tasks per skill", () => {
    expect(new Set(evalTasks.map((t) => t.id)).size).toBe(evalTasks.length);
    for (const skill of SKILLS) {
      const count = evalTasks.filter((t) => t.skill === skill).length;
      expect(count).toBeGreaterThanOrEqual(6);
      expect(count).toBeLessThanOrEqual(10);
    }
    for (const task of evalTasks) {
      expect(grade(correct(task.prompt), task.grader)).toBe(true);
      expect(grade("WRONG", task.grader)).toBe(false);
    }
  });
  it("normalizes text, checks whole numeric answers, JSON structure and required facts", () => {
    expect(grade("  BLUE\n sky ", { kind: "normalized", answer: "blue sky" })).toBe(true);
    expect(grade("3.1416", { kind: "numeric", answer: 3.14, tolerance: 0.01 })).toBe(true);
    expect(grade("3.14 rubbish", { kind: "numeric", answer: 3.14, tolerance: 0.01 })).toBe(false);
    expect(grade('{"b":2,"a":1}', { kind: "json", value: { a: 1, b: 2 } })).toBe(true);
    expect(grade('{"a":1}', { kind: "json", value: { a: 1, b: 2 } })).toBe(false);
    expect(grade("not json", { kind: "json", value: {} })).toBe(false);
    expect(grade("beta alpha", { kind: "facts", facts: ["alpha", "beta"] })).toBe(true);
    expect(grade("alphabet beta", { kind: "facts", facts: ["alpha", "beta"] })).toBe(false);
  });
  it("fails every task when the model only repeats the prompt", () => {
    for (const task of evalTasks) expect(grade(task.prompt, task.grader), task.id).toBe(false);
  });
  it("accepts a fenced or backticked reply and a trailing full stop on normalized text", () => {
    expect(grade("```json\n{\"a\":1}\n```", { kind: "json", value: { a: 1 } })).toBe(true);
    expect(grade("```\n120\n```", { kind: "numeric", answer: 120, tolerance: 0 })).toBe(true);
    expect(grade("`/ready`", { kind: "regex", pattern: "^/ready$", example: "/ready" })).toBe(true);
    expect(grade("No.", { kind: "normalized", answer: "no" })).toBe(true);
    expect(grade("No.", { kind: "exact", answer: "no" })).toBe(false);
    expect(grade("```\nno\n``` extra", { kind: "normalized", answer: "no" })).toBe(false);
  });
});

describe("review fixes", () => {
  it("keeps evaluating a model after a timeout its transport honors", async () => {
    const { registry, store, queue } = await setup();
    let calls = 0;
    const runner = new EvalRunner(registry, store, queue, async (req) => {
      if (calls++ === 0) return new Promise<string>((_, reject) => req.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      return correct(req.messages[1]!.content);
    });
    const run = runner.start({ models: ["fake/right"], skill: "answer", timeoutMs: 20 });
    await runner.wait(run.id);
    expect(calls).toBe(6);
    expect(run.results[0]).toMatchObject({ passed: 5, total: 6 });
    expect(run.status).toBe("completed");
  });
  it("runs a model's tasks concurrently up to its queue limit", async () => {
    const { registry, store } = await setup();
    const queue = new JobQueue({ perModel: 2, models: {}, agingMinutes: 0 });
    let inFlight = 0;
    let peak = 0;
    const runner = new EvalRunner(registry, store, queue, async (req) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return correct(req.messages[1]!.content);
    });
    const run = runner.start({ models: ["fake/right"], skill: "code" });
    await runner.wait(run.id);
    expect(peak).toBe(2);
    expect(run.results[0]).toMatchObject({ passed: 6, total: 6 });
    expect(run.completed).toBe(6);
  });
  it("ignores an unreadable stored run instead of breaking the registry", async () => {
    const { registry, store, queue, config } = await setup();
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/right"], skill: "code" });
    await runner.wait(run.id);
    writeFileSync(join(config.dataDir, "evals", EVAL_VERSION, "broken.json"), "{not json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const fresh = new Registry(config, async () => ["right"]);
      await fresh.refresh();
      expect(scoreFor(fresh.list()[0]!, "code")).toBe(1);
      expect(store.runs()).toHaveLength(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
  it("fills only the skills config leaves unset when config has no overall score", async () => {
    const { registry, store, queue } = await setup({ models: { "fake/right": { scores: { code: 0.3 } } } });
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/right"] });
    await runner.wait(run.id);
    const model = registry.list().find((m) => m.id === "fake/right")!;
    expect(scoreFor(model, "code")).toBe(0.3);
    expect(scoreFor(model, "answer")).toBe(1);
    expect(model.scoreSources).toEqual({ answer: "eval", code: "config", research: "eval", ops: "eval" });
    expect(model.scoreSource).toBe("default");
  });
  it.runIf(process.platform !== "win32")("accepts a data directory that is itself a symbolic link", async () => {
    const link = join(temp(), "data");
    symlinkSync(temp(), link);
    const { registry, store, queue } = await setup({ dataDir: link });
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/right"], skill: "ops" });
    await runner.wait(run.id);
    expect(run.status).toBe("completed");
    expect(registry.list().find((m) => m.id === "fake/right")!.scoreSources!.ops).toBe("eval");
  });
});

describe("eval runner and scores", () => {
  it("scores right ChatFn and wrong TurnFn replies, persists and fills slots", async () => {
    const { registry, store, queue } = await setup();
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/right"] });
    await runner.wait(run.id);
    expect(run.status).toBe("completed");
    expect(run.results.every((r) => r.score === 1 && r.passed === r.total && r.timeMs >= 0)).toBe(true);
    expect(new EvalStore(store.dataDir).runs()).toHaveLength(1);
    expect(registry.pick("worker", "code")?.id).toBe("fake/right");
    expect(registry.list().find((m) => m.id === "fake/right")!.scoreSources!.code).toBe("eval");
    const wrong = new EvalRunner(registry, store, queue, undefined, async () => ({ content: "WRONG", toolCalls: [], usage: { inputTokens: 2, outputTokens: 3, cost: 0.01 } }));
    const bad = wrong.start({ models: ["fake/wrong"], skill: "code" });
    await wrong.wait(bad.id);
    expect(bad.results[0]).toMatchObject({ score: 0, passed: 0, errors: 0, errored: false, inputTokens: 12, outputTokens: 18 });
    expect(bad.results[0]!.cost).toBeCloseTo(0.06);
  });
  it("honors config zero and overall score ahead of eval and ignores stale versions", async () => {
    const { registry, store, queue, config } = await setup({ models: { "fake/right": { score: 0.2, scores: { code: 0 } } } });
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/right"] });
    await runner.wait(run.id);
    const m = registry.list().find((m) => m.id === "fake/right")!;
    expect(scoreFor(m, "code")).toBe(0);
    expect(scoreFor(m, "answer")).toBe(0.2);
    expect(m.scoreSources!.answer).toBe("config");
    const staleDir = temp();
    const staleStore = new EvalStore(staleDir);
    staleStore.save({ ...run, version: "old" });
    const fresh = new Registry({ ...config, dataDir: staleDir, models: {} }, async () => ["right"]);
    await fresh.refresh();
    expect(scoreFor(fresh.list()[0]!, "code")).toBe(0.5);
    expect(staleStore.runs().find((r) => r.version === "old")!.stale).toBe(true);
    expect(EVAL_VERSION).not.toBe("old");
  });
  it("shares queue capacity, bounds non-cooperative calls and supports stopping", async () => {
    const { registry, store, queue } = await setup();
    const held = await queue.take("ordinary-task", "fake/right", "normal", new AbortController().signal);
    let calls = 0;
    let finish: (value: string) => void = () => undefined;
    const runner = new EvalRunner(registry, store, queue, async () => { calls++; return new Promise<string>((resolve) => { finish = resolve; }); });
    const run = runner.start({ models: ["fake/right"], skill: "answer", timeoutMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toBe(0);
    held();
    await runner.wait(run.id);
    expect(run.results[0]!.passed).toBe(0);
    expect(run.events.some((e) => e.type === "failed")).toBe(true);
    expect(calls).toBe(1);
    expect(queue.snapshot().slots[0]!.running).toHaveLength(1);
    finish("WRONG");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stopped = runner.start({ models: ["fake/right"], skill: "code" });
    runner.stop(stopped.id);
    await runner.wait(stopped.id);
    expect(stopped.status).toBe("stopped");
    expect(queue.snapshot().waiting).toHaveLength(0);
    expect(queue.snapshot().slots).toHaveLength(0);
  });
  it("runs all online models, preserves other skill scores, and never follows tool calls", async () => {
    const { registry, store, queue } = await setup();
    const runner = new EvalRunner(registry, store, queue, async (req) => req.model === "right" ? correct(req.messages[1]!.content) : "WRONG");
    const all = runner.start({ all: true, skill: "research" });
    expect(() => runner.start({ all: true })).toThrow(/already running/);
    await runner.wait(all.id);
    expect(all.models).toHaveLength(2);
    expect(all.results.map((r) => r.score).sort()).toEqual([0, 1]);
    const tools = new EvalRunner(registry, store, queue, undefined, async (req) => ({ content: correct(req.messages[1]!.content!), toolCalls: [{ id: "1", name: "run_command", arguments: "{}" }] }));
    const run = tools.start({ models: ["fake/right"], skill: "code" });
    await tools.wait(run.id);
    expect(run.results[0]!.score).toBe(0);
    expect(scoreFor(registry.list().find((m) => m.id === "fake/right")!, "research")).toBe(1);
    expect(scoreFor(registry.list().find((m) => m.id === "fake/right")!, "code")).toBe(0);
  });
  it("keeps existing scores when stopped in flight and passes abort to the transport", async () => {
    const { registry, store, queue } = await setup();
    let entered: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    let aborted = false;
    let calls = 0;
    const runner = new EvalRunner(registry, store, queue, async (req) => {
      if (calls++ === 0) {
        req.onUsage?.({ inputTokens: 10, outputTokens: 2 });
        return correct(req.messages[1]!.content);
      }
      entered();
      return new Promise<string>((_, reject) => req.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true }));
    });
    const run = runner.start({ models: ["fake/right"], skill: "ops" });
    await ready;
    runner.stop(run.id);
    await runner.wait(run.id);
    expect(aborted).toBe(true);
    expect(run.results[0]).toMatchObject({ passed: 1, total: 6, inputTokens: 10, outputTokens: 2 });
    expect(run.status).toBe("stopped");
    expect(scoreFor(registry.list()[0]!, "ops")).toBe(0.5);
    expect(queue.snapshot().slots).toHaveLength(0);
  });
  it("rejects offline models and invalid timeout and skill", async () => {
    const { registry, store, queue } = await setup();
    const runner = new EvalRunner(registry, store, queue, async () => "");
    expect(() => runner.start({ models: ["missing"] })).toThrow(/online/);
    expect(() => runner.start({ all: true, timeoutMs: 0 })).toThrow(/timeout/);
    expect(() => runner.start({ all: true, skill: "bad" as "code" })).toThrow(/skill/);
  });
});

it("exposes owner-only start, progress, stop, results and model score sources", async () => {
  const { config, registry, store, queue } = await setup();
  const auth = new Auth(config.dataDir);
  const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const named = auth.createToken("eval-client").token;
  const tasks = new TaskStore(registry, async () => "", null);
  const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
  const app = createApp(config, registry, tasks, auth, undefined, undefined, undefined, undefined, null, undefined, runner);
  const headers = { authorization: `Bearer ${owner}`, "content-type": "application/json" };
  for (const [path, method] of [["/api/evals", "GET"], ["/api/evals", "POST"], ["/api/evals/results", "GET"], ["/api/evals/missing", "GET"], ["/api/evals/missing/stop", "POST"]]) {
    expect((await app.request(path!, { method, headers: { authorization: `Bearer ${named}` } })).status).toBe(403);
    expect((await app.request(path!, { method })).status).toBe(401);
  }
  expect((await app.request("/api/evals", { method: "POST", headers, body: "null" })).status).toBe(400);
  expect((await app.request("/api/evals", { method: "POST", headers, body: '{"skill":"bad"}' })).status).toBe(400);
  const res = await app.request("/api/evals", { method: "POST", headers, body: '{"models":["fake/right"],"skill":"answer"}' });
  expect(res.status).toBe(202);
  const run = await res.json() as { id: string };
  await runner.wait(run.id);
  const progress = await app.request(`/api/evals/${run.id}`, { headers });
  expect(await progress.json()).toMatchObject({ status: "completed", version: EVAL_VERSION });
  expect((await app.request("/api/evals/results", { headers })).status).toBe(200);
  expect((await app.request("/api/evals/missing", { headers })).status).toBe(404);
  expect((await app.request(`/api/evals/${run.id}/stop`, { method: "POST", headers })).status).toBe(200);
  const models = await (await app.request("/api/models", { headers })).json() as { models: { id: string; scoreSources: { answer: string } }[] };
  expect(models.models.find((m) => m.id === "fake/right")!.scoreSources!.answer).toBe("eval");
});

it("recovers interrupted runs without publishing partial scores and rejects storage traversal", async () => {
  const { registry, store, queue } = await setup();
  const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
  const run = runner.start({ models: ["fake/right"], skill: "code" });
  await runner.wait(run.id);
  const other = new EvalStore(temp());
  other.save({ ...run, status: "running" });
  other.recoverInterrupted();
  expect(other.runs()[0]!.status).toBe("failed");
  expect(other.scores("fake/right")).toEqual({});
  expect(() => other.save({ ...run, version: "../escape" })).toThrow(/Invalid/);
  expect(() => other.save({ ...run, id: "../../escape" })).toThrow(/Invalid/);
});

it.runIf(process.platform !== "win32")("refuses eval storage symlinks", async () => {
  const { registry, store, queue } = await setup();
  const runner = new EvalRunner(registry, store, queue, async () => "WRONG");
  const run = runner.start({ models: ["fake/right"], skill: "answer" });
  await runner.wait(run.id);
  const dir = temp();
  symlinkSync(temp(), join(dir, "evals"));
  const linked = new EvalStore(dir);
  expect(() => linked.save(run)).toThrow(/symbolic/);
  expect(() => linked.runs()).toThrow(/symbolic/);
  const targets = temp();
  mkdirSync(join(targets, "evals", EVAL_VERSION), { recursive: true });
  symlinkSync(join(targets, "missing.json"), join(targets, "evals", EVAL_VERSION, `${run.id}.json`));
  expect(() => new EvalStore(targets).save(run)).toThrow(/symbolic/);
});

it("serves real eval HTTP requests using only a local fake provider and captures reported usage", async () => {
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: string }[]; tools?: unknown };
    expect(body.tools).toBeUndefined();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: correct(body.messages[1]!.content) } }], usage: { prompt_tokens: 7, completion_tokens: 2, cost: 0.001 } }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const address = provider.address() as { port: number };
  const { config, registry, store } = await setup({ server: { auth: "off" }, providers: [{ id: "fake", baseUrl: `http://127.0.0.1:${address.port}/v1` }] });
  const tasks = new TaskStore(registry, chat, null);
  const runner = new EvalRunner(registry, store, tasks.evalQueue(), chat);
  const app = createApp(config, registry, tasks, undefined, undefined, undefined, undefined, undefined, null, undefined, runner);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const started = await fetch(`${base}/api/evals`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ models: ["fake/right"], skill: "answer" }) });
    expect(started.status).toBe(202);
    const run = await started.json() as { id: string };
    await runner.wait(run.id);
    const progress = await fetch(`${base}/api/evals/${run.id}`);
    expect(progress.status).toBe(200);
    expect(await progress.json()).toMatchObject({ status: "completed", results: [{ score: 1, inputTokens: 42, outputTokens: 12 }] });
    const turn = await chatTurn({ provider: config.providers[0]!, model: "right", messages: [{ role: "system", content: "test" }, { role: "user", content: evalTasks[0]!.prompt }] });
    expect(turn.usage).toEqual({ inputTokens: 7, outputTokens: 2, cost: 0.001 });
  } finally {
    server.closeAllConnections();
    provider.closeAllConnections();
    await Promise.all([new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve())), new Promise<void>((resolve, reject) => provider.close((e) => e ? reject(e) : resolve()))]);
  }
});

describe("model selection", () => {
  it("requires a model list or all, and caps all at ten models unless max is raised", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `m${i}`);
    const config = normalizeConfig({ dataDir: temp(), providers: [{ id: "fake", baseUrl: "http://127.0.0.1:12345/v1" }] });
    const registry = new Registry(config, async () => names);
    await registry.refresh();
    let calls = 0;
    const runner = new EvalRunner(registry, new EvalStore(config.dataDir), new JobQueue({ perModel: 4, models: {}, agingMinutes: 0 }), async () => {
      calls++;
      return "WRONG";
    });
    expect(() => runner.start({})).toThrow(/"models".*"all"/);
    expect(() => runner.start({ all: true })).toThrow(/12 models.*"max"/);
    expect(() => runner.start({ all: true, models: ["fake/m0"] })).toThrow(/either/);
    const plan = runner.plan({ all: true, max: 12, skill: "code" });
    expect([...plan.models].sort()).toEqual(names.map((name) => `fake/${name}`).sort());
    expect(plan).toMatchObject({ skills: ["code"], requests: 72 });
    expect(calls).toBe(0);
    const run = runner.start({ all: true, max: 12, skill: "code", createdBy: "owner" });
    await runner.wait(run.id);
    expect(run.models).toHaveLength(12);
    expect(run.total).toBe(72);
    expect(calls).toBe(72);
    expect(run.createdBy).toBe("owner");
  });
  it("never selects subscription models or models whose provider left the config", async () => {
    const config = normalizeConfig({ dataDir: temp(), providers: [
      { id: "fake", baseUrl: "http://127.0.0.1:12345/v1" },
      { id: "gone", baseUrl: "http://127.0.0.1:12347/v1" },
    ] });
    const registry = new Registry(config, async () => ["right"]);
    await registry.refresh();
    config.providers = config.providers.filter((provider) => provider.id !== "gone");
    const listed = registry.list();
    const onlineSubscription: Model = { id: "subscription/claude-code", provider: "subscription", name: "claude-code", roles: ["worker"], skills: ["code"], score: 0.5, scores: {}, online: true, data: "allow" };
    vi.spyOn(registry, "list").mockReturnValue([...listed, onlineSubscription]);
    expect(registry.list().filter((m) => m.online).map((m) => m.id).sort()).toEqual(["fake/right", "gone/right", "subscription/claude-code"]);
    let calls = 0;
    const runner = new EvalRunner(registry, new EvalStore(config.dataDir), new JobQueue({ perModel: 1, models: {}, agingMinutes: 0 }), async () => {
      calls++;
      return "WRONG";
    });
    expect(runner.plan({ all: true }).models).toEqual(["fake/right"]);
    expect(() => runner.start({ models: ["subscription/claude-code"] })).toThrow(/subscription\/claude-code/);
    expect(() => runner.start({ models: ["gone/right"] })).toThrow(/gone\/right/);
    const run = runner.start({ all: true, skill: "code" });
    await runner.wait(run.id);
    expect(run.models).toEqual(["fake/right"]);
    expect(calls).toBe(6);
  });
  it("answers POST /api/evals {} with 400 naming the choice, plans with dryRun and records who started a run", async () => {
    const { config, registry, store, queue } = await setup();
    const auth = new Auth(config.dataDir);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const tasks = new TaskStore(registry, async () => "", null);
    let calls = 0;
    const runner = new EvalRunner(registry, store, queue, async (req) => {
      calls++;
      return correct(req.messages[1]!.content);
    });
    const app = createApp(config, registry, tasks, auth, undefined, undefined, undefined, undefined, null, undefined, runner);
    const headers = { authorization: `Bearer ${owner}`, "content-type": "application/json" };
    const empty = await app.request("/api/evals", { method: "POST", headers, body: "{}" });
    expect(empty.status).toBe(400);
    expect((await empty.json() as { error: string }).error).toMatch(/"models".*"all"/);
    const plan = await app.request("/api/evals", { method: "POST", headers, body: '{"all":true,"dryRun":true,"skill":"ops"}' });
    expect(plan.status).toBe(200);
    expect(await plan.json()).toEqual({ models: ["fake/right", "fake/wrong"], skills: ["ops"], requests: 12 });
    expect(store.runs()).toHaveLength(0);
    expect(calls).toBe(0);
    expect((await app.request("/api/evals", { method: "POST", headers, body: '{"all":true,"max":0}' })).status).toBe(400);
    expect((await app.request("/api/evals", { method: "POST", headers, body: '{"models":[]}' })).status).toBe(400);
    const started = await app.request("/api/evals", { method: "POST", headers, body: '{"all":true,"skill":"ops"}' });
    expect(started.status).toBe(202);
    const run = await started.json() as { id: string };
    expect(run).toMatchObject({ models: ["fake/right", "fake/wrong"], total: 12, createdBy: "owner" });
    await runner.wait(run.id);
    expect(calls).toBe(12);
  });
});

describe("second review fixes", () => {
  it("fails the run instead of the service when saving throws", async () => {
    const { registry, store, queue } = await setup();
    const save = store.save.bind(store);
    const diskFull = () => Object.assign(new Error("ENOSPC: no space left on device, open '/private/data/evals/v1/run.tmp'"), { code: "ENOSPC" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const runner = new EvalRunner(registry, store, queue, async (req) => correct(req.messages[1]!.content));
    try {
      let saves = 0;
      const progressFails = vi.spyOn(store, "save").mockImplementation((run) => {
        if (saves++ > 0) throw diskFull();
        save(run);
      });
      const run = runner.start({ models: ["fake/right"], skill: "answer" });
      await runner.wait(run.id);
      progressFails.mockRestore();
      expect(run.status).toBe("failed");
      expect(runner.get(run.id)!.status).toBe("failed");
      const reasons = run.events.flatMap((event) => event.type === "failed" ? [event.error] : []);
      expect(reasons.some((reason) => /could not be saved/.test(reason))).toBe(true);
      expect(reasons.join(" ")).not.toContain("/private");
      const finalFails = vi.spyOn(store, "save").mockImplementation((saved) => {
        if (saved.status !== "running") throw diskFull();
        save(saved);
      });
      const second = runner.start({ models: ["fake/right"], skill: "answer" });
      await runner.wait(second.id);
      finalFails.mockRestore();
      expect(second.status).toBe("failed");
      expect(runner.get(second.id)!.status).toBe("failed");
      expect(registry.list().find((m) => m.id === "fake/right")!.scoreSources!.answer).toBe("default");
      const startFails = vi.spyOn(store, "save").mockImplementation(() => {
        throw diskFull();
      });
      expect(() => runner.start({ models: ["fake/right"], skill: "answer" })).toThrow(/could not be saved/);
      startFails.mockRestore();
      const third = runner.start({ models: ["fake/right"], skill: "answer" });
      await runner.wait(third.id);
      expect(third.status).toBe("completed");
    } finally {
      warn.mockRestore();
    }
  });
  it("counts transport errors apart from wrong answers and never publishes an errored model", async () => {
    const { config, registry, store, queue } = await setup();
    const before = registry.pick("worker", "code")?.id;
    const down = new EvalRunner(registry, store, queue, async (req) => {
      throw new Error(`fake/${req.model}: HTTP 503`);
    });
    const run = down.start({ models: ["fake/right"] });
    await down.wait(run.id);
    expect(run.results.every((r) => r.passed === 0 && r.errors === r.total && r.errored)).toBe(true);
    expect(registry.list().find((m) => m.id === "fake/right")!.scoreSources!.code).toBe("default");
    expect(registry.pick("worker", "code")?.id).toBe(before);
    let calls = 0;
    const flaky = new EvalRunner(registry, store, queue, async (req) => {
      if (calls++ === 0) throw new Error("connect ECONNREFUSED");
      return correct(req.messages[1]!.content);
    });
    const second = flaky.start({ models: ["fake/wrong"] });
    await flaky.wait(second.id);
    expect(second.results.reduce((sum, r) => sum + r.errors, 0)).toBe(1);
    expect(second.results.reduce((sum, r) => sum + r.passed, 0)).toBe(23);
    expect(second.results.every((r) => r.errored)).toBe(true);
    expect(registry.list().find((m) => m.id === "fake/wrong")!.scoreSources!.answer).toBe("default");
    const fresh = new Registry(config, async () => ["right", "wrong"]);
    await fresh.refresh();
    expect(fresh.pick("worker", "code")?.id).toBe(before);
    expect(fresh.list().every((m) => SKILLS.every((skill) => m.scoreSources![skill] === "default"))).toBe(true);
  });
  it("does not let eval waiters age past a normal task queued an hour later", async () => {
    let clock = 0;
    const { registry, store } = await setup();
    const queue = new JobQueue({ perModel: 1, models: {}, agingMinutes: 30 }, () => clock);
    const order: string[] = [];
    const held = await queue.take("long-task", "fake/right", "normal", new AbortController().signal);
    const runner = new EvalRunner(registry, store, queue, async (req) => {
      order.push("eval");
      return correct(req.messages[1]!.content);
    });
    const run = runner.start({ models: ["fake/right"], skill: "answer" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    clock += 61 * 60_000;
    const normal = queue.take("new-normal-task", "fake/right", "normal", new AbortController().signal).then((release) => {
      order.push("normal");
      release();
    });
    held();
    await normal;
    await runner.wait(run.id);
    expect(order).toEqual(["normal", "eval", "eval", "eval", "eval", "eval", "eval"]);
  });
  it("keeps owner config scores ahead of eval pass rates when picking", async () => {
    const config = normalizeConfig({ dataDir: temp(), providers: [{ id: "fake", baseUrl: "http://127.0.0.1:12345/v1" }], models: { "fake/big": { score: 0.9 }, "subscription/codex-cli": { scores: { code: 0.7 } } } });
    const registry = new Registry(config, async () => ["big", "tiny", "small", "fresh"]);
    await registry.refresh();
    expect(registry.pick("worker", "code")?.id).toBe("fake/big");
    const subscriptionSources = (id: string) => registry.list().find((m) => m.id === id)!.scoreSources;
    expect(subscriptionSources("subscription/codex-cli")).toMatchObject({ code: "config", answer: "default" });
    expect(subscriptionSources("subscription/claude-code")).toMatchObject({ code: "default" });
    const runner = new EvalRunner(registry, new EvalStore(config.dataDir), new JobQueue({ perModel: 2, models: {}, agingMinutes: 0 }), async (req) => req.model === "small" ? "WRONG" : correct(req.messages[1]!.content));
    const run = runner.start({ models: ["fake/big", "fake/tiny", "fake/small"] });
    expect(runner.isRunning).toBe(true);
    await runner.wait(run.id);
    expect(runner.isRunning).toBe(false);
    expect(run.results.filter((r) => r.model === "fake/tiny").every((r) => r.score === 1)).toBe(true);
    expect(registry.list().find((m) => m.id === "fake/tiny")!.scoreSources!.code).toBe("eval");
    for (const skill of SKILLS) expect(registry.pick("worker", skill)?.id).toBe("fake/big");
    expect(registry.pick("worker", "code", ["fake/big"])?.id).toBe("fake/tiny");
    expect(registry.pick("worker", "code", ["fake/big", "fake/tiny"])?.id).toBe("fake/fresh");
  });
  it.runIf(process.platform !== "win32")("warns instead of throwing when recovering runs from a symlinked evals folder", () => {
    const dir = temp();
    symlinkSync(temp(), join(dir, "evals"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(() => new EvalStore(dir).recoverInterrupted()).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/symbolic/));
    } finally {
      warn.mockRestore();
    }
  });
});
