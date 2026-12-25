import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig, type Config } from "../src/config.js";
import type { ChatFn, ChatRequest } from "../src/llm.js";
import { chat as realChat, stripThinking } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { keywordRoute, parseRoute, route } from "../src/router.js";
import { parseReview, TaskStateError, TaskStore, type Task } from "../src/tasks.js";
import { createApp } from "../src/server.js";

function config(extra: Partial<Config> = {}): Config {
  return normalizeConfig({
    server: { auth: "off" },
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
    expect(c.server.allowedHosts).toEqual([]);
    expect(c.providers[0]!.baseUrl).toBe("http://home.test/v1");
  });
  it("rejects bad providers", () => {
    expect(() => normalizeConfig({ providers: [{ id: "x" }] })).toThrow(/baseUrl/);
    expect(() => normalizeConfig({ providers: [{ id: "a/b", baseUrl: "u" }] })).toThrow(/can't contain/);
    expect(() =>
      normalizeConfig({ providers: [{ id: "a", baseUrl: "u" }, { id: "a", baseUrl: "v" }] }),
    ).toThrow(/twice/);
  });
  it("defaults the splitting settings and accepts overrides", () => {
    expect(config().tasks.split).toEqual({ enabled: true, maxSubtasks: 5, maxConcurrency: 2 });
    const c = normalizeConfig({ tasks: { split: { enabled: false, maxConcurrency: 4 } } });
    expect(c.tasks.split).toEqual({ enabled: false, maxSubtasks: 5, maxConcurrency: 4 });
  });
  it("rejects bad splitting settings", () => {
    const bad = (split: unknown) => () => normalizeConfig({ tasks: { split } });
    expect(bad({ enabled: "yes" })).toThrow(/tasks.split.enabled/);
    expect(bad({ maxSubtasks: 1 })).toThrow(/tasks.split.maxSubtasks/);
    expect(bad({ maxSubtasks: 50 })).toThrow(/tasks.split.maxSubtasks/);
    expect(bad({ maxSubtasks: 2.5 })).toThrow(/tasks.split.maxSubtasks/);
    expect(bad({ maxConcurrency: 0 })).toThrow(/tasks.split.maxConcurrency/);
    expect(bad({ maxConcurrency: "2" })).toThrow(/tasks.split.maxConcurrency/);
  });
  it("rejects a tasks.split that is not a map, with the key in the message", () => {
    const bad = (split: unknown) => () => normalizeConfig({ tasks: { split } });
    for (const value of [false, true, "off", 3, ["enabled"]]) expect(bad(value)).toThrow(/tasks\.split must be a map/);
    expect(normalizeConfig({ tasks: { split: null } }).tasks.split).toEqual({ enabled: true, maxSubtasks: 5, maxConcurrency: 2 });
    expect(normalizeConfig({ tasks: null }).tasks.split.enabled).toBe(true);
  });
  it("rejects a tasks that is not a map", () => {
    for (const tasks of ["off", false, 4, ["split"]]) {
      expect(() => normalizeConfig({ tasks })).toThrow(/tasks must be a map/);
    }
  });
  it("rejects unknown keys under tasks and tasks.split, naming the key", () => {
    expect(() => normalizeConfig({ tasks: { split: { maxConcurency: 8 } } })).toThrow(/tasks\.split\.maxConcurency/);
    expect(() => normalizeConfig({ tasks: { split: { enabled: true, extra: 1 } } })).toThrow(/tasks\.split\.extra/);
    expect(() => normalizeConfig({ tasks: { splitt: {} } })).toThrow(/tasks\.splitt/);
  });
  it("keeps only the known split keys", () => {
    const c = normalizeConfig({ tasks: { split: { maxSubtasks: 3 } } });
    expect(Object.keys(c.tasks.split).sort()).toEqual(["enabled", "maxConcurrency", "maxSubtasks"]);
    expect(Object.keys(c.tasks).sort()).toEqual(["container", "github", "queue", "repos", "split", "uploads", "workspace"]);
  });

  it("finds repositories written with ~ in the home folder", () => {
    const base = join(tmpdir(), "config-folder");
    const { tasks } = normalizeConfig({ tasks: { workspace: "~/code/my-project", repos: ["~", "~other/app", "beside"] } }, base);
    expect(tasks.workspace).toBe(join(homedir(), "code", "my-project"));
    expect(tasks.repos).toEqual([homedir(), resolve(base, "~other/app"), resolve(base, "beside")]);
  });
  it("lowercases allowed hosts and rejects a bad list", () => {
    expect(normalizeConfig({ server: { allowedHosts: ["Box.LAN:4400"] } }).server.allowedHosts).toEqual(["box.lan:4400"]);
    expect(() => normalizeConfig({ server: { allowedHosts: "box.lan" } })).toThrow(/allowedHosts/);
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
    expect(parseReview("garbage")).toEqual({ verdict: "approve", notes: "", unread: true });
    expect(parseReview('{"verdict":"approve"}').unread).toBeUndefined();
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
      if (t.status !== "queued" && t.status !== "running") resolve(t);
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
    expect(t.status).toBe("awaiting_approval");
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
    expect(t.status).toBe("awaiting_approval");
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
    expect(info.name).toBe("Oriel");
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition never became true");
}

type Held = { req: ChatRequest; reply: (text: string) => void };

function roleOf(req: ChatRequest): "router" | "overseer" | "worker" {
  const sys = req.messages[0]!.content;
  if (sys.includes("route")) return "router";
  if (sys.includes("oversee")) return "overseer";
  return "worker";
}

function heldChat(holdRole: "router" | "overseer" | "worker" | null): { chat: ChatFn; held: Held[] } {
  const held: Held[] = [];
  const chat: ChatFn = (req) => {
    const role = roleOf(req);
    if (role === holdRole) return new Promise((resolve) => held.push({ req, reply: resolve }));
    if (role === "router") return Promise.resolve('{"skill":"answer","reason":"x"}');
    if (role === "overseer") return Promise.resolve('{"verdict":"approve","notes":"ok"}');
    return Promise.resolve("the answer");
  };
  return { chat, held };
}

async function finished(store: TaskStore): Promise<Task> {
  return waitFor(store, store.create("hello").id);
}

describe("stopping a task", () => {
  it("aborts the in-flight call and ignores a reply that arrives later", async () => {
    const r = await registry();
    const { chat, held } = heldChat("worker");
    const store = new TaskStore(r, chat, null);
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    const stopped = store.stop(id);
    expect(stopped.status).toBe("stopped");
    expect(held[0]!.req.signal?.aborted).toBe(true);
    held[0]!.reply("a late answer");
    await settle();
    const t = store.get(id)!;
    expect(t.status).toBe("stopped");
    expect(t.result).toBeNull();
    expect(t.events.map((e) => e.type)).toEqual(["created", "routed", "assigned", "stopped"]);
  });
  it("ignores a late reply during the overseer review", async () => {
    const r = await registry();
    const { chat, held } = heldChat("overseer");
    const store = new TaskStore(r, chat, null);
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    store.stop(id);
    held[0]!.reply('{"verdict":"approve","notes":"late"}');
    await settle();
    const t = store.get(id)!;
    expect(t.status).toBe("stopped");
    expect(t.events.map((e) => e.type)).not.toContain("review");
    expect(t.events.map((e) => e.type)).not.toContain("done");
    expect(t.events.at(-1)?.type).toBe("stopped");
  });
  it("stays stopped when the aborted call rejects", async () => {
    const r = await registry();
    const chat: ChatFn = (req) =>
      roleOf(req) === "worker"
        ? new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
        : Promise.resolve(roleOf(req) === "router" ? '{"skill":"answer","reason":"x"}' : "ok");
    const store = new TaskStore(r, chat, null);
    const id = store.create("hello").id;
    await until(() => store.get(id)!.events.some((e) => e.type === "assigned"));
    store.stop(id);
    await settle();
    const t = store.get(id)!;
    expect(t.status).toBe("stopped");
    expect(t.events.map((e) => e.type)).not.toContain("failed");
  });
  it("emits the stopped event to listeners", async () => {
    const r = await registry();
    const { chat, held } = heldChat("worker");
    const store = new TaskStore(r, chat, null);
    const seen: string[] = [];
    store.on("event", (_id: string, event: { type: string }) => seen.push(event.type));
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    store.stop(id);
    expect(seen.at(-1)).toBe("stopped");
  });
  it("refuses to stop a finished task, a stopped task or an unknown one", async () => {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const done = await finished(store);
    expect(() => store.stop(done.id)).toThrowError(TaskStateError);
    expect(() => store.stop(done.id)).toThrowError(/awaiting_approval/);
    const { chat, held } = heldChat("worker");
    const other = new TaskStore(r, chat, null);
    const id = other.create("hello").id;
    await until(() => held.length === 1);
    other.stop(id);
    expect(() => other.stop(id)).toThrowError(/stopped/);
    expect(() => other.stop("nope")).toThrowError(/not found/);
    held[0]!.reply("x");
  });
});

describe("stopping everything", () => {
  it("stops every running task with its own event and leaves finished ones alone", async () => {
    const r = await registry();
    const { chat, held } = heldChat("worker");
    const store = new TaskStore(r, chat, null);
    const first = store.create("one").id;
    const second = store.create("two").id;
    await until(() => held.length === 2);
    const stopped = store.stopAll();
    expect(stopped.map((t) => t.id).sort()).toEqual([first, second].sort());
    for (const id of [first, second]) {
      const t = store.get(id)!;
      expect(t.status).toBe("stopped");
      expect(t.events.filter((e) => e.type === "stopped")).toHaveLength(1);
    }
    expect(held.every((h) => h.req.signal?.aborted)).toBe(true);
    held.forEach((h) => h.reply("late"));
    await settle();
    expect(store.get(first)!.result).toBeNull();
    expect(store.stopAll()).toEqual([]);
  });
  it("does not touch a task that is waiting for approval", async () => {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const done = await finished(store);
    expect(store.stopAll()).toEqual([]);
    expect(store.get(done.id)!.status).toBe("awaiting_approval");
  });
});

describe("approval gate", () => {
  it("holds a finished task for approval with its result", async () => {
    const r = await registry();
    const t = await finished(new TaskStore(r, heldChat(null).chat, null));
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("the answer");
  });
  it("approves once and records it", async () => {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const t = await finished(store);
    expect(store.approve(t.id).status).toBe("approved");
    expect(store.get(t.id)!.events.at(-1)).toMatchObject({ type: "approved" });
    expect(() => store.approve(t.id)).toThrowError(TaskStateError);
    expect(() => store.reject(t.id)).toThrowError(/approved/);
  });
  it("rejects once and records it", async () => {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const t = await finished(store);
    expect(store.reject(t.id).status).toBe("rejected");
    expect(store.get(t.id)!.events.at(-1)).toMatchObject({ type: "rejected" });
    expect(() => store.reject(t.id)).toThrowError(TaskStateError);
    expect(() => store.approve(t.id)).toThrowError(/rejected/);
  });
  it("refuses a running, stopped or unknown task", async () => {
    const r = await registry();
    const { chat, held } = heldChat("worker");
    const store = new TaskStore(r, chat, null);
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    expect(() => store.approve(id)).toThrowError(/running/);
    expect(() => store.reject(id)).toThrowError(/running/);
    store.stop(id);
    expect(() => store.approve(id)).toThrowError(/stopped/);
    expect(() => store.reject(id)).toThrowError(/stopped/);
    expect(() => store.approve("nope")).toThrowError(/not found/);
    held[0]!.reply("x");
  });
});

describe("messaging a task waiting for approval", () => {
  const send = (app: ReturnType<typeof createApp>, id: string, body: unknown) =>
    app.request(`/api/tasks/${id}/message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  async function waiting(script?: (req: ChatRequest, workerCalls: number) => string) {
    const r = await registry();
    let workerCalls = 0;
    const { chat, calls } = fakeChat((req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") return '{"verdict":"approve","notes":"ok"}';
      workerCalls++;
      return script ? script(req, workerCalls) : `answer ${workerCalls}`;
    });
    const store = new TaskStore(r, chat, null, 1);
    const app = createApp(config(), r, store);
    const task = await waitFor(store, store.create("write a haiku").id);
    return { store, app, task, calls };
  }

  it("asks the worker for a revision with the note and returns to approval", async () => {
    const { store, task, calls } = await waiting();
    expect(task.result).toBe("answer 1");
    const returned = store.message(task.id, "make it shorter");
    expect(returned.status).toBe("running");
    const t = await waitFor(store, task.id);
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("answer 2");
    const asked = calls.filter((c) => roleOf(c) === "worker").at(-1)!;
    expect(asked.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(asked.messages[1]!.content).toBe("write a haiku");
    expect(asked.messages[2]!.content).toBe("answer 1");
    expect(asked.messages[3]!.content).toContain("make it shorter");
    expect(t.events.slice(t.events.findIndex((e) => e.type === "message")).map((e) => e.type)).toEqual([
      "message", "assigned", "output", "assigned", "review", "done",
    ]);
    expect(t.events.find((e) => e.type === "message")).toMatchObject({ note: "make it shorter" });
    expect(t.events.filter((e) => e.type === "output").map((e) => (e as { attempt: number }).attempt)).toEqual([1, 2]);
  });
  it("can be approved after the revision and refuses a second message while it runs", async () => {
    const { store, task } = await waiting();
    store.message(task.id, "again");
    expect(() => store.message(task.id, "and again")).toThrow(/running/);
    expect(() => store.approve(task.id)).toThrow(TaskStateError);
    await waitFor(store, task.id);
    expect(store.approve(task.id).status).toBe("approved");
  });
  it("keeps the earlier result when the revision fails", async () => {
    const { store, task } = await waiting((_, n) => {
      if (n > 1) throw new Error("model fell over");
      return "answer 1";
    });
    store.message(task.id, "shorter");
    const t = await waitFor(store, task.id);
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("answer 1");
    expect(t.events.at(-1)).toMatchObject({ type: "failed" });
    expect((t.events.at(-1) as { error: string }).error).toMatch(/model fell over/);
    expect(store.approve(task.id).status).toBe("approved");
  });
  async function revising() {
    const r = await registry();
    let hold = false;
    const held: Held[] = [];
    const chat: ChatFn = (req) => {
      const role = roleOf(req);
      if (role === "worker" && hold) return new Promise((resolve) => held.push({ req, reply: resolve }));
      if (role === "router") return Promise.resolve('{"skill":"answer","reason":"x"}');
      if (role === "overseer") return Promise.resolve('{"verdict":"approve","notes":"ok"}');
      return Promise.resolve("first");
    };
    const store = new TaskStore(r, chat, null);
    const task = await waitFor(store, store.create("hello").id);
    hold = true;
    store.message(task.id, "change it");
    await until(() => held.length === 1);
    return { store, task, held };
  }
  it("cancels only the revision when it is stopped, and the earlier answer can still be approved", async () => {
    const { store, task, held } = await revising();
    expect(store.stop(task.id).status).toBe("awaiting_approval");
    expect(held[0]!.req.signal?.aborted).toBe(true);
    held[0]!.reply("late");
    await settle();
    const t = store.get(task.id)!;
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("first");
    expect(t.events.at(-1)).toMatchObject({ type: "stopped" });
    expect(t.events.filter((e) => e.type === "done")).toHaveLength(1);
    expect(store.approve(task.id).status).toBe("approved");
  });
  it("cancels only the revision on stop all", async () => {
    const { store, task, held } = await revising();
    expect(store.stopAll().map((t) => t.status)).toEqual(["awaiting_approval"]);
    held[0]!.reply("late");
    await settle();
    expect(store.get(task.id)!.result).toBe("first");
    expect(store.approve(task.id).status).toBe("approved");
  });
  it("accepts another message after a stopped revision", async () => {
    const { store, task, held } = await revising();
    store.stop(task.id);
    held[0]!.reply("late");
    expect(store.message(task.id, "again").status).toBe("running");
    await until(() => held.length === 2);
    held[1]!.reply("second");
    const t = await waitFor(store, task.id);
    expect(t.result).toBe("second");
  });
  it("still stops a task that has not produced an answer yet", async () => {
    const r = await registry();
    const { chat, held } = heldChat("worker");
    const store = new TaskStore(r, chat, null);
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    expect(store.stop(id).status).toBe("stopped");
    held[0]!.reply("x");
  });
  it("shows the overseer the owner's note, fenced, as the owner's instruction", async () => {
    const overseerPrompts: string[] = [];
    let overseerCalls = 0;
    const r = await registry();
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") {
        overseerCalls++;
        const prompt = req.messages.map((m) => m.content).join("\n");
        overseerPrompts.push(prompt);
        const seesNote = prompt.includes("only winter please");
        return overseerCalls === 1 || seesNote
          ? '{"verdict":"approve","notes":"ok"}'
          : '{"verdict":"revise","notes":"cover all four seasons"}';
      }
      const last = req.messages.at(-1)!.content;
      if (last.startsWith("A reviewer")) return "four seasons again";
      if (last.startsWith("The owner")) return "winter only";
      return "four seasons";
    };
    const owned = new TaskStore(r, chat, null, 1);
    const first = await waitFor(owned, owned.create("tea in the seasons").id);
    owned.message(first.id, "only winter please");
    const t = await waitFor(owned, first.id);
    const reviewOfRevision = overseerPrompts[1]!;
    expect(reviewOfRevision).toContain("only winter please");
    expect(reviewOfRevision).toMatch(/<<<part-[0-9a-f]+ [^\n]*>>>\nonly winter please\n<<<end part-[0-9a-f]+>>>/);
    expect(reviewOfRevision).toMatch(/owner's instruction/);
    expect(reviewOfRevision).toMatch(/should follow/);
    expect(overseerPrompts[0]).not.toContain("owner's instruction");
    expect(t.result).toBe("winter only");
  });
  it("shows the overseer every note the owner has sent, in order", async () => {
    const prompts: string[] = [];
    const r = await registry();
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") {
        prompts.push(req.messages.map((m) => m.content).join("\n"));
        return '{"verdict":"approve","notes":"ok"}';
      }
      return "answer";
    };
    const store = new TaskStore(r, chat, null, 1);
    const first = await waitFor(store, store.create("hello").id);
    store.message(first.id, "note one");
    await waitFor(store, first.id);
    store.message(first.id, "note two");
    await waitFor(store, first.id);
    const last = prompts.at(-1)!;
    expect(last.indexOf("note one")).toBeGreaterThan(-1);
    expect(last.indexOf("note two")).toBeGreaterThan(last.indexOf("note one"));
  });
  it("keeps the revised draft with a note when its review fails", async () => {
    const r = await registry();
    let overseerCalls = 0;
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") {
        if (++overseerCalls === 2) throw new Error("overseer fell over");
        return '{"verdict":"approve","notes":"ok"}';
      }
      return req.messages.at(-1)!.content.startsWith("The owner") ? "revised draft" : "first draft";
    };
    const store = new TaskStore(r, chat, null, 1);
    const first = await waitFor(store, store.create("hello").id);
    store.message(first.id, "shorter");
    const t = await waitFor(store, first.id);
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("revised draft");
    const tail = t.events.slice(t.events.findIndex((e) => e.type === "message")).map((e) => e.type);
    expect(tail.slice(-2)).toEqual(["failed", "done"]);
    expect((t.events.findLast((e) => e.type === "failed") as { error: string }).error).toMatch(/overseer fell over.*revised draft is kept/);
    expect(store.approve(first.id).result).toBe("revised draft");
  });
  it("says the rework failed, not the review, when the worker cannot make the reviewer's changes", async () => {
    const r = await registry();
    let overseerCalls = 0;
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") return ++overseerCalls === 1 ? '{"verdict":"approve","notes":"ok"}' : '{"verdict":"revise","notes":"add a date"}';
      const last = req.messages.at(-1)!.content;
      if (last.startsWith("A reviewer")) throw new Error("worker 500 on rework");
      return last.startsWith("The owner") ? "owner draft" : "first draft";
    };
    const store = new TaskStore(r, chat, null, 1);
    const first = await waitFor(store, store.create("hello").id);
    store.message(first.id, "shorter");
    const t = await waitFor(store, first.id);
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("owner draft");
    const error = (t.events.findLast((e) => e.type === "failed") as { error: string }).error;
    expect(error).toMatch(/worker 500 on rework/);
    expect(error).toMatch(/the reviewer asked for/);
    expect(error).not.toMatch(/^Reviewing the revised answer failed/);
    expect(error).toMatch(/revised draft.*is kept/);
  });
  it("sends the overseer only the most recent notes, each clipped, within a total cap", async () => {
    const prompts: string[] = [];
    const r = await registry();
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") {
        prompts.push(req.messages.map((m) => m.content).join("\n"));
        return '{"verdict":"approve","notes":"ok"}';
      }
      return "answer";
    };
    const store = new TaskStore(r, chat, null, 1);
    const first = await waitFor(store, store.create("hello").id);
    for (let i = 1; i <= 10; i++) {
      store.message(first.id, `NOTE${i}-${"x".repeat(19_000)}-END${i}`);
      await waitFor(store, first.id);
    }
    const last = prompts.at(-1)!;
    expect(last.length).toBeLessThan(20_000);
    expect(last).toContain("NOTE10-");
    expect(last).not.toContain("NOTE1-");
    expect(last).not.toContain("END10");
    expect(last).toMatch(/\[cut: \d+ more characters\]/);
    expect(last).toMatch(/earlier notes? (were|was) left out/);
    const shown = [...last.matchAll(/NOTE(\d+)-/g)].map((m) => Number(m[1]));
    expect(shown).toEqual([...shown].sort((a, b) => a - b));
    expect(shown.at(-1)).toBe(10);
  });
  it("tells the worker and the overseer that the most recent note wins, and the latest note is not undone", async () => {
    const workerRequests: string[] = [];
    const r = await registry();
    const chat: ChatFn = async (req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") {
        const prompt = req.messages.map((m) => m.content).join("\n");
        const answer = prompt.slice(prompt.indexOf("Answer from"));
        if (!prompt.includes("owner's instruction")) return '{"verdict":"approve","notes":"ok"}';
        const notes = [...prompt.matchAll(/<<<part-[0-9a-f]+ owner note \d+>>>\n([^\n]*)\n<<<end/g)].map((m) => m[1]!);
        const latestWins = /most recent note wins/i.test(prompt);
        const binding = latestWins ? notes.at(-1)! : notes[0]!;
        const wantsHistory = binding.includes("put the history back");
        return answer.includes("history section") === wantsHistory
          ? '{"verdict":"approve","notes":"ok"}'
          : `{"verdict":"revise","notes":"${wantsHistory ? "add the history section" : "drop the history section"}"}`;
      }
      const last = req.messages.at(-1)!.content;
      workerRequests.push(last);
      if (last.startsWith("The owner")) return last.includes("put the history back") ? "text with history section" : "text only";
      return last.includes("add the history section") ? "text with history section" : "text only";
    };
    const store = new TaskStore(r, chat, null, 1);
    const first = await waitFor(store, store.create("write").id);
    store.message(first.id, "drop the history");
    await waitFor(store, first.id);
    store.message(first.id, "put the history back");
    const t = await waitFor(store, first.id);
    expect(t.result).toBe("text with history section");
    const ownerRequests = workerRequests.filter((w) => w.startsWith("The owner"));
    expect(ownerRequests).toHaveLength(2);
    for (const request of ownerRequests) expect(request).toMatch(/most recent note wins/i);
  });
  it("refuses a message when no worker is online and leaves the task unchanged", async () => {
    let online = true;
    const r = await registry(config(), async (p) => (online ? await lister(p) : []));
    const { chat } = fakeChat((req) => {
      const role = roleOf(req);
      if (role === "router") return '{"skill":"answer","reason":"x"}';
      if (role === "overseer") return '{"verdict":"approve","notes":"ok"}';
      return "answer";
    });
    const store = new TaskStore(r, chat, null, 1);
    const app = createApp(config(), r, store);
    const task = await waitFor(store, store.create("hello").id);
    const before = JSON.stringify(store.get(task.id));
    online = false;
    await r.refresh();
    expect(() => store.message(task.id, "shorter")).toThrow(/No worker model is online/);
    const res = await send(app, task.id, { note: "shorter" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/No worker model is online/);
    expect(JSON.stringify(store.get(task.id))).toBe(before);
    expect(store.get(task.id)!.status).toBe("awaiting_approval");
  });
  it("refuses a task that is not waiting, and an unknown one", async () => {
    const { store, task } = await waiting();
    store.approve(task.id);
    expect(() => store.message(task.id, "late")).toThrow(/approved/);
    expect(() => store.message("nope", "x")).toThrow(/not found/);
  });
  it("answers over http with 200, 400, 404, 409 and 413", async () => {
    const { app, task, store } = await waiting();
    expect((await send(app, task.id, "not json")).status).toBe(400);
    expect((await send(app, task.id, "null")).status).toBe(400);
    expect((await send(app, task.id, {})).status).toBe(400);
    expect((await send(app, task.id, { note: "   " })).status).toBe(400);
    expect((await send(app, task.id, { note: 4 })).status).toBe(400);
    const tooLong = await send(app, task.id, { note: "x".repeat(20_001) });
    expect(tooLong.status).toBe(413);
    expect(((await tooLong.json()) as { error: string }).error).toBe("note is too long");
    expect(store.get(task.id)!.status).toBe("awaiting_approval");
    const ok = await send(app, task.id, { note: "  shorter  " });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as Task;
    expect(body.status).toBe("running");
    expect(body.events.find((e) => e.type === "message")).toMatchObject({ note: "shorter" });
    await waitFor(store, task.id);
    store.approve(task.id);
    const again = await send(app, task.id, { note: "more" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toMatch(/approved/);
    expect((await send(app, "nope", { note: "x" })).status).toBe(404);
  });
});

describe("model calls", () => {
  let server: Server | null = null;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = null;
  });

  async function modelServer(reply: () => Promise<string>): Promise<{ baseUrl: string; closed: Promise<void> }> {
    let markClosed = () => {};
    const closed = new Promise<void>((resolve) => (markClosed = resolve));
    server = createServer((req, res) => {
      res.on("close", markClosed);
      void reply().then((content) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, closed };
  }

  const request = (baseUrl: string, signal?: AbortSignal): ChatRequest => ({
    provider: { id: "fake", baseUrl },
    model: "m",
    messages: [{ role: "user", content: "hi" }],
    signal,
  });

  it("answers normally without a signal", async () => {
    const { baseUrl } = await modelServer(async () => "hello");
    expect(await realChat(request(baseUrl))).toBe("hello");
  });
  it("drops the connection when the signal aborts", async () => {
    const { baseUrl, closed } = await modelServer(() => new Promise(() => {}));
    const controller = new AbortController();
    const call = realChat(request(baseUrl, controller.signal));
    const rejected = expect(call).rejects.toThrow();
    await settle();
    controller.abort();
    await rejected;
    await closed;
  });
  it("refuses to start when the signal is already aborted", async () => {
    const { baseUrl } = await modelServer(async () => "hello");
    await expect(realChat(request(baseUrl, AbortSignal.abort()))).rejects.toThrow();
  });
});

describe("http stop and approval", () => {
  const post = (app: ReturnType<typeof createApp>, path: string, headers: Record<string, string> = {}) =>
    app.request(path, { method: "POST", headers });

  async function setup(holdRole: "worker" | null) {
    const r = await registry();
    const { chat, held } = heldChat(holdRole);
    const store = new TaskStore(r, chat, null);
    return { app: createApp(config(), r, store), store, held };
  }

  it("stops a running task and answers 409 afterwards", async () => {
    const { app, store, held } = await setup("worker");
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    const res = await post(app, `/api/tasks/${id}/stop`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Task).status).toBe("stopped");
    const again = await post(app, `/api/tasks/${id}/stop`);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toMatch(/stopped/);
    expect((await post(app, "/api/tasks/nope/stop")).status).toBe(404);
    held[0]!.reply("x");
  });
  it("answers 409 when stopping a finished task", async () => {
    const { app, store } = await setup(null);
    const t = await finished(store);
    const res = await post(app, `/api/tasks/${t.id}/stop`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/awaiting_approval/);
  });
  it("stops all running tasks", async () => {
    const { app, store, held } = await setup("worker");
    store.create("one");
    store.create("two");
    await until(() => held.length === 2);
    const res = await post(app, "/api/stop");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { stopped: Task[] }).stopped).toHaveLength(2);
    expect(store.list().every((t) => t.status === "stopped")).toBe(true);
    const none = await post(app, "/api/stop");
    expect(((await none.json()) as { stopped: Task[] }).stopped).toEqual([]);
    held.forEach((h) => h.reply("x"));
  });
  it("approves and rejects, with 409 for repeats and wrong states", async () => {
    const { app, store } = await setup(null);
    const a = await finished(store);
    const b = await finished(store);
    const approved = await post(app, `/api/tasks/${a.id}/approve`);
    expect(approved.status).toBe(200);
    expect(((await approved.json()) as Task).status).toBe("approved");
    expect((await post(app, `/api/tasks/${a.id}/approve`)).status).toBe(409);
    expect((await post(app, `/api/tasks/${a.id}/reject`)).status).toBe(409);
    const rejected = await post(app, `/api/tasks/${b.id}/reject`);
    expect(rejected.status).toBe(200);
    expect(((await rejected.json()) as Task).status).toBe("rejected");
    expect((await post(app, `/api/tasks/${b.id}/approve`)).status).toBe(409);
    expect((await post(app, "/api/tasks/nope/approve")).status).toBe(404);
    expect((await post(app, "/api/tasks/nope/reject")).status).toBe(404);
  });
  it("answers 409 for approving a running or stopped task", async () => {
    const { app, store, held } = await setup("worker");
    const id = store.create("hello").id;
    await until(() => held.length === 1);
    expect((await post(app, `/api/tasks/${id}/approve`)).status).toBe(409);
    await post(app, `/api/tasks/${id}/stop`);
    expect((await post(app, `/api/tasks/${id}/approve`)).status).toBe(409);
    expect((await post(app, `/api/tasks/${id}/reject`)).status).toBe(409);
    held[0]!.reply("x");
  });
});

describe("origin guard", () => {
  const foreign = { origin: "https://evil.example" };

  async function setup() {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    return { app: createApp(config(), r, store), store };
  }

  it("refuses mutating requests from another origin", async () => {
    const { app, store } = await setup();
    const t = await finished(store);
    for (const path of ["/api/tasks", "/api/stop", "/api/models/refresh", `/api/tasks/${t.id}/stop`, `/api/tasks/${t.id}/approve`, `/api/tasks/${t.id}/reject`]) {
      const res = await app.request(path, { method: "POST", headers: foreign, body: JSON.stringify({ prompt: "x" }) });
      expect(res.status, path).toBe(403);
    }
    expect(store.get(t.id)!.status).toBe("awaiting_approval");
    expect(store.list()).toHaveLength(1);
  });
  it("refuses an opaque origin", async () => {
    const { app } = await setup();
    const res = await app.request("/api/stop", { method: "POST", headers: { origin: "null" } });
    expect(res.status).toBe(403);
  });
  it("refuses another port on the same host", async () => {
    const { app } = await setup();
    const res = await app.request("/api/stop", { method: "POST", headers: { origin: "http://localhost:9999" } });
    expect(res.status).toBe(403);
  });
  it("allows the app's own origin and a missing origin", async () => {
    const { app, store } = await setup();
    const t = await finished(store);
    const own = await app.request(`/api/tasks/${t.id}/approve`, { method: "POST", headers: { origin: "http://localhost" } });
    expect(own.status).toBe(200);
    const none = await app.request("/api/stop", { method: "POST" });
    expect(none.status).toBe(200);
  });
  it("does not block reads from another origin", async () => {
    const { app } = await setup();
    expect((await app.request("/api/tasks", { headers: foreign })).status).toBe(200);
  });
  it("refuses a host name it does not know, as a DNS rebinding page would send", async () => {
    const { app, store } = await setup();
    const rebound = { host: "rebind.attacker:4471", origin: "http://rebind.attacker:4471", "content-type": "text/plain" };
    const write = await app.request("http://rebind.attacker:4471/api/tasks", { method: "POST", headers: rebound, body: JSON.stringify({ prompt: "x" }) });
    expect(write.status).toBe(403);
    const read = await app.request("http://rebind.attacker:4471/api/tasks", { headers: { host: "rebind.attacker:4471" } });
    expect(read.status).toBe(403);
    expect(store.list()).toHaveLength(0);
  });
  it("accepts loopback names on any port", async () => {
    const { app } = await setup();
    for (const host of ["localhost:5173", "127.0.0.1:4400", "[::1]:4400"]) {
      const res = await app.request(`http://${host}/api/stop`, { method: "POST", headers: { host, origin: `http://${host}` } });
      expect(res.status, host).toBe(200);
    }
  });
  async function proxied(allowedHosts: string[]) {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const auth = new Auth(mkdtempSync(join(tmpdir(), "annex-core-")));
    const authorization = `Bearer ${readFileSync(auth.ownerTokenPath, "utf8").trim()}`;
    const app = createApp(config({ server: { host: "127.0.0.1", port: 4400, allowedHosts, auth: "token" } }), r, store, auth);
    return { app, authorization };
  }
  it("accepts a listed host behind a TLS proxy that keeps the Host header", async () => {
    const { app, authorization } = await proxied(["Agents.Example.com"]);
    const headers = { authorization, host: "agents.example.com", origin: "https://agents.example.com" };
    expect((await app.request("http://agents.example.com/api/stop", { method: "POST", headers })).status).toBe(200);
    const other = { authorization, host: "agents.example.com", origin: "https://evil.example" };
    expect((await app.request("http://agents.example.com/api/stop", { method: "POST", headers: other })).status).toBe(403);
  });
  it("accepts a listed origin behind a proxy that rewrites the Host header", async () => {
    const { app, authorization } = await proxied(["agents.example.com"]);
    const headers = { authorization, host: "127.0.0.1:4400", origin: "https://agents.example.com" };
    expect((await app.request("http://127.0.0.1:4400/api/stop", { method: "POST", headers })).status).toBe(200);
  });
});

describe("old saved tasks", () => {
  it("keeps a task finished before approvals existed out of the approval queue", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "tasks-"));
    const old = { id: "old", prompt: "p", status: "done", createdAt: "2026-01-01T00:00:00Z", result: "r", events: [] };
    writeFileSync(join(dir, "tasks.json"), JSON.stringify([old]));
    const store = new TaskStore(await registry(), heldChat(null).chat, dir);
    expect(store.get("old")!.status).toBe("done");
    expect(() => store.approve("old")).toThrow(TaskStateError);
  });
});

