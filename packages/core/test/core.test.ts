import { describe, expect, it } from "vitest";
import { normalizeConfig, type Config } from "../src/config.js";
import type { ChatFn, ChatRequest } from "../src/llm.js";
import { stripThinking } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { keywordRoute, parseRoute, route } from "../src/router.js";
import { parseReview, TaskStore, type Task } from "../src/tasks.js";
import { createApp } from "../src/server.js";

function config(extra: Partial<Config> = {}): Config {
  return normalizeConfig({
    providers: [
      { id: "home", baseUrl: "http://home.test/v1/" },
      { id: "office", baseUrl: "http://office.test/v1" },
    ],
    models: {
      "home/tiny": { roles: ["router"], score: 0.6 },
      "home/big": { roles: ["worker", "overseer"], score: 0.9 },
      "office/coder": { roles: ["worker"], skills: ["code"], score: 0.8, scores: { code: 0.95 } },
    },
    ...extra,
  });
}

const lister = async (p: { id: string }) =>
  p.id === "home" ? ["tiny", "big"] : ["coder", "unlisted"];
// office/unlisted has no settings: default roles (worker, overseer), score 0.5.

async function registry(cfg = config(), list = lister) {
  const r = new Registry(cfg, list);
  await r.refresh();
  return r;
}

describe("config", () => {
  it("fills defaults and trims base URLs", () => {
    const c = config();
    expect(c.server.port).toBe(4400);
    expect(c.providers[0]!.baseUrl).toBe("http://home.test/v1");
  });
  it("rejects bad providers", () => {
    expect(() => normalizeConfig({ providers: [{ id: "x" }] })).toThrow(/baseUrl/);
    expect(() => normalizeConfig({ providers: [{ id: "a/b", baseUrl: "u" }] })).toThrow(/can't contain/);
    expect(() =>
      normalizeConfig({ providers: [{ id: "a", baseUrl: "u" }, { id: "a", baseUrl: "v" }] }),
    ).toThrow(/twice/);
  });
});

describe("registry", () => {
  it("fills slots by score and role", async () => {
    const r = await registry();
    expect(r.slots()).toEqual({ router: "home/tiny", worker: "home/big", overseer: "home/big" });
  });
  it("prefers a model with the skill", async () => {
    const r = await registry();
    expect(r.pick("worker", "code")?.id).toBe("office/coder");
    expect(r.pick("worker", "research")?.id).toBe("home/big");
  });
  it("honours pins and falls back when the pin is offline", async () => {
    const r = await registry(config({ slots: { worker: "office/coder" } }));
    expect(r.pick("worker")?.id).toBe("office/coder");
    const r2 = await registry(config({ slots: { worker: "office/gone" } }));
    expect(r2.pick("worker")?.id).toBe("home/big");
  });
  it("marks a provider offline when it fails", async () => {
    let up = true;
    const r = new Registry(config(), async (p) => {
      if (p.id === "office" && !up) throw new Error("down");
      return lister(p);
    });
    await r.refresh();
    expect(r.pick("worker", "code")?.id).toBe("office/coder");
    up = false;
    await r.refresh();
    expect(r.pick("worker", "code")?.id).toBe("home/big");
    expect(r.providers().find((p) => p.id === "office")).toMatchObject({ online: false, error: "down" });
  });
  it("respects include filters", async () => {
    const cfg = config();
    cfg.providers[1]!.include = ["coder"];
    const r = await registry(cfg);
    expect(r.list().map((m) => m.id)).not.toContain("office/unlisted");
  });
});

describe("router", () => {
  it("falls back to keywords", () => {
    expect(keywordRoute("fix the failing test in the repo").skill).toBe("code");
    expect(keywordRoute("is the dns for my domain right?").skill).toBe("ops");
    expect(keywordRoute("research the best vector databases").skill).toBe("research");
    expect(keywordRoute("what's a good name for a cat").skill).toBe("answer");
  });
  it("parses router replies", () => {
    expect(parseRoute('ok {"skill":"Code","reason":"a bug"}')).toEqual({ skill: "code", reason: "a bug" });
    expect(parseRoute('{"skill":"dance"}')).toBeNull();
    expect(parseRoute("no json")).toBeNull();
  });
  it("uses the router model and survives its failure", async () => {
    const r = await registry();
    const ok: ChatFn = async () => '{"skill":"research","reason":"needs sources"}';
    expect(await route("hello", r, ok)).toEqual({ skill: "research", reason: "needs sources", by: "home/tiny" });
    const broken: ChatFn = async () => {
      throw new Error("boom");
    };
    const fb = await route("fix this bug", r, broken);
    expect(fb).toMatchObject({ skill: "code", by: null });
    expect(fb.reason).toMatch(/router failed/);
  });
});

describe("helpers", () => {
  it("strips thinking", () => {
    expect(stripThinking("<think>hmm</think>\nHi")).toBe("Hi");
    expect(stripThinking("partial thoughts</think> Hi")).toBe("Hi");
  });
  it("parses reviews", () => {
    expect(parseReview('{"verdict":"revise","notes":"add tests"}')).toEqual({ verdict: "revise", notes: "add tests" });
    expect(parseReview("garbage").verdict).toBe("approve");
  });
});

function fakeChat(script: (req: ChatRequest) => string): { chat: ChatFn; calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    calls,
    chat: async (req) => {
      calls.push(req);
      return script(req);
    },
  };
}

