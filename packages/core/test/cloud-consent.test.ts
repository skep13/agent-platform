import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { consentCovers, consentTo } from "../src/cloud-consent.js";
import { writeMemory } from "../src/knowledge.js";
import { writeYou } from "../src/you.js";
import type { ChatFn, ToolCall, TurnRequest } from "../src/llm.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskOptions } from "../src/tasks.js";
import { OTHER_WORK_LEFT_OUT } from "../src/outgoing.js";
import { checkUpload } from "../src/uploads.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "private", baseUrl: "http://private.test/v1", data: "no-training" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
];
const SERVED: Record<string, string[]> = { home: ["small"], private: ["mid"], cloud: ["big"] };
const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "private/mid": { roles: ["worker"], score: 0.5 },
  "cloud/big": { roles: ["worker", "overseer"], score: 0.9 },
};
const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
const PHONE = { kind: "named", name: "phone" } as const;

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-consent-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

async function until<T>(read: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const value = read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("nothing happened in time");
}

const levelOfPrivate = (data: string) => ({ providers: PROVIDERS.map((p) => (p.id === "private" ? { ...p, data } : p)) });

async function setup(offline: string[] = ["home"], extra: Record<string, unknown> = {}, kept: { dir: string; home: string } = { dir: tmp("data"), home: tmp("home") }) {
  const config = normalizeConfig({ providers: PROVIDERS, models: MODELS, ...extra });
  const registry = new Registry(config, async (p) => {
    if (offline.includes(p.id)) throw new Error("offline");
    return SERVED[p.id] ?? [];
  });
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const sent: { model: string; text: string }[] = [];
  const chat: ChatFn = async (req) => {
    sent.push({ model: `${req.provider.id}/${req.model}`, text: JSON.stringify(req.messages) });
    return "answer";
  };
  const { dir, home } = kept;
  const projects = new ProjectStore(dir, home);
  const open = () => {
    const store = new TaskStore(registry, chat, dir, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, undefined, guard, "files");
    store.useProjects(projects);
    return store;
  };
  const tasks = open();
  const question = (id: string, store = tasks) => until(() => {
    const events = store.get(id)!.events;
    const answered = events.flatMap((e) => (e.type === "approval_answer" ? [e.id] : []));
    const found = events.findLast((e) => e.type === "approval" && !answered.includes(e.id));
    return found?.type === "approval" ? found : undefined;
  });
  const settled = (id: string) => until(() => {
    const task = tasks.get(id)!;
    return task.status !== "queued" && task.status !== "running" ? task : undefined;
  });
  const start = (options: TaskOptions = { data: "local-only" }, by?: Parameters<TaskStore["create"]>[2], files?: Parameters<TaskStore["create"]>[3]) => tasks.create("Say hello", options, by, files).id;
  return { config, registry, guard, tasks, open, projects, home, dir, sent, question, settled, start };
}

const failure = (task: Task) => (task.events.at(-1) as { error?: string }).error;

