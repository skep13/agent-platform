import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore, type Task, type TaskOptions } from "../src/tasks.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "private", baseUrl: "http://private.test/v1", data: "no-training" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
];

const SERVED: Record<string, string[]> = { home: ["small"], private: ["mid"], cloud: ["big", "other"] };

const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "private/mid": { roles: ["worker"], score: 0.6 },
  "cloud/big": { roles: ["worker", "overseer"], score: 0.9 },
};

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

async function setup(extra: Record<string, unknown> = {}, providers: unknown[] = PROVIDERS) {
  const config = normalizeConfig({ providers, models: MODELS, ...extra });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const sent: string[] = [];
  const chat: ChatFn = async (req) => {
    sent.push(`${req.provider.id}/${req.model}`);
    if (req.messages[0]!.content.includes("oversee")) return '{"verdict":"approve","notes":""}';
    return "answer";
  };
  const store = new TaskStore(registry, chat, null);
  const run = async (options?: TaskOptions, by?: Parameters<TaskStore["create"]>[2]) => waitFor(store, store.create("Say hello", options, by).id);
  return { config, registry, store, sent, run };
}

const workerOf = (task: Task) => task.events.findLast((e) => e.type === "assigned" && e.role === "worker");

describe("data policies", () => {
  it("keeps today's routing for a config with no data settings", async () => {
    const { sent, run } = await setup();
    const task = await run();
    expect(task.status).toBe("awaiting_approval");
    expect(workerOf(task)).toMatchObject({ model: "cloud/big" });
    expect(sent).toContain("cloud/big");
  });

  it("sends a local-only task only to providers marked local-only, router and overseer included", async () => {
    const { sent, run } = await setup();
    const task = await run({ data: "local-only" });
    expect(task.status).toBe("awaiting_approval");
    expect(workerOf(task)).toMatchObject({ model: "home/small" });
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((m) => m.startsWith("home/"))).toBe(true);
  });

  it("lets a no-training task use local-only and no-training providers, never one marked allow", async () => {
    const { sent, run } = await setup();
    const task = await run({ data: "no-training" });
    expect(workerOf(task)).toMatchObject({ model: "private/mid" });
    expect(sent.some((m) => m.startsWith("cloud/"))).toBe(false);
  });

  it("treats a provider with no data setting as allow, so a stricter task never reaches it", async () => {
    const { sent, run } = await setup({}, [{ id: "cloud", baseUrl: "http://cloud.test/v1" }]);
    const task = await run({ data: "no-training" });
    expect(task.status).toBe("failed");
    expect(task.events.at(-1)).toMatchObject({ type: "failed", error: expect.stringMatching(/No worker model may take this job: this job's data policy is no-training, and cloud\/big is marked allow/) });
    expect(sent).toEqual([]);
  });

  it("lets a model's own data setting override its provider's", async () => {
    const { sent, run } = await setup({ models: { ...MODELS, "cloud/big": { roles: ["worker"], score: 0.9, data: "no-training" } } });
    const task = await run({ data: "no-training" });
    expect(workerOf(task)).toMatchObject({ model: "cloud/big" });
    expect(sent).toEqual(["cloud/big"]);
  });

  it("skips a pinned worker the policy does not allow", async () => {
    const { run } = await setup({ slots: { worker: "cloud/big" } });
    expect(workerOf(await run({ data: "local-only" }))).toMatchObject({ model: "home/small" });
  });

  it("refuses a task whose chosen model the policy does not allow, without sending anything", async () => {
    const { registry, sent } = await setup();
    const coding = new TaskStore(registry, async (req) => (sent.push(`${req.provider.id}/${req.model}`), "x"), null, undefined, undefined, { turn: async () => ({ content: "done", toolCalls: [] }), workspace: mkdtempSync(join(tmpdir(), "annex-policy-ws-")), sandboxDir: mkdtempSync(join(tmpdir(), "annex-policy-sbx-")) });
    const task = await waitFor(coding, coding.create("fix it", { skill: "code", model: "cloud/big", data: "local-only" }).id);
    expect(task.status).toBe("failed");
    expect(task.events.at(-1)).toMatchObject({ type: "failed", error: expect.stringMatching(/Not sent to cloud\/big: this job's data policy is local-only/) });
    expect(sent).toEqual([]);
  });

  it("lists each model's data level", async () => {
    const { registry } = await setup();
    const levels = Object.fromEntries(registry.list().map((m) => [m.id, m.data]));
    expect(levels).toMatchObject({ "home/small": "local-only", "private/mid": "no-training", "cloud/big": "allow", "cloud/other": "allow", "subscription/claude-code": "allow" });
  });
});

describe("data policy settings", () => {
  it("refuses unknown levels in providers, models and dataPolicy", () => {
    expect(() => normalizeConfig({ providers: [{ id: "a", baseUrl: "http://a.test", data: "secret" }] })).toThrow(/providers\[0\]\.data must be "local-only", "no-training", "allow"/);
    expect(() => normalizeConfig({ models: { "a/b": { data: "public" } } })).toThrow(/models\["a\/b"\]\.data must be/);
    expect(() => normalizeConfig({ dataPolicy: "cloud" })).toThrow(/dataPolicy must be/);
    expect(normalizeConfig({}).dataPolicy).toBe("allow");
  });
});

describe("data policy over the API", () => {
  async function api() {
    const { config, registry, store } = await setup();
    const auth = new Auth(mkdtempSync(join(tmpdir(), "annex-policy-auth-")));
    const app = createApp(config, registry, store, auth);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const post = (body: unknown, token = owner) => app.request("/api/tasks", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { post, store };
  }

  it("takes data on POST /api/tasks and refuses a level it does not know", async () => {
    const { post, store } = await api();
    const bad = await post({ prompt: "hi", data: "public" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/data must be "local-only", "no-training", "allow"/);
    const made = await post({ prompt: "hi", data: "local-only" });
    expect(made.status).toBe(201);
    const task = await waitFor(store, ((await made.json()) as Task).id);
    expect(task.options).toMatchObject({ data: "local-only" });
    expect(workerOf(task)).toMatchObject({ model: "home/small" });
  });
});
