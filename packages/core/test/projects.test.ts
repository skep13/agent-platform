import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SSEStreamingApi } from "hono/streaming";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { readMemory, writeMemory } from "../src/knowledge.js";
import type { AgentMessage, ChatFn, TurnFn, TurnRequest } from "../src/llm.js";
import { forgetTool, scheduleTools } from "../src/owner-tools.js";
import { DEFAULT_APPROVALS, PROJECTS_FILE, ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { creatorCheck, type Scheduler } from "../src/schedules.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, uploadsOf, type Task } from "../src/tasks.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
];
const SERVED: Record<string, string[]> = { home: ["small"], cloud: ["big"] };
const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "cloud/big": { roles: ["worker", "overseer"], score: 0.9 },
};
const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const WORKER_PROMPT_START = "You are a helpful";
const posix = process.platform !== "win32";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-projects-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const toolResults = (messages: AgentMessage[]) => messages.filter((m) => m.role === "tool").map((m) => String(m.content));
const systemOf = (req: TurnRequest) => String(req.messages.find((m) => m.role === "system")?.content ?? "");
const call = (name: string, args: Record<string, unknown>) => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const answer = (content: string): Script => async () => ({ content, toolCalls: [] });
const thenAnswer = (first: ReturnType<typeof call>, content: string): Script => async (req) => (toolResults(req.messages).length ? { content, toolCalls: [] } : first);

type Script = (req: TurnRequest) => ReturnType<TurnFn>;

function repo(): string {
  const folder = tmp("repo");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
  return folder;
}

async function setup(extra: Record<string, unknown> = {}) {
  const folder = repo();
  const dir = tmp("data");
  const home = tmp("home");
  const config = normalizeConfig({ server: { auth: "token" }, providers: PROVIDERS, models: MODELS, ...extra });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const asked: { provider: string; system: string; all: string }[] = [];
  let usagePerCall = 0;
  let workerGate: Promise<void> | null = null;
  const holdWorkers = () => {
    let release!: () => void;
    workerGate = new Promise((resolve) => (release = resolve));
    return () => {
      workerGate = null;
      release();
    };
  };
  const chat: ChatFn = async (req) => {
    asked.push({ provider: req.provider.id, system: String(req.messages[0]!.content), all: JSON.stringify(req.messages) });
    if (workerGate && String(req.messages[0]!.content).startsWith(WORKER_PROMPT_START)) await workerGate;
    if (usagePerCall) req.onUsage?.({ inputTokens: usagePerCall, outputTokens: 0 });
    if (String(req.messages[0]!.content).includes("oversee")) return '{"verdict":"approve","notes":""}';
    return "answer";
  };
  const tasks = new TaskStore(registry, chat, dir, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, undefined, guard, "files");
  const auth = new Auth(dir);
  const projects = new ProjectStore(dir, home, { knownToken: (name) => auth.listTokens().some((t) => t.name.toLowerCase() === name.toLowerCase()) });
  tasks.useProjects(projects);
  guard.useProjectBudgets((id) => projects.budgetOf(id));
  const seen: { provider: string; req: TurnRequest }[] = [];
  const scripts: { home: Script; cloud: Script } = { home: answer("ok"), cloud: answer("ok") };
  const turn: TurnFn = async (req) => {
    seen.push({ provider: req.provider.id, req });
    return req.provider.id === "home" ? scripts.home(req) : scripts.cloud(req);
  };
  let scheduler: Scheduler | undefined;
  const chats: ChatService = new ChatService({
    registry,
    turn,
    home,
    sandboxDir: join(home, "sbx"),
    repos: () => [],
    resolveRepo: () => folder,
    guard,
    projects,
    ownerTools: (view, project, creator) => (scheduler ? [forgetTool(project?.home ?? home, project?.view ?? view), ...scheduleTools(scheduler, view, project?.id, creator, (id) => chats.projectRepo(id))] : []),
  });
  const assistant = createAssistant(chats, home, () => folder);
  scheduler = assistant.scheduler;
  const app = createApp(config, registry, tasks, auth, chats, { ...assistant, home }, undefined, home, null, undefined, undefined, projects);
  const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const api = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const named = async (name: string): Promise<string> => (await api(owner, "POST", "/api/tokens", { name })).json.token;
  const project = async (body: Record<string, unknown>) => {
    const made = await api(owner, "POST", "/api/projects", body);
    expect(made.status).toBe(201);
    return made.json;
  };
  const settle = (id: string): Promise<Task> =>
    new Promise((resolve) => {
      const check = () => {
        const t = tasks.get(id)!;
        if (t.status !== "queued" && t.status !== "running") resolve(t);
        else setTimeout(check, 5);
      };
      check();
    });
  const startTask = async (token: string, body: Record<string, unknown>) => {
    const made = await api(token, "POST", "/api/tasks", { prompt: "Say hello", ...body });
    expect(made.status).toBe(201);
    return settle(made.json.id);
  };
  const chatIn = async (projectId?: string, data?: "local-only" | "allow") => (await chats.create({ repo: folder, anyFolder: true, ...(projectId ? { project: projectId } : {}), ...(data ? { data } : {}) })).id;
  const cloudSaw = () => seen.filter((s) => s.provider === "cloud").map((s) => JSON.stringify(s.req.messages)).join("\n");
  return { dir, home, folder, app, api, owner, named, project, projects, tasks, chats, assistant, auth, asked, seen, scripts, startTask, settle, chatIn, cloudSaw, holdWorkers, setUsage: (n: number) => (usagePerCall = n) };
}

describe("project store", () => {
  it("saves projects with today's approval rules by default in a private file and reads them back", async () => {
    const dir = tmp("store");
    const store = new ProjectStore(dir, tmp("home"));
    const made = store.create({ id: "site", name: "Web site", data: "no-training", budget: { daily: 2 } }, "owner");
    expect(made).toMatchObject({ id: "site", name: "Web site", data: "no-training", budget: { daily: 2 }, approvals: DEFAULT_APPROVALS, tokens: [], createdBy: "owner" });
    expect(DEFAULT_APPROVALS).toEqual({ apply: "owner", pullRequest: "owner", commands: "granted" });
    if (posix) expect(statSync(join(dir, PROJECTS_FILE)).mode & 0o777).toBe(0o600);
    expect(new ProjectStore(dir, tmp("home")).get("site")).toEqual(made);
  });

  it("refuses bad ids, unknown settings, bad levels, rules and budgets", () => {
    const store = new ProjectStore(tmp("store"), tmp("home"));
    expect(() => store.create({ id: "Bad Id" }, "owner")).toThrow(/id must be/);
    expect(() => store.create({ id: "a", colour: "red" }, "owner")).toThrow(/colour is not a project setting/);
    expect(() => store.create({ id: "a", data: "public" }, "owner")).toThrow(/data must be/);
    expect(() => store.create({ id: "a", approvals: { deploy: "owner" } }, "owner")).toThrow(/approvals.deploy is not a known action/);
    expect(() => store.create({ id: "a", approvals: { apply: "anyone" } }, "owner")).toThrow(/approvals.apply must be/);
    expect(() => store.create({ id: "a", budget: { monthly: -1 } }, "owner")).toThrow(/budget.monthly/);
    expect(store.list()).toEqual([]);
  });

  it("never gives a removed project's id to a new project", () => {
    const store = new ProjectStore(tmp("store"), tmp("home"));
    store.create({ id: "old" }, "owner");
    store.remove("old");
    expect(() => store.create({ id: "old" }, "owner")).toThrow(/belonged to a removed project/);
  });

  it("stops the core with a clear message when the project file is damaged", () => {
    const dir = tmp("store");
    writeFileSync(join(dir, PROJECTS_FILE), "{ not json");
    expect(() => new ProjectStore(dir, tmp("home"))).toThrow(new RegExp(`${PROJECTS_FILE} is not a valid project list`));
  });

  it("treats a missing project as owner-only and local-only", () => {
    const store = new ProjectStore(tmp("store"), tmp("home"));
    expect(store.ruleFor("gone", "apply")).toBe("owner");
    expect(store.dataBase("gone", "allow")).toBe("local-only");
    expect(store.ruleFor(undefined, "apply")).toBe("owner");
    expect(store.ruleFor(undefined, "commands")).toBe("granted");
    expect(store.dataBase(undefined, "allow")).toBe("allow");
  });
});