describe("a restart during a revision", () => {
  it("returns the task to approval with the earlier answer", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "tasks-"));
    const r = await registry();
    let hold = false;
    const chat: ChatFn = (req) => {
      const role = roleOf(req);
      if (role === "worker" && hold) return new Promise(() => undefined);
      if (role === "router") return Promise.resolve('{"skill":"answer","reason":"x"}');
      if (role === "overseer") return Promise.resolve('{"verdict":"approve","notes":"ok"}');
      return Promise.resolve("first");
    };
    const store = new TaskStore(r, chat, dir);
    const task = await waitFor(store, store.create("hello").id);
    hold = true;
    store.message(task.id, "change it");
    const reloaded = new TaskStore(await registry(), heldChat(null).chat, dir);
    const t = reloaded.get(task.id)!;
    expect(t.status).toBe("awaiting_approval");
    expect(t.result).toBe("first");
    expect(t.events.at(-1)).toMatchObject({ type: "failed" });
    expect((t.events.at(-1) as { error: string }).error).toMatch(/revision was interrupted by a restart.*earlier answer still waits/);
    expect(reloaded.approve(task.id).status).toBe("approved");
  });
  it("still fails a first run that was interrupted", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "tasks-"));
    const { chat } = heldChat("worker");
    const store = new TaskStore(await registry(), chat, dir);
    const id = store.create("hello").id;
    await until(() => store.get(id)!.events.some((e) => e.type === "assigned"));
    const reloaded = new TaskStore(await registry(), heldChat(null).chat, dir);
    expect(reloaded.get(id)!.status).toBe("failed");
  });
});