function waitFor(store: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const t = store.get(id)!;
      if (t.status === "done" || t.status === "failed") resolve(t);
      else setTimeout(check, 5);
    };
    check();
  });
}

describe("tasks", () => {
  it("routes, works, gets reviewed, revises once, and finishes", async () => {
    const r = await registry();
    let reviews = 0;
    const { chat, calls } = fakeChat((req) => {
      const sys = req.messages[0]!.content;
      if (sys.includes("route")) return '{"skill":"code","reason":"code"}';
      if (sys.includes("oversee")) return ++reviews === 1 ? '{"verdict":"revise","notes":"handle null"}' : '{"verdict":"approve","notes":"good"}';
      return calls.filter((c) => c.model === "coder").length === 1 ? "v1" : "v2";
    });
    const store = new TaskStore(r, chat, null);
    const t = await waitFor(store, store.create("write a parser").id);
    expect(t.status).toBe("done");
    expect(t.result).toBe("v2");
    expect(t.events.map((e) => e.type)).toEqual([
      "created", "routed", "assigned", "output", "assigned", "review", "output", "review", "done",
    ]);
    // The worker was the code specialist; the overseer was a different model.
    expect(t.events.filter((e) => e.type === "assigned").map((e) => (e as { model: string }).model)).toEqual([
      "office/coder", "home/big",
    ]);
  });
  it("stops after the revision limit", async () => {
    const r = await registry();
    const { chat } = fakeChat((req) =>
      req.messages[0]!.content.includes("oversee") ? '{"verdict":"revise","notes":"again"}' : "answer",
    );
    const store = new TaskStore(r, chat, null, 1);
    const t = await waitFor(store, store.create("hi").id);
    expect(t.status).toBe("done");
    expect(t.events.filter((e) => e.type === "review")).toHaveLength(2);
  });
  it("fails clearly with no models", async () => {
    const r = await registry(normalizeConfig({}));
    const store = new TaskStore(r, async () => "x", null);
    const t = await waitFor(store, store.create("hi").id);
    expect(t.status).toBe("failed");
    expect(t.events.at(-1)).toMatchObject({ type: "failed" });
  });
});

describe("http api", () => {
  it("creates and lists tasks, validates input", async () => {
    const r = await registry();
    const store = new TaskStore(r, async () => '{"skill":"answer","reason":"x"}', null);
    const app = createApp(config(), r, store);
    expect((await app.request("/api/tasks", { method: "POST", body: "{}" })).status).toBe(400);
    const res = await app.request("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await waitFor(store, id);
    const list = (await (await app.request("/api/tasks")).json()) as { tasks: { id: string }[] };
    expect(list.tasks[0]!.id).toBe(id);
    const info = (await (await app.request("/api/info")).json()) as { name: string };
    expect(info.name).toBe("agent-platform");
  });
});