describe("project memory in chats", () => {
  it("shows install notes and this project's notes, never another project's", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    await s.project({ id: "bravo" });
    writeMemory(s.home, "- install fact INSTALL-1\n");
    writeMemory(s.projects.memoryHome("alpha"), "- alpha fact ALPHA-2\n");
    writeMemory(s.projects.memoryHome("bravo"), "- bravo fact BRAVO-3\n");
    await s.chats.ask(await s.chatIn("alpha"), "hello");
    const system = systemOf(s.seen.at(-1)!.req);
    expect(system).toContain("INSTALL-1");
    expect(system).toContain("ALPHA-2");
    expect(system).not.toContain("BRAVO-3");
    await s.chats.ask(await s.chatIn(), "hello");
    const installSystem = systemOf(s.seen.at(-1)!.req);
    expect(installSystem).toContain("INSTALL-1");
    expect(installSystem).not.toContain("ALPHA-2");
  });

  it("remembers into the project's own notes, which other projects and install chats never see", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    await s.project({ id: "bravo" });
    s.scripts.cloud = thenAnswer(call("remember", { note: "deploy key is in vault slot DK-4471" }), "ok");
    await s.chats.ask(await s.chatIn("alpha"), "remember where the deploy key is");
    expect(readMemory(s.home)).toBe("");
    expect(readMemory(s.projects.memoryHome("alpha"))).toBe("- deploy key is in vault slot DK-4471\n");
    s.scripts.cloud = answer("ok");
    await s.chats.ask(await s.chatIn("bravo"), "hello");
    await s.chats.ask(await s.chatIn(), "hello");
    expect(JSON.stringify(s.seen.slice(-2).map((x) => x.req.messages))).not.toContain("DK-4471");
  });

  it("lets forget in a project chat touch only that project's notes", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    writeMemory(s.home, "- install says ZETA\n");
    writeMemory(s.projects.memoryHome("alpha"), "- alpha says ZETA\n");
    s.scripts.cloud = thenAnswer(call("forget", { text: "ZETA" }), "done");
    await s.chats.ask(await s.chatIn("alpha"), "forget ZETA");
    expect(readMemory(s.home)).toBe("- install says ZETA\n");
    expect(readMemory(s.projects.memoryHome("alpha"))).toBe("");
  });

  it("keeps search_chats inside the project and away from other projects", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    await s.project({ id: "bravo" });
    await s.chats.ask(await s.chatIn("alpha"), "the alpha launch code is LC-9081");
    await s.chats.ask(await s.chatIn(), "the shared wifi is WF-1200");
    s.scripts.cloud = thenAnswer(call("search_chats", { query: "launch code wifi" }), "done");
    await s.chats.ask(await s.chatIn("bravo"), "what was the launch code?");
    const bravoResults = toolResults(s.seen.at(-1)!.req.messages).join("\n");
    expect(bravoResults).toContain("WF-1200");
    expect(bravoResults).not.toContain("LC-9081");
    await s.chats.ask(await s.chatIn(), "what was the launch code?");
    expect(toolResults(s.seen.at(-1)!.req.messages).join("\n")).not.toContain("LC-9081");
    await s.chats.ask(await s.chatIn("alpha"), "what was the launch code?");
    expect(toolResults(s.seen.at(-1)!.req.messages).join("\n")).toContain("LC-9081");
  });

  it("follows the project's data level for notes and models", async () => {
    const s = await setup();
    await s.project({ id: "ward", data: "local-only" });
    writeMemory(s.projects.memoryHome("ward"), "- ward note PRN-5500\n");
    await s.chats.ask(await s.chatIn("ward"), "hello");
    expect(s.seen.at(-1)!.provider).toBe("home");
    expect(systemOf(s.seen.at(-1)!.req)).toContain("PRN-5500");
    expect(s.cloudSaw()).not.toContain("PRN-5500");
  });
});

describe("project scheduled jobs", () => {
  it("keeps a job made in a project chat in that project, hidden from install chats and other projects", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    await s.project({ id: "bravo" });
    s.scripts.cloud = thenAnswer(call("schedule_job", { name: "alpha nightly", prompt: "check alpha", every: "daily", time: "09:00" }), "made");
    const maker = await s.chatIn("alpha");
    await s.chats.subscribe(maker, 0, (_seq, event: ChatEvent) => {
      if (event.type === "approval") setTimeout(() => s.chats.answerApproval(maker, event.id, "once"), 0);
    });
    await s.chats.ask(maker, "every night check alpha");
    const job = s.assistant.scheduler.list()[0]!;
    expect(job.project).toBe("alpha");
    s.scripts.cloud = thenAnswer(call("list_jobs", {}), "listed");
    await s.chats.ask(await s.chatIn(), "which jobs are there?");
    expect(toolResults(s.seen.at(-1)!.req.messages).join("\n")).not.toContain("alpha nightly");
    await s.chats.ask(await s.chatIn("bravo"), "which jobs are there?");
    expect(toolResults(s.seen.at(-1)!.req.messages).join("\n")).not.toContain("alpha nightly");
    s.scripts.cloud = thenAnswer(call("cancel_job", { id: job.id }), "tried");
    await s.chats.ask(await s.chatIn("bravo"), "cancel it");
    expect(toolResults(s.seen.at(-1)!.req.messages).join("\n")).toContain("No such job");
    expect(s.assistant.scheduler.list()).toHaveLength(1);
  });

  it("runs a project job in a chat of that project, with its notes", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    writeMemory(s.projects.memoryHome("alpha"), "- alpha runbook RB-77\n");
    const made = await s.api(s.owner, "POST", "/api/schedules", { name: "a", prompt: "check", every: "daily", time: "09:00", project: "alpha" });
    expect(made.status).toBe(200);
    await s.assistant.scheduler.fire(made.json.id);
    expect(systemOf(s.seen.at(-1)!.req)).toContain("RB-77");
    expect(s.chats.list().find((c) => c.id === s.assistant.scheduler.list()[0]!.lastChat)?.project).toBe("alpha");
  });

  it("refuses a job for a project that does not exist and filters the list by project", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    expect((await s.api(s.owner, "POST", "/api/schedules", { name: "x", prompt: "y", every: "daily", time: "09:00", project: "nope" })).status).toBe(400);
    await s.api(s.owner, "POST", "/api/schedules", { name: "in alpha", prompt: "y", every: "daily", time: "09:00", project: "alpha" });
    await s.api(s.owner, "POST", "/api/schedules", { name: "install", prompt: "y", every: "daily", time: "09:00" });
    const listed = await s.api(s.owner, "GET", "/api/schedules?project=alpha");
    expect(listed.json.schedules.map((j: { name: string }) => j.name)).toEqual(["in alpha"]);
  });
});

describe("project tasks", () => {
  it("gives a project task's worker the install notes and its project's notes only, and leaves other tasks as before", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    await s.project({ id: "bravo" });
    writeMemory(s.home, "- install fact INSTALL-1\n");
    await s.api(s.owner, "PUT", "/api/projects/alpha/memory", { text: "- alpha fact ALPHA-2\n" });
    await s.api(s.owner, "PUT", "/api/projects/bravo/memory", { text: "- bravo fact BRAVO-3\n" });
    await s.startTask(s.owner, { project: "alpha" });
    const workers = s.asked.filter((a) => a.system.startsWith(WORKER_PROMPT_START));
    expect(workers.at(-1)!.system).toContain("INSTALL-1");
    expect(workers.at(-1)!.system).toContain("ALPHA-2");
    expect(s.asked.map((a) => a.all).join("\n")).not.toContain("BRAVO-3");
    await s.startTask(s.owner, {});
    const plain = s.asked.filter((a) => a.system.startsWith(WORKER_PROMPT_START)).at(-1)!;
    expect(plain.system).not.toContain("INSTALL-1");
    expect(plain.system).not.toContain("ALPHA-2");
  });

  it("uses the project's data level; a named token cannot loosen it, the owner can", async () => {
    const s = await setup();
    await s.project({ id: "ward", data: "local-only" });
    const nurse = await s.named("nurse");
    await s.api(s.owner, "POST", "/api/projects/ward/tokens", { name: "nurse" });
    await s.startTask(s.owner, { project: "ward" });
    expect(s.asked.every((a) => a.provider === "home")).toBe(true);
    await s.startTask(nurse, { project: "ward", data: "allow" });
    expect(s.asked.every((a) => a.provider === "home")).toBe(true);
    await s.startTask(s.owner, { project: "ward", data: "allow" });
    expect(s.asked.some((a) => a.provider === "cloud")).toBe(true);
  });

  it("stops a project's work at its own budget without touching other work", async () => {
    const s = await setup();
    await s.project({ id: "small", budget: { dailyTokens: 10 } });
    s.setUsage(50);
    expect((await s.startTask(s.owner, { project: "small" })).status).toBe("awaiting_approval");
    const refused = await s.startTask(s.owner, { project: "small" });
    expect(refused.status).toBe("failed");
    expect(JSON.stringify(refused.events)).toContain("daily token limit for project small");
    expect((await s.startTask(s.owner, {})).status).toBe("awaiting_approval");
    const shown = await s.api(s.owner, "GET", "/api/projects/small");
    expect(shown.json.usage.day.tokens).toBeGreaterThanOrEqual(50);
  });
});