describe("request size", () => {
  const post = (app: ReturnType<typeof createApp>, path: string, body: string, headers: Record<string, string> = {}) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

  async function appWithTask() {
    const r = await registry();
    const store = new TaskStore(r, heldChat(null).chat, null);
    const app = createApp(config(), r, store);
    const task = await waitFor(store, store.create("hello").id);
    return { app, store, task };
  }

  it("refuses a huge task body with 413 and starts no task", async () => {
    const { app, store } = await appWithTask();
    const before = store.list().length;
    const res = await post(app, "/api/tasks", JSON.stringify({ prompt: "x".repeat(400_000) }));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/too large/);
    expect(store.list()).toHaveLength(before);
  });
  it("refuses a huge message body with 413 and leaves the task alone", async () => {
    const { app, store, task } = await appWithTask();
    const res = await post(app, `/api/tasks/${task.id}/message`, JSON.stringify({ note: "x".repeat(400_000) }));
    expect(res.status).toBe(413);
    expect(store.get(task.id)!.status).toBe("awaiting_approval");
  });
  it("refuses on the declared Content-Length without reading the body", async () => {
    const { app, task } = await appWithTask();
    const res = await post(app, `/api/tasks/${task.id}/message`, "{}", { "content-length": "50000000" });
    expect(res.status).toBe(413);
    const created = await post(app, "/api/tasks", "{}", { "content-length": "50000000" });
    expect(created.status).toBe(413);
  });
  it("still accepts a body at the note limit", async () => {
    const { app, task } = await appWithTask();
    const res = await post(app, `/api/tasks/${task.id}/message`, JSON.stringify({ note: "x".repeat(20_000) }));
    expect(res.status).toBe(200);
  });
});
