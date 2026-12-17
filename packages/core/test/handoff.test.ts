import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService, ChatStateError, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { handoffPrompt, HANDOFF_TOOL, lastOwnerMessage } from "../src/handoff.js";
import type { AgentMessage, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type TaskOptions } from "../src/tasks.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const say = (text: string): Turn => ({ content: text, toolCalls: [] });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-handoff-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "app.js"), "module.exports = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const talker: TurnFn = async (req) => (req.messages.some((m) => m.role === "tool") ? say("Done.") : say("The build breaks because app.js exports a number."));

async function setup(turn: TurnFn = talker) {
  const workspace = repo();
  const home = mkdtempSync(join(tmpdir(), "annex-handoff-home-"));
  const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  const tasks = new TaskStore(reg, async () => "", mkdtempSync(join(tmpdir(), "annex-handoff-data-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [] });
  const started: { prompt: string; options: TaskOptions }[] = [];
  const chats = new ChatService({
    registry: reg,
    turn,
    home,
    sandboxDir: join(home, "sandboxes"),
    repos: () => tasks.repos(),
    resolveRepo: (g) => tasks.resolveRepo(g),
    startJob: (prompt, options) => (started.push({ prompt, options }), { id: `job-${started.length}` }),
  });
  const app = createApp(cfg, reg, tasks, undefined, chats);
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  return { chats, api, started, workspace, tasks };
}

const finished = (chats: ChatService, id: string, answer?: (e: Extract<ChatEvent, { type: "approval" }>) => void) =>
  new Promise<ChatEvent[]>((resolve) => {
    const seen: ChatEvent[] = [];
    void chats.subscribe(id, 0, (_seq, e) => {
      seen.push(e);
      if (e.type === "approval" && answer) answer(e);
      if (e.type === "status" && e.status === "idle" && seen.some((x) => x.type === "done" || x.type === "error")) resolve(seen);
    });
  });

describe("chat hand-off to a job", () => {
  it("builds a job prompt from the request and the recent conversation, without tool output", () => {
    const history: AgentMessage[] = [
      { role: "user", content: "why does the build fail?" },
      { role: "assistant", content: null, toolCalls: [{ id: "1", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "1", content: "SECRET FILE TEXT" },
      { role: "assistant", content: "app.js exports a number", toolCalls: [] },
    ];
    const prompt = handoffPrompt("fix app.js", history, "Build");
    expect(prompt.startsWith("fix app.js\n")).toBe(true);
    expect(prompt).toContain('handed off from the chat "Build"');
    expect(prompt).toContain("Owner: why does the build fail?");
    expect(prompt).toContain("Assistant: app.js exports a number");
    expect(prompt).not.toContain("SECRET FILE TEXT");
    expect(handoffPrompt("only this", [], "Empty")).toBe("only this");
  });

  it("keeps the most recent messages when the conversation is long", () => {
    const history: AgentMessage[] = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, content: `message ${i}` }));
    const prompt = handoffPrompt("go", history, "Long");
    expect(prompt).toContain("message 29");
    expect(prompt).not.toContain("message 10\n");
  });

  it("takes the owner's last message when no request is given, skipping notes", () => {
    expect(lastOwnerMessage([{ role: "user", content: "fix it" }, { role: "user", content: "(Handed off to job x: y)" }])).toBe("fix it");
  });

  it("hands an owner's chat off over the API as a coding job on its repository", async () => {
    const { chats, api, started, workspace } = await setup();
    const made = await api("POST", "/api/chats", {});
    const done = finished(chats, made.json.id);
    await chats.send(made.json.id, "why does the build fail?");
    await done;
    const r = await api("POST", `/api/chats/${made.json.id}/handoff`, { request: "make app.js export a function", code: true });
    expect(r.status).toBe(201);
    expect(r.json.task).toBe("job-1");
    expect(started[0]!.options).toMatchObject({ skill: "code", repo: workspace });
    expect(started[0]!.prompt).toContain("make app.js export a function");
    expect(started[0]!.prompt).toContain("Owner: why does the build fail?");
    const view = await api("GET", `/api/chats/${made.json.id}`);
    expect(view.json.messages.at(-1).text).toContain("Handed off to job job-1");
  });

  it("uses the last message when the request is left out, and refuses an empty chat", async () => {
    const { chats, api, started } = await setup();
    const made = await api("POST", "/api/chats", {});
    expect((await api("POST", `/api/chats/${made.json.id}/handoff`, {})).status).toBe(400);
    const done = finished(chats, made.json.id);
    await chats.send(made.json.id, "write a report on the build");
    await done;
    const r = await api("POST", `/api/chats/${made.json.id}/handoff`, {});
    expect(r.status).toBe(201);
    expect(started[0]!.prompt.startsWith("write a report on the build")).toBe(true);
    expect(started[0]!.options.skill).toBeUndefined();
    expect((await api("POST", `/api/chats/${made.json.id}/handoff`, { code: "yes" })).status).toBe(400);
  });

  it("refuses a chat a named token made", async () => {
    const { chats, started } = await setup();
    const made = await chats.create({ by: "laptop", byToken: "stamp" });
    await expect(chats.handoff(made.id, { request: "do it" })).rejects.toBeInstanceOf(ChatStateError);
    await expect(chats.handoff(made.id, { request: "do it" }, "laptop")).rejects.toThrow(/owner's own chats/);
    expect(started).toEqual([]);
  });

  it("refuses an unattended chat", async () => {
    const { chats, started } = await setup();
    const made = await chats.create({ unattended: true });
    await expect(chats.handoff(made.id, { request: "do it" })).rejects.toThrow(/owner's own chats/);
    expect(started).toEqual([]);
  });

  it("lets the agent hand off from a turn, only with the owner's yes", async () => {
    const handing: TurnFn = async (req) => (req.messages.some((m) => m.role === "tool") ? say("Handed off.") : call(HANDOFF_TOOL, { request: "rename app.js", code: true }));
    const { chats, started } = await setup(handing);
    const yes = await chats.create({ mode: "plan" });
    const approved = finished(chats, yes.id, (e) => chats.answerApproval(yes.id, e.id, "once"));
    await chats.send(yes.id, "can you rename app.js?");
    const events = await approved;
    expect(events.find((e) => e.type === "approval")).toMatchObject({ tier: "publish", everyTime: true });
    expect(events.some((e) => e.type === "handoff" && e.task === "job-1")).toBe(true);
    expect(started[0]!.prompt).toContain("Owner: can you rename app.js?");
    const no = await chats.create({});
    const denied = finished(chats, no.id, (e) => chats.answerApproval(no.id, e.id, "deny"));
    await chats.send(no.id, "rename app.js");
    const deniedEvents = await denied;
    expect(deniedEvents.some((e) => e.type === "handoff")).toBe(false);
    expect(started).toHaveLength(1);
  });

  it("does not offer the hand-off tool in a chat a named token made", async () => {
    const offered: string[][] = [];
    const watching: TurnFn = async (req) => (offered.push((req.tools ?? []).map((t) => t.name)), say("ok"));
    const { chats } = await setup(watching);
    const owner = await chats.create({});
    let done = finished(chats, owner.id);
    await chats.send(owner.id, "hi");
    await done;
    const token = await chats.create({ by: "laptop", byToken: "stamp" });
    done = finished(chats, token.id);
    await chats.send(token.id, "hi", "laptop", "stamp");
    await done;
    expect(offered[0]).toContain(HANDOFF_TOOL);
    expect(offered.length).toBeGreaterThan(1);
    expect(offered.slice(1).every((names) => !names.includes(HANDOFF_TOOL))).toBe(true);
  });
});