describe("named tokens and projects", () => {
  it("hides a project's tasks from a token without a grant, everywhere a task can be reached", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    const hidden = await s.startTask(s.owner, { project: "secret" });
    const open = await s.startTask(s.owner, {});
    const listed = (await s.api(guest, "GET", "/api/tasks")).json.tasks.map((t: Task) => t.id);
    expect(listed).toContain(open.id);
    expect(listed).not.toContain(hidden.id);
    for (const [method, path] of [["GET", `/api/tasks/${hidden.id}`], ["GET", `/api/tasks/${hidden.id}/diff`], ["GET", `/api/tasks/${hidden.id}/actions`], ["POST", `/api/tasks/${hidden.id}/approve`], ["POST", `/api/tasks/${hidden.id}/reject`], ["POST", `/api/tasks/${hidden.id}/message`]] as const) {
      expect((await s.api(guest, method, path, method === "POST" ? { note: "x" } : undefined)).status, `${method} ${path}`).toBe(404);
    }
    expect(s.tasks.get(hidden.id)!.status).toBe("awaiting_approval");
    expect((await s.api(guest, "POST", "/api/tasks", { prompt: "hi", project: "secret" })).status).toBe(400);
    expect((await s.api(guest, "GET", "/api/projects")).json.projects).toEqual([]);
    expect((await s.api(guest, "GET", "/api/projects/secret")).status).toBe(404);
  });

  it("lets a granted token see and use the project, without seeing the grant list or budget", async () => {
    const s = await setup();
    await s.project({ id: "shared", budget: { daily: 5 } });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    const mine = await s.startTask(helper, { project: "shared" });
    const owners = await s.startTask(s.owner, { project: "shared" });
    const listed = (await s.api(helper, "GET", "/api/tasks?project=shared")).json.tasks.map((t: Task) => t.id);
    expect(listed.sort()).toEqual([mine.id, owners.id].sort());
    const view = (await s.api(helper, "GET", "/api/projects")).json.projects;
    expect(view).toEqual([{ id: "shared", name: "shared", approvals: DEFAULT_APPROVALS }]);
  });

  it("keeps a token's own items visible after its grant is taken away, but not the rest of the project", async () => {
    const s = await setup();
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    const mine = await s.startTask(helper, { project: "shared" });
    const owners = await s.startTask(s.owner, { project: "shared" });
    expect((await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper")).status).toBe(200);
    const listed = (await s.api(helper, "GET", "/api/tasks")).json.tasks.map((t: Task) => t.id);
    expect(listed).toContain(mine.id);
    expect(listed).not.toContain(owners.id);
  });

  it("does not stream a hidden project's task events to a token", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    const res = await s.app.request("/api/events", { headers: { authorization: `Bearer ${guest}` } });
    const reader = res.body!.getReader();
    const hidden = (await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello", project: "secret" })).json.id as string;
    await s.settle(hidden);
    const open = (await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello" })).json.id as string;
    await s.settle(open);
    let text = "";
    const decoder = new TextDecoder();
    while (!text.includes(`"taskId":"${open}","event":{"type":"done"`)) text += decoder.decode((await reader.read()).value);
    await reader.cancel();
    expect(text).not.toContain(hidden);
  });

  it("hides a project's chats from a token without a grant", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    const made = await s.api(s.owner, "POST", "/api/chats", { project: "secret" });
    expect(made.status).toBe(201);
    expect(made.json.project).toBe("secret");
    const listed = (await s.api(guest, "GET", "/api/chats")).json.chats.map((c: { id: string }) => c.id);
    expect(listed).not.toContain(made.json.id);
    expect((await s.api(guest, "GET", `/api/chats/${made.json.id}`)).status).toBe(404);
    expect((await s.api(guest, "POST", `/api/chats/${made.json.id}/messages`, { text: "hi" })).status).toBe(404);
    expect((await s.api(guest, "POST", "/api/chats", { project: "secret" })).status).toBe(400);
  });

  it("stops only the tasks a token can see when it stops everything", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const hold = s.tasks as unknown as { run: (task: Task) => Promise<void> };
    const original = hold.run.bind(s.tasks);
    hold.run = async (task) => {
      await held;
      return original(task);
    };
    const hidden = (await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello", project: "secret" })).json.id as string;
    const stopped = (await s.api(guest, "POST", "/api/stop")).json.stopped.map((t: Task) => t.id);
    expect(stopped).not.toContain(hidden);
    expect(s.tasks.get(hidden)!.status).toBe("queued");
    release();
    await s.settle(hidden);
  });

  it("takes a revoked token off every project", async () => {
    const s = await setup();
    await s.project({ id: "shared" });
    await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    await s.api(s.owner, "DELETE", "/api/tokens/helper");
    expect(s.projects.get("shared")!.tokens).toEqual([]);
    expect((await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "nobody" })).status).toBe(400);
  });

  it("keeps projects the owner's to make, change and remove", async () => {
    const s = await setup();
    const guest = await s.named("guest");
    expect((await s.api(guest, "POST", "/api/projects", { id: "mine" })).status).toBe(403);
    await s.project({ id: "p" });
    expect((await s.api(guest, "PATCH", "/api/projects/p", { name: "x" })).status).toBe(403);
    expect((await s.api(guest, "DELETE", "/api/projects/p")).status).toBe(403);
    expect((await s.api(guest, "GET", "/api/projects/p/memory")).status).toBe(403);
  });
});

describe("project approval rules", () => {
  it("lets a granted token approve when the project says granted and refuses it when the project says owner", async () => {
    const s = await setup();
    await s.project({ id: "open", approvals: { apply: "granted" } });
    await s.project({ id: "strict", approvals: { apply: "owner" } });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/open/tokens", { name: "helper" });
    await s.api(s.owner, "POST", "/api/projects/strict/tokens", { name: "helper" });
    const inOpen = await s.startTask(s.owner, { project: "open" });
    const inStrict = await s.startTask(s.owner, { project: "strict" });
    expect((await s.api(helper, "POST", `/api/tasks/${inOpen.id}/approve`)).status).toBe(200);
    const refused = await s.api(helper, "POST", `/api/tasks/${inStrict.id}/approve`);
    expect(refused.status).toBe(403);
    expect(refused.json.error).toContain("only the owner token can apply or approve");
    expect((await s.api(helper, "POST", `/api/tasks/${inStrict.id}/apply`)).status).toBe(403);
    expect(s.tasks.get(inStrict.id)!.status).toBe("awaiting_approval");
    expect((await s.api(s.owner, "POST", `/api/tasks/${inStrict.id}/approve`)).status).toBe(200);
  });

  it("keeps pull requests owner-only unless the project lets granted tokens open them", async () => {
    const s = await setup();
    await s.project({ id: "open" });
    await s.project({ id: "publishing", approvals: { pullRequest: "granted" } });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/open/tokens", { name: "helper" });
    await s.api(s.owner, "POST", "/api/projects/publishing/tokens", { name: "helper" });
    const inOpen = await s.startTask(s.owner, { project: "open" });
    const inPublishing = await s.startTask(s.owner, { project: "publishing" });
    expect((await s.api(helper, "POST", `/api/tasks/${inOpen.id}/pr`, {})).status).toBe(403);
    const past = await s.api(helper, "POST", `/api/tasks/${inPublishing.id}/pr`, {});
    expect(past.status).toBe(409);
    expect(past.json.error).toContain("no worktree");
  });

  it("lets only the owner answer a project chat's questions when commands need the owner", async () => {
    const s = await setup();
    await s.project({ id: "open" });
    await s.project({ id: "strict", approvals: { commands: "owner" } });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/open/tokens", { name: "helper" });
    await s.api(s.owner, "POST", "/api/projects/strict/tokens", { name: "helper" });
    s.scripts.cloud = thenAnswer(call("schedule_job", { name: "j", prompt: "p", every: "daily", time: "09:00" }), "done");
    const answerAs = async (projectId: string, token: string) => {
      const id = (await s.api(s.owner, "POST", "/api/chats", { project: projectId })).json.id as string;
      const asked = new Promise<string>((resolve) => void s.chats.subscribe(id, 0, (_seq, e) => e.type === "approval" && resolve(e.id)));
      const finished = s.chats.ask(id, "make a job");
      const approval = await asked;
      const answered = await s.api(token, "POST", `/api/chats/${id}/approvals/${approval}`, { decision: "deny" });
      if (answered.status !== 200) s.chats.answerApproval(id, approval, "deny");
      await finished;
      return answered.status;
    };
    expect(await answerAs("open", helper)).toBe(200);
    expect(await answerAs("strict", helper)).toBe(403);
    expect(await answerAs("strict", s.owner)).toBe(200);
  });
});

