import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { ProviderRule } from "../src/data-policy.js";
import { Guard } from "../src/guard.js";
import type { AgentMessage, ChatFn, TurnFn, TurnRequest } from "../src/llm.js";
import { scheduleTools } from "../src/owner-tools.js";
import { PROJECTS_FILE, ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import type { Scheduler } from "../src/schedules.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskOptions } from "../src/tasks.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "acme", baseUrl: "http://acme.test/v1" },
  { id: "other", baseUrl: "http://other.test/v1" },
];
const SERVED: Record<string, string[]> = { home: ["small"], acme: ["big"], other: ["mid"] };
const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "acme/big": { roles: ["worker", "overseer"], score: 0.9 },
  "other/mid": { roles: ["worker", "overseer"], score: 0.6 },
};
const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-rules-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>) => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const toolResults = (messages: AgentMessage[]) => messages.filter((m) => m.role === "tool").map((m) => String(m.content));

async function setup() {
  const folder = tmp("repo");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
  const dir = tmp("data");
  const home = tmp("home");
  const config = normalizeConfig({ server: { auth: "token" }, providers: PROVIDERS, models: MODELS });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const asked: string[] = [];
  const chat: ChatFn = async (req) => {
    asked.push(req.provider.id);
    return String(req.messages[0]!.content).includes("oversee") ? '{"verdict":"approve","notes":""}' : "answer";
  };
  const tasks = new TaskStore(registry, chat, dir, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, undefined, guard, "files");
  const openProjects = () => new ProjectStore(dir, home, { knownProvider: (name) => registry.namesProvider(name) });
  let projects = openProjects();
  const wire = () => {
    tasks.useProjects(projects);
    guard.useProjectProviders((id) => projects.providersOf(id));
  };
  wire();
  let reply: (req: TurnRequest) => ReturnType<TurnFn> = async () => ({ content: "ok", toolCalls: [] });
  const seen: { provider: string; req: TurnRequest }[] = [];
  let scheduler: Scheduler | undefined;
  const chats = new ChatService({
    registry,
    turn: async (req) => {
      seen.push({ provider: req.provider.id, req });
      return reply(req);
    },
    home,
    sandboxDir: join(home, "sbx"),
    repos: () => [],
    resolveRepo: () => folder,
    guard,
    projects,
    startJob: (prompt, options) => tasks.create(prompt, options),
    ownerTools: (view, project, creator) => (scheduler ? scheduleTools(scheduler, view, project?.id, creator) : []),
  });
  const assistant = createAssistant(chats, home, () => folder);
  scheduler = assistant.scheduler;
  const auth = new Auth(dir);
  const app = createApp(config, registry, tasks, auth, chats, { ...assistant, home }, undefined, home, null, undefined, undefined, projects);
  const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const api = async (path: string, body?: unknown, token = owner, method = body === undefined ? "GET" : "POST") => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const finished = async (id: string): Promise<Task> => {
    for (;;) {
      const task = tasks.get(id)!;
      if (task.status !== "queued" && task.status !== "running") return task;
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const run = (options?: TaskOptions, by?: Parameters<TaskStore["create"]>[2]) => finished(tasks.create("Say hello", options, by).id);
  return {
    dir, tasks, chats, guard, auth, asked, seen, api, run, assistant,
    get projects() { return projects; },
    reopenProjects: () => { projects = openProjects(); wire(); },
    script: (next: typeof reply) => { reply = next; },
  };
}

const errorOf = (task: Task) => (task.events.at(-1) as { error?: string }).error;

describe("provider rules on a task", () => {
  it("never sends a task to a provider it forbids, router and overseer included", async () => {
    const s = await setup();
    const task = await s.run({ providers: { forbid: ["acme"] } });
    expect(task.status).toBe("awaiting_approval");
    expect(s.asked.length).toBeGreaterThan(1);
    expect(s.asked).not.toContain("acme");
  });

  it("sends a task only to the providers it allows, and forbid wins over allow", async () => {
    const s = await setup();
    await s.run({ providers: { allow: ["other"] } });
    expect(new Set(s.asked)).toEqual(new Set(["other"]));
    s.asked.length = 0;
    const none = await s.run({ providers: { allow: ["acme"], forbid: ["acme"] } });
    expect(none.status).toBe("failed");
    expect(s.asked).toEqual([]);
  });

  it("does not loosen the data policy: an allowed provider still has to fit the level", async () => {
    const s = await setup();
    const task = await s.run({ data: "no-training", providers: { allow: ["acme"] } });
    expect(task.status).toBe("failed");
    expect(errorOf(task)).toMatch(/No worker model may take this job/);
    expect(s.asked).toEqual([]);
  });

  it("tells one subscription from the other", async () => {
    const s = await setup();
    const destination = (id: string) => ({ id: `subscription/${id}`, provider: "subscription", data: "allow" as const });
    const refused = (rule: ProviderRule, id: string) => s.guard.refusal(destination(id), { data: "allow", by: "owner", ref: "x", providers: rule }) !== null;
    expect(refused({ forbid: ["subscription/codex-cli"] }, "codex-cli")).toBe(true);
    expect(refused({ forbid: ["subscription/codex-cli"] }, "claude-code")).toBe(false);
    expect(refused({ forbid: ["subscription"] }, "claude-code")).toBe(true);
    expect(refused({ allow: ["subscription/claude-code"] }, "codex-cli")).toBe(true);
  });
});

describe("provider rules on a project", () => {
  it("apply to every task in it, whoever asks, next to the task's own rule", async () => {
    const s = await setup();
    s.projects.create({ id: "quiet", providers: { forbid: ["acme"] } }, "owner");
    await s.run({ project: "quiet" });
    await s.run({ project: "quiet", providers: { allow: ["acme", "other"] } });
    expect(s.asked).not.toContain("acme");
    const task = await s.run({ project: "quiet", providers: { allow: ["acme"] } });
    expect(task.status).toBe("failed");
    expect(errorOf(task)).toContain("the project quiet has a provider rule");
  });

  it("are changed and cleared by the owner, kept in the file, and still hold for a removed project", async () => {
    const s = await setup();
    s.projects.create({ id: "quiet", providers: { forbid: ["acme"] } }, "owner");
    s.reopenProjects();
    expect(s.projects.get("quiet")?.providers).toEqual({ forbid: ["acme"] });
    s.projects.remove("quiet");
    s.reopenProjects();
    expect(s.projects.providersOf("quiet")).toEqual({ forbid: ["acme"] });
    s.projects.create({ id: "loud", providers: { allow: ["home"] } }, "owner");
    expect(s.projects.update("loud", { providers: null }).providers).toBeUndefined();
    expect(() => s.projects.update("loud", { providers: { forbid: ["acmee"] } })).toThrow(/there is no provider called "acmee"/);
    s.projects.update("loud", { providers: { forbid: ["acme"] } });
    const file = join(s.dir, PROJECTS_FILE);
    writeFileSync(file, readFileSync(file, "utf8").replace('"forbid"', '"forbidden"'));
    expect(() => s.reopenProjects()).toThrow(/not a valid project list/);
  });
});

describe("provider rules on a chat", () => {
  const newChat = async (s: Awaited<ReturnType<typeof setup>>, providers?: ProviderRule) => (await s.chats.create(providers ? { providers } : {})).id;

  it("pick a model within the rule, and refuse a switch to one outside it", async () => {
    const s = await setup();
    const id = await newChat(s, { forbid: ["acme"] });
    await s.chats.ask(id, "hello");
    expect(s.seen.map((x) => x.provider)).toEqual(["other"]);
    await expect(s.chats.setModel(id, "acme/big")).rejects.toThrow(/provider acme is forbidden/);
  });

  it("keep its words from a chat that may use the forbidden provider, and offer no lasting notes", async () => {
    const s = await setup();
    await s.chats.ask(await newChat(s, { forbid: ["acme"] }), "the zanzibarplan price is 4.2M");
    expect(s.seen[0]!.req.tools?.map((t) => t.name)).not.toContain("remember");
    s.script(async (req) => (toolResults(req.messages).length ? { content: "done", toolCalls: [] } : call("search_chats", { query: "zanzibarplan" })));
    const found = async (rule?: ProviderRule) => {
      await s.chats.ask(await newChat(s, rule), "recall it");
      return toolResults(s.seen.at(-1)!.req.messages).join("\n");
    };
    expect(await found()).not.toContain("4.2M");
    expect(await found({ allow: ["acme"] })).not.toContain("4.2M");
    expect(await found({ forbid: ["acme", "home"] })).toContain("4.2M");
    expect(await found({ allow: ["other"] })).toContain("4.2M");
  });

  it("go with a job the chat schedules or hands off", async () => {
    const s = await setup();
    const id = await newChat(s, { forbid: ["acme"] });
    s.script(async (req) => (toolResults(req.messages).length ? { content: "done", toolCalls: [] } : call("schedule_job", { name: "daily", prompt: "say hi", every: "daily", time: "08:00" })));
    const stop = await s.chats.subscribe(id, 0, (_seq, event) => {
      if (event.type === "approval") s.chats.answerApproval(id, event.id, "once");
    });
    await s.chats.ask(id, "schedule it");
    stop();
    const job = s.assistant.scheduler.list()[0]!;
    expect(job.providers).toEqual({ forbid: ["acme"] });
    s.script(async () => ({ content: "hi", toolCalls: [] }));
    s.seen.length = 0;
    await s.assistant.scheduler.fire(job.id);
    expect(s.seen.map((x) => x.provider)).toEqual(["other"]);
    const { task } = await s.chats.handoff(id, { request: "do the rest" });
    expect(s.tasks.get(task)?.options?.providers).toEqual({ forbid: ["acme"] });
  });
});

describe("provider rules over the API", () => {
  it("are taken on tasks, chats, projects and schedules, and a rule that names nobody is refused", async () => {
    const s = await setup();
    const providers = { forbid: ["acme"] };
    expect(await s.api("/api/tasks", { prompt: "hi", providers })).toMatchObject({ status: 201, body: { options: { providers } } });
    expect(await s.api("/api/chats", { providers })).toMatchObject({ status: 201 });
    expect(await s.api("/api/projects", { id: "quiet", providers })).toMatchObject({ status: 201, body: { providers } });
    expect(await s.api("/api/schedules", { name: "n", prompt: "p", every: "daily", time: "08:00", providers })).toMatchObject({ status: 200, body: { providers } });
    for (const bad of [{ forbid: ["acmee"] }, { forbid: [] }, {}, { deny: ["acme"] }, "acme", null]) {
      expect(await s.api("/api/tasks", { prompt: "hi", providers: bad })).toMatchObject({ status: 400, body: { error: expect.stringContaining("providers") } });
      expect((await s.api("/api/chats", { providers: bad })).status).toBe(400);
      expect((await s.api("/api/schedules", { name: "n", prompt: "p", every: "daily", time: "08:00", providers: bad })).status).toBe(400);
    }
  });

  it("let a named token tighten its own task but never leave the project's rule", async () => {
    const s = await setup();
    const token = s.auth.createToken("alice").token;
    s.projects.create({ id: "quiet", providers: { forbid: ["acme"] }, tokens: ["alice"] }, "owner");
    const made = await s.api("/api/tasks", { prompt: "hi", project: "quiet", providers: { allow: ["acme"] } }, token);
    expect(made.status).toBe(201);
    const id = String(made.body.id);
    for (let i = 0; i < 200 && s.tasks.get(id)!.status !== "failed"; i++) await new Promise((r) => setTimeout(r, 5));
    expect(s.tasks.get(id)!.status).toBe("failed");
    expect(s.asked).toEqual([]);
  });
});