describe("a local-only task with no local model", () => {
  it("asks the owner about one named cloud model before anything is sent, and goes there after a yes", async () => {
    const s = await setup();
    const id = s.start();
    const asked = await s.question(id);
    expect(asked).toMatchObject({ tier: "publish", command: "send this task to private/mid", reason: expect.stringContaining("local-only") });
    expect(s.tasks.get(id)!.status).toBe("running");
    expect(s.sent).toEqual([]);
    s.tasks.answerApproval(id, asked.id, "always");
    const task = await s.settled(id);
    expect(task.status).toBe("awaiting_approval");
    expect(s.sent.map((x) => x.model)).toEqual(["private/mid"]);
    expect(task.events).toContainEqual(expect.objectContaining({ type: "approval_answer", decision: "once", by: "owner" }));
    s.tasks.message(id, "Shorter");
    await s.settled(id);
    expect(new Set(s.sent.map((x) => x.model))).toEqual(new Set(["private/mid"]));
  });

  it("sends nothing after a no, and says what was asked", async () => {
    const s = await setup();
    const id = s.start();
    s.tasks.answerApproval(id, (await s.question(id)).id, "deny");
    const task = await s.settled(id);
    expect(task.status).toBe("failed");
    expect(failure(task)).toMatch(/No worker model may take this job: .*private\/mid was not allowed for it/);
    expect(s.sent).toEqual([]);
  });

  it("does not ask while a local model can do it, nor for a no-training task or a removed project", async () => {
    const s = await setup([]);
    const local = await s.settled(s.start());
    expect(local.events.some((e) => e.type === "approval")).toBe(false);
    const strict = await setup(["home", "private"]);
    expect((await strict.settled(strict.start({ data: "no-training" }))).status).toBe("failed");
    strict.projects.create({ id: "gone", data: "local-only" }, "owner");
    strict.projects.remove("gone");
    expect((await strict.settled(strict.start({ project: "gone" }))).status).toBe("failed");
    expect(strict.sent).toEqual([]);
  });

  it("offers only what the budget, the provider rule and the files allow", async () => {
    const s = await setup();
    const ruled = s.start({ data: "local-only", providers: { forbid: ["private"] } });
    expect((await s.question(ruled)).command).toBe("send this task to cloud/big");
    const broke = await s.settled(s.start({ data: "local-only", budget: { spend: 0 } }));
    expect(broke.status).toBe("failed");
    const png = checkUpload({ name: "a.png", bytes: PNG_HEADER });
    expect((await s.settled(s.start({ data: "local-only" }, undefined, [png]))).status).toBe("failed");
    expect(s.sent).toEqual([]);
  });

  it("sends the task's files after a yes, but not what other work wrote down", async () => {
    const s = await setup();
    s.projects.create({ id: "home-work", data: "local-only" }, "owner");
    writeMemory(s.projects.memoryHome("home-work"), "- [local-only] the door code is 4711\n");
    const file = checkUpload({ name: "note.txt", bytes: new TextEncoder().encode("parsnip soup") });
    const id = s.start({ project: "home-work" }, undefined, [file]);
    const asked = await s.question(id);
    expect(asked.reason).toContain("its files");
    s.tasks.answerApproval(id, asked.id, "once");
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    expect(s.sent[0]!.text).toContain("parsnip soup");
    expect(s.sent[0]!.text).not.toContain("4711");
  });

  it("takes a task's yes back when its project is removed", async () => {
    const s = await setup();
    s.projects.create({ id: "quiet", data: "local-only" }, "owner");
    const id = s.start({ project: "quiet" });
    s.tasks.answerApproval(id, (await s.question(id)).id, "once");
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    const before = s.sent.length;
    s.projects.remove("quiet");
    expect(() => s.tasks.message(id, "Shorter")).toThrow(/data policy is local-only, and private\/mid is marked no-training/);
    expect(s.sent).toHaveLength(before);
  });

  it("gives the files to the approved model only, also when the project lets the task itself go further later", async () => {
    const s = await setup();
    s.projects.create({ id: "opening", data: "local-only" }, "owner");
    const file = checkUpload({ name: "note.txt", bytes: new TextEncoder().encode("parsnip soup") });
    const id = s.start({ project: "opening" }, undefined, [file]);
    s.tasks.answerApproval(id, (await s.question(id)).id, "once");
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    s.projects.update("opening", { data: "allow" });
    s.tasks.message(id, "Shorter");
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    expect(s.sent.length).toBeGreaterThan(1);
    expect(new Set(s.sent.map((x) => x.model))).toEqual(new Set(["private/mid"]));
    const inside = s.tasks as unknown as { barredForUploads(task: Task): string[]; attachmentsFor(task: Task, model: unknown): { text: string } };
    const barred = inside.barredForUploads(s.tasks.get(id)!);
    expect(barred).toContain("cloud/big");
    expect(barred).not.toContain("private/mid");
    const attach = (model: string) => inside.attachmentsFor(s.tasks.get(id)!, s.registry.list().find((m) => m.id === model));
    expect(attach("private/mid").text).toContain("parsnip soup");
    expect(() => attach("cloud/big")).toThrow("Not sent to cloud/big: the upload note.txt is local-only");
  });

  it("can be answered by the owner only, whoever made the task", async () => {
    const s = await setup();
    const auth = new Auth(s.dir);
    const token = auth.createToken("phone").token;
    const app = createApp(s.config, s.registry, s.tasks, auth);
    const id = s.start({ data: "local-only" }, PHONE);
    const asked = await s.question(id);
    const answer = (held: string) => app.request(`/api/tasks/${id}/approvals/${asked.id}`, { method: "POST", headers: { authorization: `Bearer ${held}`, "content-type": "application/json" }, body: '{"decision":"once"}' });
    expect((await answer(token)).status).toBe(403);
    expect(s.sent).toEqual([]);
    expect((await answer(readFileSync(auth.ownerTokenPath, "utf8").trim())).status).toBe(200);
    expect((await s.settled(id)).status).toBe("awaiting_approval");
  });

  describe("a stored yes read by a core that was started again", () => {
    const MID = { id: "private/mid", provider: "private", data: "no-training" } as const;
    const ANSWERED = consentTo(MID, "task");

    async function startedAgain(cloudModel: unknown, extra: Record<string, unknown> = {}) {
      const kept = { dir: tmp("data"), home: tmp("home") };
      const at = new Date().toISOString();
      const id = "aaaaaaaa-0000-0000-0000-000000000001";
      const events = [{ type: "created", at, prompt: "Say hello" }, { type: "routed", at, skill: "answer", reason: "test", by: null }];
      writeFileSync(join(kept.dir, "tasks.json"), JSON.stringify([{ id, prompt: "Say hello", status: "queued", skill: "answer", createdAt: at, updatedAt: at, result: null, events, options: { data: "local-only" }, createdBy: { kind: "owner" }, cloudModel }]));
      return { ...(await setup(["home"], extra, kept)), id };
    }

    it("goes to the model that was named while nothing about it changed", async () => {
      const s = await startedAgain(ANSWERED);
      expect((await s.settled(s.id)).events.some((e) => e.type === "approval")).toBe(false);
      expect(s.sent.map((x) => x.model)).toEqual(["private/mid"]);
    });

    it.each<[string, unknown, Record<string, unknown>]>([
      ["the provider may train on the text now", ANSWERED, levelOfPrivate("allow")],
      ["the yes is from before it said what it covers", "private/mid", {}],
      ["the yes was for another provider", { ...ANSWERED, provider: "cloud" }, {}],
      ["the yes was for other kinds of text", { ...ANSWERED, sends: ["the request and the answers to it"] }, {}],
      ["the yes cannot be read", { ...ANSWERED, data: "sometimes" }, {}],
    ])("asks again when %s", async (_why, stored, extra) => {
      const s = await startedAgain(stored, extra);
      await s.question(s.id);
      expect(s.sent).toEqual([]);
    });
  });

  it("goes back to the queue when the core restarts while it asks, and asks again", async () => {
    const s = await setup();
    s.projects.create({ id: "home-work", data: "local-only" }, "owner");
    const ids = [s.start(), s.start({ project: "home-work" })];
    const before = await Promise.all(ids.map((id) => s.question(id)));
    const again = await setup(["home"], {}, s);
    for (const [i, id] of ids.entries()) {
      const task = again.tasks.get(id)!;
      expect(task.events).toContainEqual(expect.objectContaining({ type: "approval_answer", id: before[i]!.id, decision: "deny", by: "nobody (the service restarted)" }));
      expect(task.events.map((e) => e.type)).toContain("requeued");
      const asked = await again.question(id);
      expect(asked.command).toBe("send this task to private/mid");
      expect(again.sent.filter((x) => x.text.includes(id))).toEqual([]);
      again.tasks.answerApproval(id, asked.id, "once");
      expect((await again.settled(id)).status).toBe("awaiting_approval");
    }
    ids.forEach((id) => s.tasks.stop(id));
  });

  it("does so for a text task that was already running, but not for a coding job with a worktree or a split task", async () => {
    const kept = { dir: tmp("data"), home: tmp("home") };
    const at = new Date().toISOString();
    const saved = (id: string, extra: object[]) => ({
      id, prompt: "Say hello", status: "running", skill: "answer", createdAt: at, updatedAt: at, result: null, options: { data: "local-only" }, createdBy: { kind: "owner" }, started: { at, model: "home/small" },
      events: [{ type: "created", at, prompt: "Say hello" }, { type: "routed", at, skill: "answer", reason: "test", by: null }, ...extra, { type: "approval", at, id: "q", command: "send this task to private/mid", reason: "", tier: "publish" }],
    });
    writeFileSync(join(kept.dir, "tasks.json"), JSON.stringify([saved("text", []), saved("code", [{ type: "sandbox", at, repo: "r", path: "p", branch: "b" }]), saved("split", [{ type: "plan", at, by: null, split: true, reason: "two parts", subtasks: [] }])]));
    const s = await setup(["home"], {}, kept);
    expect(s.tasks.get("text")!.started).toBeUndefined();
    expect((await s.question("text")).id).not.toBe("q");
    expect(s.tasks.get("code")).toMatchObject({ status: "failed" });
    expect(s.tasks.get("split")).toMatchObject({ status: "failed" });
    expect(s.sent).toEqual([]);
  });

  it("puts a question that is already open to the phone once that is connected", async () => {
    const s = await setup();
    const id = s.start();
    await s.question(id);
    const heard: string[] = [];
    s.tasks.setRemoteApprover({ reachable: () => true, channel: () => "phone", confirm: async (question) => (heard.push(question), { yes: true, who: "me" }) });
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    expect(heard).toEqual([expect.stringContaining("send this task to private/mid")]);
  });

  it("puts it to the phone when the connection comes up later, once", async () => {
    const s = await setup();
    const heard: string[] = [];
    let isConnected = false;
    s.tasks.setRemoteApprover({ reachable: () => isConnected, channel: () => "phone", confirm: (question) => (heard.push(question), new Promise(() => undefined)) });
    const [waiting, answered] = [s.start(), s.start()];
    s.tasks.answerApproval(answered, (await s.question(answered)).id, "deny");
    await s.question(waiting);
    await s.settled(answered);
    expect(heard).toEqual([]);
    isConnected = true;
    await until(() => heard.length > 0);
    await new Promise((r) => setTimeout(r, 1200));
    expect(heard).toEqual([expect.stringContaining("send this task to private/mid")]);
    s.tasks.stop(waiting);
  });

  it("takes the question back from the phone when another connection takes over or the owner answers at the desk", async () => {
    const s = await setup();
    const signals: AbortSignal[] = [];
    const connect = () => s.tasks.setRemoteApprover({ reachable: () => true, channel: () => "phone", confirm: (_question, settled) => (signals.push(settled), new Promise(() => undefined)) });
    connect();
    const id = s.start();
    const asked = await s.question(id);
    connect();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    s.tasks.answerApproval(id, asked.id, "deny");
    await s.settled(id);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it("goes to a local model after such a restart when there is one again", async () => {
    const s = await setup();
    const id = s.start();
    await s.question(id);
    const again = await setup([], {}, s);
    expect((await again.settled(id)).status).toBe("awaiting_approval");
    expect(again.sent.map((x) => x.model)).toEqual(["home/small"]);
    s.tasks.stop(id);
  });

  it("stays stopped after a restart when it was stopped while it asked", async () => {
    const s = await setup();
    const id = s.start();
    await s.question(id);
    s.tasks.stop(id);
    const again = await setup(["home"], {}, s);
    await new Promise((r) => setTimeout(r, 20));
    expect(again.tasks.get(id)!.status).toBe("stopped");
    expect(again.tasks.get(id)!.events.at(-1)!.type).toBe("stopped");
  });

  it("does not start a restored task that is cancelled right after the restart", async () => {
    const kept = { dir: tmp("data"), home: tmp("home") };
    const s = await setup(["home"], {}, kept);
    const id = s.start();
    await s.question(id);
    const again = await setup(["home"], {}, { dir: tmp("data"), home: tmp("home") });
    writeFileSync(join(again.dir, "tasks.json"), JSON.stringify([s.tasks.get(id)]));
    const restored = again.open();
    expect(restored.get(id)!.status).toBe("queued");
    restored.cancel(id);
    await new Promise((r) => setTimeout(r, 20));
    expect(restored.get(id)!.status).toBe("stopped");
    expect(restored.get(id)!.events.at(-1)!.type).toBe("stopped");
    s.tasks.stop(id);
  });

  it("covers the model that was named and no other of the same provider", () => {
    const MID = { id: "private/mid", provider: "private", data: "no-training" } as const;
    expect(consentCovers(consentTo(MID, "task"), MID)).toBe(true);
    expect(consentCovers(consentTo(MID, "task"), { ...MID, id: "private/other" })).toBe(false);
  });

  it("stops when the task is stopped while it asks", async () => {
    const s = await setup();
    const id = s.start();
    await s.question(id);
    s.tasks.stop(id);
    expect(s.tasks.get(id)!.status).toBe("stopped");
    await new Promise((r) => setTimeout(r, 20));
    expect(s.sent).toEqual([]);
    expect(s.tasks.get(id)!.events.at(-1)!.type).toBe("stopped");
  });
});

describe("a local-only chat with no local model", () => {
  async function chatSetup(offline?: string[], extra?: Record<string, unknown>, kept?: { dir: string; home: string }) {
    const s = await setup(offline, extra, kept);
    const folder = tmp("repo");
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(join(folder, "a.txt"), "a\n");
    git(folder, "add", "-A");
    git(folder, "commit", "-q", "-m", "start");
    writeMemory(s.home, "- [local-only] the door code is 4711\n");
    const turns: TurnRequest[] = [];
    const calls: ToolCall[] = [];
    const open = () => new ChatService({
      registry: s.registry,
      turn: async (req) => {
        turns.push({ ...req, messages: [...req.messages] });
        const call = calls.shift();
        return call ? { content: "", toolCalls: [call] } : { content: "hi", toolCalls: [] };
      },
      home: s.home,
      sandboxDir: join(s.home, "sbx"),
      repos: () => [],
      resolveRepo: () => folder,
      guard: s.guard,
      projects: s.projects,
    });
    const chats = open();
    const follow = async (id: string, service = chats) => {
      const events: ChatEvent[] = [];
      await service.subscribe(id, 0, (_seq, e) => events.push(e));
      const question = (nth = 1) => until(() => {
        const found = events.filter((e) => e.type === "approval")[nth - 1];
        return found?.type === "approval" ? found : undefined;
      });
      return { events, question };
    };
    return { ...s, chats, open, turns, calls, follow };
  }

  it("asks at the first message, sends nothing before a yes, and does not ask again in that chat", async () => {
    const s = await chatSetup();
    const { id, model } = await s.chats.create({ data: "local-only" });
    expect(model).toBeNull();
    const { events, question } = await s.follow(id);
    const answered = s.chats.ask(id, "hello");
    const asked = await question();
    expect(asked).toMatchObject({ tier: "publish", command: "send this chat to private/mid" });
    expect(s.turns).toEqual([]);
    s.chats.answerApproval(id, asked.id, "once");
    expect(await answered).toBe("hi");
    expect(s.turns.map((t) => `${t.provider.id}/${t.model}`)).toEqual(["private/mid"]);
    expect(JSON.stringify(s.turns[0]!.messages)).not.toContain("4711");
    expect(s.turns[0]!.tools!.map((t) => t.name)).not.toContain("search_chats");
    await s.chats.ask(id, "again");
    expect(events.filter((e) => e.type === "approval")).toHaveLength(1);
    const reopened = s.open();
    const later = await s.follow(id, reopened);
    await reopened.ask(id, "after a restart");
    expect(later.events.some((e) => e.type === "approval")).toBe(false);
    expect((await reopened.get(id)).chat.data).toBe("local-only");
  });

  it.each<[string, Record<string, unknown>, (saved: string) => string]>([
    ["the provider may train on the text now", levelOfPrivate("allow"), (saved) => saved],
    ["the yes is from before it said what it covers", {}, (saved) => saved.replace(/"cloudModel":\{[^}]*\}/, '"cloudModel":"private/mid"')],
    ["the yes was for other kinds of text", {}, (saved) => saved.replace(/("cloudModel":\{[^}]*"sends":)\[[^\]]*\]/, '$1["what was said in it"]')],
  ])("asks again after a restart when %s", async (_why, extra, rewrite) => {
    const s = await chatSetup();
    const { id } = await s.chats.create({ data: "local-only" });
    const { question } = await s.follow(id);
    const answered = s.chats.ask(id, "hello");
    s.chats.answerApproval(id, (await question()).id, "once");
    await answered;
    const file = join(s.home, "sessions", `${id}.json`);
    const saved = readFileSync(file, "utf8");
    expect(saved).toContain('"cloudModel":{"model":"private/mid","provider":"private","data":"no-training"');
    writeFileSync(file, rewrite(saved));
    const later = await chatSetup(["home"], extra, s);
    const followed = await later.follow(id);
    const again = later.chats.ask(id, "after a restart");
    const asked = await followed.question();
    expect(later.turns).toEqual([]);
    later.chats.answerApproval(id, asked.id, "deny");
    await expect(again).rejects.toThrow(/was not allowed/);
    expect(later.turns).toEqual([]);
  });

  it("sends nothing after a no, and asks again at the next message", async () => {
    const s = await chatSetup();
    const { id } = await s.chats.create({ data: "local-only" });
    const { question } = await s.follow(id);
    const first = s.chats.ask(id, "hello");
    s.chats.answerApproval(id, (await question()).id, "deny");
    await expect(first).rejects.toThrow(/private\/mid was not allowed for it/);
    const second = s.chats.ask(id, "hello?");
    s.chats.answerApproval(id, (await question(2)).id, "once");
    expect(await second).toBe("hi");
    expect(s.turns).toHaveLength(1);
  });

  it("leaves out what the agent found in other chats, says so in the question, and sends the rest", async () => {
    const s = await chatSetup([]);
    const other = await s.chats.create({ data: "local-only" });
    await s.chats.ask(other.id, "my parsnip recipe needs a pinch of mace");
    const { id } = await s.chats.create({ data: "local-only" });
    s.calls.push({ id: "call_0", name: "search_chats", arguments: '{"query":"parsnip"}' }, { id: "call_0", name: "read_file", arguments: '{"path":"a.txt"}' });
    await s.chats.ask(id, "which one was it");
    expect(JSON.stringify(s.turns.at(-1)!.messages)).toContain("pinch of mace");
    const later = await chatSetup(["home"], {}, s);
    const { question } = await later.follow(id);
    const answered = later.chats.ask(id, "say it again");
    const asked = await question();
    expect(asked.reason).toMatch(/A yes sends what was said in it.*What the agent looked up in your other chats, notes and scheduled jobs stays here/);
    later.chats.answerApproval(id, asked.id, "once");
    await answered;
    const sent = later.turns[0]!;
    expect(`${sent.provider.id}/${sent.model}`).toBe("private/mid");
    const text = JSON.stringify(sent.messages);
    expect(text).not.toContain("pinch of mace");
    expect(text).toContain("which one was it");
    expect(sent.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual([OTHER_WORK_LEFT_OUT, "a\n"]);
    expect(JSON.stringify((await later.chats.get(id)).messages)).toContain("pinch of mace");
  });

  it("keeps the owner's profile here after a yes, since the question does not name it, and gives it to a local model", async () => {
    const away = await chatSetup();
    writeYou(away.home, { name: "Sam Example" });
    const { id } = await away.chats.create({ data: "local-only" });
    const { question } = await away.follow(id);
    const answered = away.chats.ask(id, "hello");
    away.chats.answerApproval(id, (await question()).id, "once");
    await answered;
    expect(JSON.stringify(away.turns[0]!.messages)).not.toContain("Sam Example");
    const here = await chatSetup([]);
    writeYou(here.home, { name: "Sam Example" });
    await here.chats.ask((await here.chats.create({ data: "local-only" })).id, "hello");
    expect(JSON.stringify(here.turns[0]!.messages)).toContain("Sam Example");
  });

  it("is refused at once when nobody is watching", async () => {
    const s = await chatSetup();
    await expect(s.chats.create({ data: "local-only", unattended: true, approver: async () => true })).rejects.toThrow(/No worker model may take this job/);
    expect(s.turns).toEqual([]);
  });

  it("sends nothing after a yes when the chat's project was removed while it asked", async () => {
    const s = await chatSetup();
    s.projects.create({ id: "quiet", data: "local-only" }, "owner");
    const { id } = await s.chats.create({ project: "quiet" });
    const { question, events } = await s.follow(id);
    const answered = s.chats.ask(id, "hello");
    const asked = await question();
    s.projects.remove("quiet");
    s.chats.answerApproval(id, asked.id, "once");
    await expect(answered).rejects.toThrow(/No worker model may take this job/);
    expect(s.turns).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "status", status: "idle" });
  });

  it("sends nothing when the owner stops the chat while it asks", async () => {
    const s = await chatSetup();
    const { id } = await s.chats.create({ data: "local-only" });
    const { question } = await s.follow(id);
    const answered = s.chats.ask(id, "hello");
    await question();
    s.chats.stop(id);
    await expect(answered).rejects.toThrow("Stopped.");
    expect(s.turns).toEqual([]);
    expect((await s.chats.get(id)).chat.status).toBe("idle");
  });

  it("takes the yes back when the chat's project is removed", async () => {
    const s = await chatSetup();
    s.projects.create({ id: "quiet", data: "local-only" }, "owner");
    const { id } = await s.chats.create({ project: "quiet" });
    const { question } = await s.follow(id);
    const answered = s.chats.ask(id, "hello");
    s.chats.answerApproval(id, (await question()).id, "once");
    await answered;
    s.projects.remove("quiet");
    await expect(s.chats.ask(id, "more")).rejects.toThrow(/No worker model may take this job/);
    expect(s.turns).toHaveLength(1);
  });
});