describe("project lifecycle and repositories", () => {
  it("refuses to remove a project that still has unfinished tasks, chats or jobs, and keeps its notes on disk", async () => {
    const s = await setup();
    await s.project({ id: "busy" });
    await s.api(s.owner, "PUT", "/api/projects/busy/memory", { text: "- keep me\n" });
    const task = await s.startTask(s.owner, { project: "busy" });
    const refused = await s.api(s.owner, "DELETE", "/api/projects/busy");
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain("1 unfinished task(s)");
    await s.api(s.owner, "POST", `/api/tasks/${task.id}/reject`);
    const removed = await s.api(s.owner, "DELETE", "/api/projects/busy");
    expect(removed.status).toBe(200);
    expect(existsSync(join(removed.json.memory, "memory.md"))).toBe(true);
    expect((await s.api(s.owner, "GET", "/api/projects/busy")).status).toBe(404);
    expect((await s.api(s.owner, "POST", "/api/tasks", { prompt: "x", project: "busy" })).status).toBe(400);
  });

  it("stores the listed path of a project's repository, not the path it was given as", async () => {
    const real = repo();
    const link = join(tmp("link"), "repo-link");
    symlinkSync(real, link, "junction");
    const config = normalizeConfig({ server: { auth: "off" }, providers: PROVIDERS, models: MODELS });
    const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
    await registry.refresh();
    const tasks = new TaskStore(registry, async () => "answer", null, DEFAULT_MAX_REVISIONS, NO_SPLIT, { turn: async () => ({ content: "ok", toolCalls: [] }), workspace: link, repos: [], sandboxDir: tmp("sbx") });
    const projects = new ProjectStore(tmp("data"), tmp("home"), { knownRepo: (given) => tasks.resolveRepo(given) !== null, listedRepo: (given) => tasks.resolveRepo(given) });
    const made = projects.create({ id: "linked", repo: realpathSync.native(real) }, "owner");
    expect(made.repo).toBe(link);
  });

  it("holds a project's tasks to its repository", async () => {
    const workspace = repo();
    const other = repo();
    const config = normalizeConfig({ server: { auth: "off" }, providers: PROVIDERS, models: MODELS });
    const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
    await registry.refresh();
    const tasks = new TaskStore(registry, async () => "answer", null, DEFAULT_MAX_REVISIONS, NO_SPLIT, { turn: async () => ({ content: "ok", toolCalls: [] }), workspace, repos: [other], sandboxDir: tmp("sbx") });
    const projects = new ProjectStore(tmp("data"), tmp("home"), { knownRepo: (given) => tasks.resolveRepo(given) !== null });
    tasks.useProjects(projects);
    const app = createApp(config, registry, tasks, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, projects);
    const post = async (path: string, body: unknown) => {
      const res = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as Record<string, any> };
    };
    expect((await post("/api/projects", { id: "bad", repo: "/not/listed" })).status).toBe(400);
    expect((await post("/api/projects", { id: "side", repo: other })).status).toBe(201);
    const made = await post("/api/tasks", { prompt: "hello", project: "side" });
    expect(made.status).toBe(201);
    expect(made.json.options).toMatchObject({ project: "side", repo: other });
    const wrong = await post("/api/tasks", { prompt: "hello", project: "side", repo: workspace });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toContain("works only on");
  });
});

