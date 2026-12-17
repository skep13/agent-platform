import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { writeMemory } from "../src/knowledge.js";
import type { AgentMessage, TurnFn, TurnRequest } from "../src/llm.js";
import { forgetTool, scheduleTools } from "../src/owner-tools.js";
import { Registry } from "../src/registry.js";
import type { Scheduler } from "../src/schedules.js";
import { SessionStore } from "../src/sessions.js";

const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
];
const SERVED: Record<string, string[]> = { home: ["small"], cloud: ["big"] };
const MODELS = {
  "home/small": { roles: ["worker"], score: 0.3 },
  "cloud/big": { roles: ["worker"], score: 0.9 },
};

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-reach-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const toolResults = (messages: AgentMessage[]) => messages.filter((m) => m.role === "tool").map((m) => String(m.content));
const systemOf = (req: TurnRequest) => String(req.messages.find((m) => m.role === "system")?.content ?? "");
const call = (name: string, args: Record<string, unknown>) => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

type Script = (req: TurnRequest) => ReturnType<TurnFn>;

async function setup(scripts: { home: Script; cloud: Script }, extra: Record<string, unknown> = {}) {
  const folder = tmp("repo");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
  const home = tmp("home");
  const config = normalizeConfig({ server: { auth: "off" }, providers: PROVIDERS, models: MODELS, ...extra });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const seen: { provider: string; req: TurnRequest }[] = [];
  const turn: TurnFn = async (req) => {
    seen.push({ provider: req.provider.id, req });
    return req.provider.id === "home" ? scripts.home(req) : scripts.cloud(req);
  };
  let scheduler: Scheduler | undefined;
  const chats = new ChatService({
    registry,
    turn,
    home,
    sandboxDir: join(home, "sbx"),
    repos: () => [],
    resolveRepo: () => folder,
    guard,
    ownerTools: (view) => (scheduler ? [forgetTool(home, view), ...scheduleTools(scheduler, view)] : []),
  });
  const assistant = createAssistant(chats, home, () => folder);
  scheduler = assistant.scheduler;
  const chat = async (data?: "local-only" | "no-training" | "allow") => (await chats.create({ repo: folder, anyFolder: true, ...(data ? { data } : {}) })).id;
  const cloudSaw = () => seen.filter((s) => s.provider === "cloud").map((s) => JSON.stringify(s.req.messages)).join("\n");
  return { chats, home, seen, chat, cloudSaw, assistant };
}

const answer = (content: string): Script => async () => ({ content, toolCalls: [] });
const thenAnswer = (first: ReturnType<typeof call>, content: string): Script => async (req) => (toolResults(req.messages).length ? { content, toolCalls: [] } : first);

describe("search_chats under data policies", () => {
  it("never hands a looser chat's model the text of a local-only chat", async () => {
    const s = await setup({ home: answer("noted"), cloud: thenAnswer(call("search_chats", { query: "zanzibarplan" }), "done") });
    await s.chats.ask(await s.chat("local-only"), "The zanzibarplan price is 4.2M, keep it local");
    await s.chats.ask(await s.chat(), "what did we say about zanzibarplan?");
    expect(s.cloudSaw()).toContain("search_chats");
    expect(s.cloudSaw()).not.toContain("4.2M");
  });

  it("lets a local-only chat find what an open chat said", async () => {
    const s = await setup({ home: thenAnswer(call("search_chats", { query: "kumquat" }), "found"), cloud: answer("ok") });
    await s.chats.ask(await s.chat(), "the kumquat budget is 77 pounds");
    await s.chats.ask(await s.chat("local-only"), "recall kumquat");
    const results = toolResults(s.seen.filter((x) => x.provider === "home").at(-1)!.req.messages);
    expect(results.join("\n")).toContain("77 pounds");
  });

  it("counts a saved chat with no level as the install default", async () => {
    const s = await setup({ home: answer("ok"), cloud: thenAnswer(call("search_chats", { query: "quokka" }), "done") }, { dataPolicy: "local-only" });
    const old = await s.chat();
    await s.chats.ask(old, "the quokka code is QK-5521");
    const store = new SessionStore(s.home);
    const saved = store.list().find((x) => x.id === old)!;
    delete saved.data;
    store.save(saved);
    await s.chats.ask(await s.chat("allow"), "quokka?");
    expect(s.cloudSaw()).toContain("search_chats");
    expect(s.cloudSaw()).not.toContain("QK-5521");
  });
});