describe("a token whose grant is removed", () => {
  async function revoked() {
    const s = await setup();
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    return { ...s, helper };
  }

  it("can read but not act on its own project task", async () => {
    const s = await revoked();
    const task = await s.startTask(s.helper, { project: "shared" });
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    expect((await s.api(s.helper, "GET", `/api/tasks/${task.id}`)).status).toBe(200);
    expect((await s.api(s.helper, "GET", `/api/tasks/${task.id}/actions`)).status).toBe(200);
    for (const [path, body] of [["message", { note: "again" }], ["apply", {}], ["approve", undefined], ["approvals/abc", { decision: "once" }], ["pr", {}], ["pr/comments", { comments: [] }]] as const) {
      const refused = await s.api(s.helper, "POST", `/api/tasks/${task.id}/${path}`, body);
      expect(refused.status, path).toBe(403);
      expect(refused.json.error, path).toContain('no longer has project "shared"');
    }
    expect(s.tasks.get(task.id)!.status).toBe("awaiting_approval");
    expect((await s.api(s.helper, "POST", `/api/tasks/${task.id}/reject`)).status).toBe(200);
  });

  it("can read but not act on its own project chat", async () => {
    const s = await revoked();
    const chat = (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    expect((await s.api(s.helper, "GET", `/api/chats/${chat}`)).status).toBe(200);
    for (const [path, body] of [["messages", { text: "hi" }], ["approvals/abc", { decision: "once" }], ["mode", { mode: "plan" }], ["model", { model: "home/small" }], ["compact", undefined], ["apply", undefined], ["undo", undefined], ["discard", undefined], ["clear", undefined]] as const) {
      const refused = await s.api(s.helper, "POST", `/api/chats/${chat}/${path}`, body);
      expect(refused.status, path).toBe(403);
    }
    expect(s.seen).toHaveLength(0);
    expect((await s.api(s.helper, "DELETE", `/api/chats/${chat}`)).status).toBe(200);
  });

  it("gets no project notes, search or memory tools in its chat even past the routes", async () => {
    const s = await revoked();
    const chat = (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    await s.chats.ask(await s.chatIn("shared"), "the shared vault code is VC-3141");
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    await s.api(s.owner, "PUT", "/api/projects/shared/memory", { text: "- added after revoke AR-2718\n" });
    await s.chats.send(chat, "what is the vault code?", "helper");
    await new Promise<void>((resolve) => {
      const check = () => (s.seen.length >= 2 && s.chats.list().find((c) => c.id === chat)?.status === "idle" ? resolve() : setTimeout(check, 5));
      check();
    });
    const req = s.seen.at(-1)!.req;
    expect(systemOf(req)).not.toContain("AR-2718");
    const tools = (req.tools ?? []).map((t) => t.name);
    expect(tools).not.toContain("search_chats");
    expect(tools).not.toContain("remember");
    expect(tools).not.toContain("forget");
    expect(tools).not.toContain("schedule_job");
  });

  it("gets no project notes when its own task is revised", async () => {
    const s = await revoked();
    const task = await s.startTask(s.helper, { project: "shared" });
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    await s.api(s.owner, "PUT", "/api/projects/shared/memory", { text: "- task note TN-1618\n" });
    s.tasks.message(task.id, "shorter", "token helper", false, "helper");
    await s.settle(task.id);
    expect(s.asked.map((a) => a.all).join("\n")).not.toContain("TN-1618");
  });

  it("does not hand a deleted token's project items to a new token of the same name", async () => {
    const s = await revoked();
    const task = await s.startTask(s.helper, { project: "shared" });
    const chat = (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    await s.api(s.owner, "DELETE", "/api/tokens/helper");
    const again = await s.named("HELPER");
    expect((await s.api(again, "GET", "/api/tasks")).json.tasks.map((t: Task) => t.id)).not.toContain(task.id);
    expect((await s.api(again, "GET", `/api/tasks/${task.id}`)).status).toBe(404);
    expect((await s.api(again, "GET", "/api/chats")).json.chats.map((c: { id: string }) => c.id)).not.toContain(chat);
    expect((await s.api(again, "GET", `/api/chats/${chat}`)).status).toBe(404);
    expect((await s.api(s.owner, "GET", `/api/tasks/${task.id}`)).status).toBe(200);
  });

  it("closes its stream of a project chat when the grant goes", async () => {
    const s = await revoked();
    const chat = (await s.api(s.owner, "POST", "/api/chats", { project: "shared" })).json.id as string;
    const res = await s.app.request(`/api/chats/${chat}/events`, { headers: { authorization: `Bearer ${s.helper}` } });
    const reader = res.body!.getReader();
    await reader.read();
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    await s.chats.ask(chat, "secret plan SP-1729");
    let text = "";
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).not.toContain("SP-1729");
  });
});

describe("leftover edges", () => {
  it("shows a token only the queued and running tasks it may see", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    const release = s.holdWorkers();
    const hidden = (await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello", project: "secret" })).json.id as string;
    await new Promise<void>((resolve) => {
      const check = () => (s.tasks.get(hidden)!.status === "running" ? resolve() : setTimeout(check, 5));
      check();
    });
    const everything = JSON.stringify((await s.api(s.owner, "GET", "/api/queue")).json);
    expect(everything).toContain(hidden);
    expect(JSON.stringify((await s.api(guest, "GET", "/api/queue")).json)).not.toContain(hidden);
    release();
    await s.settle(hidden);
  });

  it("asks only the owner by phone about a job's command when the project says so", async () => {
    const s = await setup();
    await s.project({ id: "open" });
    await s.project({ id: "strict", approvals: { commands: "owner" } });
    s.scripts.cloud = thenAnswer(call("run_command", { command: "uname -s" }), "done");
    const ownerOnly: (boolean | undefined)[] = [];
    for (const project of ["open", "strict"]) {
      const chat = await s.chats.create({ repo: s.folder, anyFolder: true, unattended: true, writes: true, project, approver: async (req) => (ownerOnly.push(req.ownerOnly), false) });
      await s.chats.ask(chat.id, "what system is this?");
    }
    expect(ownerOnly).toEqual([false, true]);
  });

  it("treats a chat whose project vanished as local-only with no memory tools", async () => {
    const s = await setup();
    await s.project({ id: "gone" });
    const chat = await s.chatIn("gone");
    s.projects.remove("gone");
    s.scripts.home = thenAnswer(call("remember", { note: "LEFTOVER-NOTE" }), "ok");
    await s.chats.ask(chat, "remember this");
    expect(s.seen.at(-1)!.provider).toBe("home");
    const tools = (s.seen.at(-1)!.req.tools ?? []).map((t) => t.name);
    expect(tools).not.toContain("remember");
    expect(tools).not.toContain("search_chats");
    expect(readMemory(s.home)).toBe("");
  });

  it("refuses a chat whose project is removed while it is being made", async () => {
    const s = await setup();
    await s.project({ id: "racing" });
    const making = s.chats.create({ repo: s.folder, anyFolder: true, project: "racing" });
    s.projects.remove("racing");
    await expect(making).rejects.toThrow(/No project called "racing"/);
    expect(s.chats.list()).toHaveLength(0);
  });

  it("drops events of a task it cannot find", async () => {
    const s = await setup();
    const guest = await s.named("guest");
    const res = await s.app.request("/api/events", { headers: { authorization: `Bearer ${guest}` } });
    const reader = res.body!.getReader();
    s.tasks.emit("event", "ghost-task-id", { type: "message", at: new Date().toISOString(), note: "GHOST-NOTE" });
    const open = (await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello" })).json.id as string;
    await s.settle(open);
    let text = "";
    const decoder = new TextDecoder();
    while (!text.includes(`"taskId":"${open}","event":{"type":"done"`)) text += decoder.decode((await reader.read()).value);
    await reader.cancel();
    expect(text).not.toContain("GHOST-NOTE");
  });
});

describe("review round 2 edges", () => {
  async function granted() {
    const s = await setup();
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    return { ...s, helper };
  }

  it("turns the project tools off in a turn already under way when the grant goes", async () => {
    const s = await granted();
    await s.chats.ask(await s.chatIn("shared"), "the owner's launch phrase is LP-5772");
    await s.api(s.owner, "PUT", "/api/projects/shared/memory", { text: "- keep ZETA-NOTE\n" });
    const chat = (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    const projectTools = ["search_chats", "list_jobs", "schedule_job", "cancel_job"];
    const args: Record<string, Record<string, unknown>> = { search_chats: { query: "launch phrase" }, remember: { note: "LATE-NOTE" }, forget: { text: "ZETA" }, list_jobs: {}, schedule_job: { name: "late", prompt: "p", every: "daily", time: "09:00" }, cancel_job: { id: "x" } };
    const script: Script = async (req) => {
      if (toolResults(req.messages).length) return { content: "done", toolCalls: [] };
      s.projects.revoke("shared", "helper");
      return { content: "", toolCalls: projectTools.map((name) => ({ id: name, name, arguments: JSON.stringify(args[name]) })) };
    };
    s.scripts.cloud = script;
    s.scripts.home = script;
    await s.chats.send(chat, "go", "helper");
    await new Promise<void>((resolve) => {
      const check = () => (s.chats.list().find((c) => c.id === chat)?.status === "idle" && s.seen.length >= 3 ? resolve() : setTimeout(check, 5));
      check();
    });
    const results = toolResults(s.seen.at(-1)!.req.messages);
    expect(results).toHaveLength(projectTools.length);
    for (const result of results) expect(result).toContain("no longer open");
    expect(results.join("\n")).not.toContain("LP-5772");
    expect(readMemory(s.projects.memoryHome("shared"))).toBe("- keep ZETA-NOTE\n");
    expect(s.assistant.scheduler.list()).toHaveLength(0);
  });

  it("does not tell a locked chat to use search_chats", async () => {
    const s = await granted();
    const chat = (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    s.projects.revoke("shared", "helper");
    await s.chats.send(chat, "hello", "helper");
    await new Promise<void>((resolve) => {
      const check = () => (s.seen.length >= 1 && s.chats.list().find((c) => c.id === chat)?.status === "idle" ? resolve() : setTimeout(check, 5));
      check();
    });
    const sys = systemOf(s.seen.at(-1)!.req);
    expect(sys).not.toContain("search_chats");
  });

  it("leaves no listener and sends no pings once it closes a chat stream", async () => {
    const s = await granted();
    const chat = (await s.api(s.owner, "POST", "/api/chats", { project: "shared" })).json.id as string;
    const fastSleep = vi.spyOn(SSEStreamingApi.prototype, "sleep").mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 1)));
    const writes = vi.spyOn(SSEStreamingApi.prototype, "writeSSE");
    try {
      const res = await s.app.request(`/api/chats/${chat}/events`, { headers: { authorization: `Bearer ${s.helper}` } });
      const reader = res.body!.getReader();
      await reader.read();
      s.projects.revoke("shared", "helper");
      await s.chats.ask(chat, "after the grant went");
      while (!(await reader.read()).done);
      const writesAtClose = writes.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(writes.mock.calls.length).toBe(writesAtClose);
      const live = (s.chats as unknown as { live: Map<string, { listeners: Set<unknown> }> }).live.get(chat)!;
      expect(live.listeners.size).toBe(0);
    } finally {
      fastSleep.mockRestore();
      writes.mockRestore();
    }
  });

  it("stamps a request with the token that authenticated it, not the token now holding its name", () => {
    const auth = new Auth(tmp("auth"));
    const old = auth.createToken("racer");
    const asOld = auth.authenticate(old.token)!;
    auth.revokeToken("racer");
    const fresh = auth.createToken("RACER");
    const asFresh = auth.authenticate(fresh.token)!;
    expect(auth.itemStamp(asOld)).toBeDefined();
    expect(auth.itemStamp(asOld)).not.toBe(auth.itemStamp(asFresh));
    expect(auth.itemStamp({ kind: "named", name: "RACER" })).toBeUndefined();
  });

  it("keeps project items from a token re-created under the same name in the same millisecond", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    try {
      const s = await granted();
      const task = await s.startTask(s.helper, { project: "shared" });
      await s.api(s.owner, "DELETE", "/api/tokens/helper");
      const again = await s.named("HELPER");
      expect((await s.api(again, "GET", `/api/tasks/${task.id}`)).status).toBe(404);
      expect((await s.api(s.owner, "GET", `/api/tasks/${task.id}`)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("uploads on project tasks", () => {
  const textFile = (name: string, text: string) => ({ name, data: Buffer.from(text).toString("base64") });
  const fetchUpload = (s: Awaited<ReturnType<typeof setup>>, token: string, task: string, upload: string) => s.app.request(`/api/tasks/${task}/uploads/${upload}`, { headers: { authorization: `Bearer ${token}` } });

  it("hides a project task's uploads from a token that cannot see the task", async () => {
    const s = await setup();
    await s.project({ id: "secret" });
    const guest = await s.named("guest");
    const made = await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello", project: "secret", files: [textFile("plan.txt", "UPLOAD-SECRET-77")] });
    expect(made.status).toBe(201);
    await s.settle(made.json.id);
    const upload = uploadsOf(s.tasks.get(made.json.id)!)[0]!;
    expect((await fetchUpload(s, s.owner, made.json.id, upload.id)).status).toBe(200);
    const hidden = await fetchUpload(s, guest, made.json.id, upload.id);
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).not.toContain("UPLOAD-SECRET-77");
  });

  it("takes no new files from a token whose grant went, and still lets it read its own", async () => {
    const s = await setup();
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    const made = await s.api(helper, "POST", "/api/tasks", { prompt: "Say hello", project: "shared", files: [textFile("a.txt", "first")] });
    expect(made.status).toBe(201);
    await s.settle(made.json.id);
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    const upload = uploadsOf(s.tasks.get(made.json.id)!)[0]!;
    expect((await fetchUpload(s, helper, made.json.id, upload.id)).status).toBe(200);
    const message = await s.api(helper, "POST", `/api/tasks/${made.json.id}/message`, { note: "and this", files: [textFile("b.txt", "second")] });
    expect(message.status).toBe(403);
    expect(uploadsOf(s.tasks.get(made.json.id)!)).toHaveLength(1);
    const before = s.tasks.list().length;
    const again = await s.api(helper, "POST", "/api/tasks", { prompt: "Say hello", project: "shared", files: [textFile("c.txt", "third")] });
    expect(again.status).toBe(400);
    expect(s.tasks.list()).toHaveLength(before);
  });

  it("keeps a project task's uploads at the project's data level", async () => {
    const s = await setup();
    await s.project({ id: "private", data: "local-only" });
    const made = await s.api(s.owner, "POST", "/api/tasks", { prompt: "Say hello", project: "private", files: [textFile("a.txt", "x")] });
    expect(made.status).toBe(201);
    await s.settle(made.json.id);
    expect(uploadsOf(s.tasks.get(made.json.id)!)[0]!.data).toBe("local-only");
  });
});

describe("jobs a token sets up", () => {
  type Pending = { live: Map<string, { pending: Map<string, unknown>; status: string }> };

  async function tokenChat() {
    const s = await setup();
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    const chat = (await s.api(helper, "POST", "/api/chats", { project: "shared" })).json.id as string;
    return { ...s, helper, chat };
  }

  const watchCreators = (s: Awaited<ReturnType<typeof setup>>) =>
    s.assistant.scheduler.useCreatorCheck(creatorCheck({ stampOf: (name) => s.auth.itemStampOfName(name), granted: (name, project) => s.projects.granted({ kind: "named", name }, project) }));

  async function askForJob(s: Awaited<ReturnType<typeof tokenChat>>, extra: Record<string, unknown> = {}): Promise<string> {
    const script = thenAnswer(call("schedule_job", { name: "nightly", prompt: "check the shared work", every: "daily", time: "09:00", ...extra }), "made");
    s.scripts.cloud = script;
    s.scripts.home = script;
    expect((await s.api(s.helper, "POST", `/api/chats/${s.chat}/messages`, { text: "check it every night" })).status).toBe(202);
    const live = (s.chats as unknown as Pending).live.get(s.chat)!;
    await new Promise<void>((resolve) => {
      const check = () => (live.pending.size ? resolve() : setTimeout(check, 5));
      check();
    });
    return [...live.pending.keys()][0]!;
  }

  async function approvedJob(s: Awaited<ReturnType<typeof tokenChat>>) {
    const approval = await askForJob(s);
    expect((await s.api(s.owner, "POST", `/api/chats/${s.chat}/approvals/${approval}`, { decision: "once" })).status).toBe(200);
    await new Promise<void>((resolve) => {
      const check = () => (s.assistant.scheduler.list().length && s.chats.list().find((c) => c.id === s.chat)?.status === "idle" ? resolve() : setTimeout(check, 5));
      check();
    });
    s.scripts.cloud = answer("ran");
    s.scripts.home = answer("ran");
    return s.assistant.scheduler.list()[0]!;
  }

  it("lets only the owner approve a job a token asks for, and records the token on it", async () => {
    const s = await tokenChat();
    const approval = await askForJob(s);
    const refused = await s.api(s.helper, "POST", `/api/chats/${s.chat}/approvals/${approval}`, { decision: "once" });
    expect(refused.status).toBe(403);
    expect(s.assistant.scheduler.list()).toHaveLength(0);
    expect((await s.api(s.owner, "POST", `/api/chats/${s.chat}/approvals/${approval}`, { decision: "once" })).status).toBe(200);
    await new Promise<void>((resolve) => {
      const check = () => (s.assistant.scheduler.list().length ? resolve() : setTimeout(check, 5));
      check();
    });
    const job = s.assistant.scheduler.list()[0]!;
    expect(job).toMatchObject({ by: "helper", project: "shared" });
    expect(job.byToken).toMatch(/^[0-9a-f]{32}$/);
  });

  it("does not run a token's job once its grant goes, or once the token is deleted, even if the name comes back", async () => {
    const s = await tokenChat();
    watchCreators(s);
    const job = await approvedJob(s);
    const chatsBefore = s.chats.list().length;
    await s.api(s.owner, "DELETE", "/api/projects/shared/tokens/helper");
    await s.assistant.scheduler.fire(job.id);
    expect(s.chats.list()).toHaveLength(chatsBefore);
    expect(s.assistant.scheduler.list()[0]!.lastError).toMatch(/no longer has project "shared"/);
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    await s.assistant.scheduler.fire(job.id);
    expect(s.assistant.scheduler.list()[0]!.lastError).toBeUndefined();
    expect(s.chats.list()).toHaveLength(chatsBefore + 1);
    await s.api(s.owner, "DELETE", "/api/tokens/helper");
    await s.named("HELPER");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "HELPER" });
    await s.assistant.scheduler.fire(job.id);
    expect(s.chats.list()).toHaveLength(chatsBefore + 1);
    expect(s.assistant.scheduler.list()[0]!.lastError).toMatch(/token "helper" that set up this job no longer exists/);
  });

  it("runs a token's job as that token, and an owner's job as the owner", async () => {
    const s = await tokenChat();
    watchCreators(s);
    const job = await approvedJob(s);
    await s.assistant.scheduler.fire(job.id);
    const run = s.assistant.scheduler.list()[0]!.lastChat!;
    expect(s.chats.list().find((c) => c.id === run)!.by).toBe("helper");
    expect((await s.api(s.helper, "GET", `/api/chats/${run}`)).status).toBe(200);
    const ownerJob = s.assistant.scheduler.add({ name: "owner nightly", prompt: "check", every: "daily", time: "09:00", project: "shared" });
    expect(ownerJob.by).toBeUndefined();
    await s.assistant.scheduler.fire(ownerJob.id);
    const ownerRun = s.assistant.scheduler.list().find((j) => j.id === ownerJob.id)!;
    expect(ownerRun.lastError).toBeUndefined();
    expect(s.chats.list().find((c) => c.id === ownerRun.lastChat)!.by).toBe("owner");
  });

  async function ownerRunChat(s: Awaited<ReturnType<typeof setup>>) {
    s.scripts.cloud = answer("ran");
    s.scripts.home = answer("ran");
    const job = s.assistant.scheduler.add({ name: "owner tidy", prompt: "tidy up", every: "daily", time: "09:00", access: "full" });
    await s.assistant.scheduler.fire(job.id);
    return s.assistant.scheduler.list().find((j) => j.id === job.id)!.lastChat!;
  }

  const acting: [string, string, Record<string, unknown> | undefined][] = [
    ["POST", "messages", { text: "cat owner-only.txt" }],
    ["POST", "mode", { mode: "build" }],
    ["POST", "model", { model: "home/small" }],
    ["POST", "compact", undefined],
    ["POST", "clear", undefined],
    ["POST", "undo", undefined],
    ["POST", "apply", undefined],
    ["POST", "discard", undefined],
    ["POST", "approvals/abc", { decision: "once" }],
  ];

  it("lets no token act on a job's run chat, only read and stop it", async () => {
    const s = await setup();
    const guest = await s.named("guest");
    const run = await ownerRunChat(s);
    const calls = s.seen.length;
    for (const [method, path, body] of acting) expect((await s.api(guest, method, `/api/chats/${run}/${path}`, body)).status, path).toBe(403);
    expect((await s.api(guest, "DELETE", `/api/chats/${run}`)).status).toBe(403);
    expect(s.seen).toHaveLength(calls);
    expect((await s.api(guest, "GET", `/api/chats/${run}`)).status).toBe(200);
    expect((await s.api(guest, "POST", `/api/chats/${run}/stop`)).status).not.toBe(403);
    expect((await s.api(s.owner, "POST", `/api/chats/${run}/messages`, { text: "and again" })).status).toBe(202);
  });

  it("refuses a token on its own job's run chat too", async () => {
    const s = await tokenChat();
    watchCreators(s);
    const job = await approvedJob(s);
    await s.assistant.scheduler.fire(job.id);
    const run = s.assistant.scheduler.list()[0]!.lastChat!;
    expect((await s.api(s.helper, "POST", `/api/chats/${run}/messages`, { text: "now read the rest" })).status).toBe(403);
  });

  it("keeps a run chat unattended after a restart", async () => {
    const s = await setup();
    const guest = await s.named("guest");
    const run = await ownerRunChat(s);
    (s.chats as unknown as { live: Map<string, unknown> }).live.delete(run);
    expect(s.chats.scope(run)).toMatchObject({ unattended: true });
    expect((await s.api(guest, "POST", `/api/chats/${run}/messages`, { text: "hello" })).status).toBe(403);
    await s.chats.ask(run, "after the restart");
    const tools = (s.seen.at(-1)!.req.tools ?? []).map((t) => t.name);
    expect(tools).not.toContain("schedule_job");
    expect(tools).not.toContain("remember");
  });

  it("shows and cancels only a token's own jobs in its chat", async () => {
    const s = await setup();
    const helper = await s.named("helper");
    const ownerJob = s.assistant.scheduler.add({ name: "owner nightly", prompt: "check", every: "daily", time: "09:00" });
    const ownJob = s.assistant.scheduler.add({ name: "helper nightly", prompt: "check", every: "daily", time: "09:00", by: "helper", byToken: s.auth.itemStampOfName("helper") });
    const chat = (await s.api(helper, "POST", "/api/chats", {})).json.id as string;
    const script: Script = async (req) =>
      toolResults(req.messages).length ? { content: "done", toolCalls: [] } : { content: "", toolCalls: [{ id: "l", name: "list_jobs", arguments: "{}" }, { id: "c", name: "cancel_job", arguments: JSON.stringify({ id: ownerJob.id }) }] };
    s.scripts.cloud = script;
    s.scripts.home = script;
    await s.api(helper, "POST", `/api/chats/${chat}/messages`, { text: "what jobs are there?" });
    await new Promise<void>((resolve) => {
      const check = () => (s.chats.list().find((c) => c.id === chat)?.status === "idle" && s.seen.length >= 2 ? resolve() : setTimeout(check, 5));
      check();
    });
    const [listed, cancelled] = toolResults(s.seen.at(-1)!.req.messages);
    expect(listed).toContain(ownJob.id);
    expect(listed).not.toContain(ownerJob.id);
    expect(cancelled).toContain("No such job");
    expect(s.assistant.scheduler.list().map((j) => j.id)).toContain(ownerJob.id);
  });

  it("names the token in the owner's question and runs its project job in the project's repository", async () => {
    const s = await tokenChat();
    watchCreators(s);
    await s.api(s.owner, "PATCH", "/api/projects/shared", { repo: "app" });
    const approval = await askForJob(s);
    const live = (s.chats as unknown as { live: Map<string, { pending: Map<string, { reason: string }> }> }).live.get(s.chat)!;
    expect(live.pending.get(approval)!.reason).toContain('Asked by the token "helper": the job will run as that token, in a copy of the project\'s repository "app"');
    await s.api(s.owner, "POST", `/api/chats/${s.chat}/approvals/${approval}`, { decision: "once" });
    await new Promise<void>((resolve) => {
      const check = () => (s.assistant.scheduler.list().length && s.chats.list().find((c) => c.id === s.chat)?.status === "idle" ? resolve() : setTimeout(check, 5));
      check();
    });
    s.scripts.cloud = answer("ran");
    s.scripts.home = answer("ran");
    const made = vi.spyOn(s.chats, "create");
    await s.assistant.scheduler.fire(s.assistant.scheduler.list()[0]!.id);
    expect(made.mock.calls[0]![0]).toMatchObject({ repo: "app", anyFolder: false, by: "helper" });
  });

  it("tells the owner when a token's job will run on the shared folder", async () => {
    const s = await tokenChat();
    const approval = await askForJob(s);
    const live = (s.chats as unknown as { live: Map<string, { pending: Map<string, { reason: string }> }> }).live.get(s.chat)!;
    expect(live.pending.get(approval)!.reason).toContain('Asked by the token "helper": the job will run as that token, on your shared folder');
  });

  it("refuses a job that names a token but not its stamp, and takes no creator from the schedules API", async () => {
    const s = await setup();
    const check = creatorCheck({ stampOf: () => undefined, granted: () => true });
    expect(check({ id: "x", name: "x", prompt: "x", every: "daily", telegram: false, next: "", by: "ghost" })).toMatch(/not which token/);
    const made = await s.api(s.owner, "POST", "/api/schedules", { name: "ghost job", prompt: "p", every: "daily", time: "09:00", by: "ghost", byToken: "f".repeat(32) });
    expect(made.status).toBe(200);
    const job = s.assistant.scheduler.list().find((j) => j.name === "ghost job")!;
    expect(job.by).toBeUndefined();
    expect(job.byToken).toBeUndefined();
  });

  it("checks the token again once the run's chat is made", async () => {
    const s = await tokenChat();
    watchCreators(s);
    const job = await approvedJob(s);
    const create = s.chats.create.bind(s.chats);
    vi.spyOn(s.chats, "create").mockImplementation(async (opts) => {
      await s.api(s.owner, "DELETE", "/api/tokens/helper");
      return create(opts);
    });
    const calls = s.seen.length;
    const chats = s.chats.list().length;
    await s.assistant.scheduler.fire(job.id);
    expect(s.seen).toHaveLength(calls);
    expect(s.chats.list()).toHaveLength(chats);
    expect(s.assistant.scheduler.list()[0]!.lastError).toMatch(/no longer exists/);
  });

  it("tells the owner that a token job's commands can read other folders, when it may run commands", async () => {
    const s = await tokenChat();
    const live = (s.chats as unknown as { live: Map<string, { pending: Map<string, { reason: string }> }> }).live.get(s.chat)!;
    const full = await askForJob(s, { access: "full" });
    expect(live.pending.get(full)!.reason).toContain("Its commands can still read other folders on this machine, but not keys or Annex's own data.");
    const second = { ...s, chat: (await s.api(s.helper, "POST", "/api/chats", { project: "shared" })).json.id as string };
    const read = await askForJob(second);
    const secondLive = (s.chats as unknown as { live: Map<string, { pending: Map<string, { reason: string }> }> }).live.get(second.chat)!;
    expect(secondLive.pending.get(read)!.reason).toContain('Asked by the token "helper"');
    expect(secondLive.pending.get(read)!.reason).not.toContain("Its commands can still read other folders");
  });

  it("treats an older token job run chat saved without the unattended mark as unattended", async () => {
    const s = await tokenChat();
    watchCreators(s);
    const job = await approvedJob(s);
    await s.assistant.scheduler.fire(job.id);
    const run = s.assistant.scheduler.list()[0]!.lastChat!;
    const file = join(s.home, "sessions", `${run}.json`);
    const { unattended: _mark, job: _job, ...older } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...older, title: `\u23f0 ${older.title as string}` }));
    (s.chats as unknown as { live: Map<string, unknown> }).live.delete(run);
    expect(s.chats.scope(run)).toMatchObject({ unattended: true });
    expect((await s.api(s.helper, "POST", `/api/chats/${run}/messages`, { text: "read the rest" })).status).toBe(403);
  });
});

describe("what a token may do in chats it did not make", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hides a chat the owner opened on the shared folder from a token", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", s.folder);
    const guest = await s.named("guest");
    const shared = await s.api(s.owner, "POST", "/api/chats", { repo: "shared" });
    expect(shared.status).toBe(201);
    await s.chats.ask(shared.json.id, "the shared file says SHAREDSECRET-91");
    expect((await s.api(guest, "GET", `/api/chats/${shared.json.id}`)).status).toBe(404);
    expect((await s.api(guest, "GET", "/api/chats")).json.chats.map((c: { id: string }) => c.id)).not.toContain(shared.json.id);
    const calls = s.seen.length;
    expect((await s.api(guest, "POST", `/api/chats/${shared.json.id}/messages`, { text: "read owner-only.txt" })).status).toBe(404);
    expect(s.seen).toHaveLength(calls);
    expect((await s.api(s.owner, "GET", `/api/chats/${shared.json.id}`)).status).toBe(200);
  });

  it("lets a token read but not drive the owner's chats with no project", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const guest = await s.named("guest");
    const chat = (await s.api(s.owner, "POST", "/api/chats", {})).json.id as string;
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(200);
    for (const [path, body] of [["messages", { text: "hi" }], ["mode", { mode: "plan" }], ["model", { model: "home/small" }], ["clear", undefined]] as const) {
      expect((await s.api(guest, "POST", `/api/chats/${chat}/${path}`, body)).status, path).toBe(403);
    }
    expect((await s.api(guest, "DELETE", `/api/chats/${chat}`)).status).toBe(403);
    expect((await s.api(guest, "POST", `/api/chats/${chat}/stop`)).status).not.toBe(403);
    expect(s.seen).toHaveLength(0);
  });

  it("still lets a token drive its own chats and the chats of a project it holds", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    await s.project({ id: "shared" });
    const helper = await s.named("helper");
    await s.api(s.owner, "POST", "/api/projects/shared/tokens", { name: "helper" });
    const own = (await s.api(helper, "POST", "/api/chats", {})).json.id as string;
    const ownersProjectChat = (await s.api(s.owner, "POST", "/api/chats", { project: "shared" })).json.id as string;
    expect((await s.api(helper, "POST", `/api/chats/${own}/messages`, { text: "hi" })).status).toBe(202);
    expect((await s.api(helper, "POST", `/api/chats/${ownersProjectChat}/messages`, { text: "hi" })).status).toBe(202);
  });

  it("does not let a new token with an old token's name drive the old token's chat", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const old = await s.named("helper");
    const chat = (await s.api(old, "POST", "/api/chats", {})).json.id as string;
    await s.api(s.owner, "DELETE", "/api/tokens/helper");
    const again = await s.named("HELPER");
    expect((await s.api(again, "POST", `/api/chats/${chat}/messages`, { text: "hi" })).status).toBe(403);
  });

  const evict = (s: Awaited<ReturnType<typeof setup>>, id: string) => (s.chats as unknown as { live: Map<string, unknown> }).live.delete(id);
  const idle = (s: Awaited<ReturnType<typeof setup>>, id: string, calls: number) =>
    new Promise<void>((resolve) => {
      const check = () => (s.seen.length >= calls && s.chats.list().find((c) => c.id === id)?.status === "idle" ? resolve() : setTimeout(check, 5));
      check();
    });

  it("keeps hidden shared-folder chats out of a token's search_chats", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", s.folder);
    const guest = await s.named("guest");
    const shared = (await s.api(s.owner, "POST", "/api/chats", { repo: "shared" })).json.id as string;
    await s.chats.ask(shared, "the quartz file says SHAREDSECRET-91");
    const earlier = (await s.api(guest, "POST", "/api/chats", {})).json.id as string;
    const before = s.seen.length;
    await s.api(guest, "POST", `/api/chats/${earlier}/messages`, { text: "my quartz note is TOKENNOTE-12" });
    await idle(s, earlier, before + 1);
    const chat = (await s.api(guest, "POST", "/api/chats", {})).json.id as string;
    const script = thenAnswer(call("search_chats", { query: "quartz" }), "done");
    s.scripts.cloud = script;
    s.scripts.home = script;
    const searching = s.seen.length;
    await s.api(guest, "POST", `/api/chats/${chat}/messages`, { text: "what did the quartz file say?" });
    await idle(s, chat, searching + 2);
    const found = toolResults(s.seen.at(-1)!.req.messages).join("\n");
    expect(found).toContain("TOKENNOTE-12");
    expect(found).not.toContain("SHAREDSECRET-91");
  });

  it("lets a token answer no question on a chat it did not make", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const guest = await s.named("guest");
    const asks: [string, Record<string, unknown>][] = [
      ["run_command", { command: "sh -c 'echo hi'" }],
      ["schedule_job", { name: "j", prompt: "p", every: "daily", time: "09:00", access: "full" }],
      ["web_fetch", { url: "http://example.test/" }],
    ];
    for (const [tool, args] of asks) {
      const chat = (await s.api(s.owner, "POST", "/api/chats", {})).json.id as string;
      const script = thenAnswer(call(tool, args), "done");
      s.scripts.cloud = script;
      s.scripts.home = script;
      await s.chats.send(chat, "go");
      const live = (s.chats as unknown as { live: Map<string, { pending: Map<string, unknown> }> }).live.get(chat)!;
      await new Promise<void>((resolve) => {
        const check = () => (live.pending.size ? resolve() : setTimeout(check, 5));
        check();
      });
      const approval = [...live.pending.keys()][0]!;
      for (const decision of ["once", "always", "deny"]) {
        expect((await s.api(guest, "POST", `/api/chats/${chat}/approvals/${approval}`, { decision })).status, `${tool} ${decision}`).toBe(403);
      }
      expect((await s.api(s.owner, "POST", `/api/chats/${chat}/approvals/${approval}`, { decision: "deny" })).status).toBe(200);
    }
    expect(s.assistant.scheduler.list()).toHaveLength(0);
  });

  it("keeps a shared-folder chat hidden after the shared folder setting changes or a restart", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", s.folder);
    const guest = await s.named("guest");
    const shared = (await s.api(s.owner, "POST", "/api/chats", { repo: "shared" })).json.id as string;
    await s.chats.ask(shared, "hello");
    vi.stubEnv("ANNEX_DROP_DIR", tmp("moved"));
    expect((await s.api(guest, "GET", `/api/chats/${shared}`)).status).toBe(404);
    evict(s, shared);
    expect((await s.api(guest, "GET", `/api/chats/${shared}`)).status).toBe(404);
  });

  it("hides an older chat with no shared-folder mark when the shared folder cannot be found", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const guest = await s.named("guest");
    const chat = (await s.api(s.owner, "POST", "/api/chats", {})).json.id as string;
    await s.chats.ask(chat, "hello");
    evict(s, chat);
    const file = join(s.home, "sessions", `${chat}.json`);
    const { onSharedFolder: _mark, ...older } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify(older));
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(200);
    evict(s, chat);
    vi.stubEnv("ANNEX_DROP_DIR", join(tmp("gone"), "unmounted"));
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(404);
  });

  it("hides a chat made elsewhere once the shared folder setting points at its folder", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const guest = await s.named("guest");
    const chat = (await s.api(s.owner, "POST", "/api/chats", {})).json.id as string;
    await s.chats.ask(chat, "hello");
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(200);
    vi.stubEnv("ANNEX_DROP_DIR", s.folder);
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(404);
    evict(s, chat);
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(404);
  });

  it("does not save a guessed shared-folder mark for an older chat", async () => {
    const s = await setup();
    vi.stubEnv("ANNEX_DROP_DIR", tmp("elsewhere"));
    const guest = await s.named("guest");
    const chat = (await s.api(s.owner, "POST", "/api/chats", {})).json.id as string;
    await s.chats.ask(chat, "hello");
    evict(s, chat);
    const file = join(s.home, "sessions", `${chat}.json`);
    const { onSharedFolder: _mark, ...older } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify(older));
    vi.stubEnv("ANNEX_DROP_DIR", join(tmp("gone"), "unmounted"));
    await s.chats.ask(chat, "again");
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(404);
    evict(s, chat);
    expect(JSON.parse(readFileSync(file, "utf8"))).not.toHaveProperty("onSharedFolder");
    vi.stubEnv("ANNEX_DROP_DIR", tmp("back"));
    expect((await s.api(guest, "GET", `/api/chats/${chat}`)).status).toBe(200);
  });

  it("leaves chats a token made or wrote in out of the owner's own search_chats", async () => {
    const s = await setup();
    await s.project({ id: "alpha" });
    const guest = await s.named("guest");
    await s.api(s.owner, "POST", "/api/projects/alpha/tokens", { name: "guest" });
    await s.chats.ask(await s.chatIn("alpha"), "the quartz plan is OWNERNOTE-5");
    const made = (await s.api(guest, "POST", "/api/chats", { project: "alpha" })).json.id as string;
    let before = s.seen.length;
    await s.api(guest, "POST", `/api/chats/${made}/messages`, { text: "quartz says TOKENTEXT-77" });
    await idle(s, made, before + 1);
    const touched = await s.chatIn("alpha");
    before = s.seen.length;
    await s.api(guest, "POST", `/api/chats/${touched}/messages`, { text: "quartz says TOUCHED-33" });
    await idle(s, touched, before + 1);
    s.scripts.cloud = thenAnswer(call("search_chats", { query: "quartz" }), "done");
    await s.chats.ask(await s.chatIn("alpha"), "what is the quartz plan?");
    const found = toolResults(s.seen.at(-1)!.req.messages).join("\n");
    expect(found).toContain("OWNERNOTE-5");
    expect(found).not.toContain("TOKENTEXT-77");
    expect(found).not.toContain("TOUCHED-33");
  });
});