describe("remembered notes under data policies", () => {
  it("keeps a note from a local-only chat out of a looser chat's system prompt", async () => {
    const s = await setup({ home: thenAnswer(call("remember", { note: "patient record number is PRN-778812" }), "ok"), cloud: answer("hi") });
    await s.chats.ask(await s.chat("local-only"), "remember my patient record number PRN-778812");
    expect(readFileSync(join(s.home, "memory.md"), "utf8")).toBe("- [local-only] patient record number is PRN-778812\n");
    await s.chats.ask(await s.chat(), "hello");
    expect(s.cloudSaw()).not.toContain("PRN-778812");
  });

  it("shows the note, without its level tag, to another local-only chat", async () => {
    const s = await setup({ home: answer("ok"), cloud: answer("hi") });
    writeMemory(s.home, "- likes tea\n- [local-only] PRN-778812\n");
    await s.chats.ask(await s.chat("local-only"), "hello");
    const system = systemOf(s.seen.at(-1)!.req);
    expect(system).toContain("- likes tea\n- PRN-778812");
    expect(system).not.toContain("[local-only]");
  });

  it("reads an existing memory file without levels as the install default", async () => {
    const open = await setup({ home: answer("ok"), cloud: answer("hi") });
    writeMemory(open.home, "- likes tea\n");
    await open.chats.ask(await open.chat(), "hello");
    expect(systemOf(open.seen.at(-1)!.req)).toContain("- likes tea");
    const strict = await setup({ home: answer("ok"), cloud: answer("hi") }, { dataPolicy: "local-only" });
    writeMemory(strict.home, "- likes tea\n");
    await strict.chats.ask(await strict.chat("allow"), "hello");
    expect(strict.seen.at(-1)!.provider).toBe("cloud");
    expect(strict.cloudSaw()).not.toContain("likes tea");
  });

  it("writes notes from an open chat exactly as before", async () => {
    const s = await setup({ home: answer("ok"), cloud: thenAnswer(call("remember", { note: "Prefers short answers" }), "ok") });
    await s.chats.ask(await s.chat(), "remember I like short answers");
    expect(readFileSync(join(s.home, "memory.md"), "utf8")).toBe("- Prefers short answers\n");
  });

  it("lets forget in a looser chat neither see nor remove a stricter note", async () => {
    const s = await setup({ home: answer("ok"), cloud: thenAnswer(call("forget", { text: "PRN" }), "done") });
    writeMemory(s.home, "- PRN of the cat is 12\n- [local-only] PRN-778812\n  - [local-only] PRN indented 4410\n");
    await s.chats.ask(await s.chat(), "forget PRN");
    expect(s.cloudSaw()).not.toContain("PRN-778812");
    expect(s.cloudSaw()).not.toContain("4410");
    expect(readFileSync(join(s.home, "memory.md"), "utf8")).toBe("- [local-only] PRN-778812\n  - [local-only] PRN indented 4410\n");
  });
});

describe("scheduled jobs under data policies", () => {
  it("keeps the level of the chat that made a job, runs it at that level and hides it from looser chats", async () => {
    const s = await setup({
      home: thenAnswer(call("schedule_job", { name: "ward round", prompt: "summarise PRN-778812", every: "daily", time: "09:00", data: "allow" }), "made"),
      cloud: thenAnswer(call("list_jobs", {}), "listed"),
    });
    const maker = await s.chat("local-only");
    await s.chats.subscribe(maker, 0, (_seq, event: ChatEvent) => {
      if (event.type === "approval") setTimeout(() => s.chats.answerApproval(maker, event.id, "once"), 0);
    });
    await s.chats.ask(maker, "every morning summarise my patient");
    const job = s.assistant.scheduler.list()[0]!;
    expect(job.data).toBe("local-only");
    await s.chats.ask(await s.chat(), "which jobs are there?");
    expect(s.cloudSaw()).not.toContain("ward round");
    const before = s.seen.length;
    await s.assistant.scheduler.fire(job.id);
    const jobCalls = s.seen.slice(before).map((x) => x.provider);
    expect(jobCalls.length).toBeGreaterThan(0);
    expect(jobCalls.every((provider) => provider === "home")).toBe(true);
  });
});
