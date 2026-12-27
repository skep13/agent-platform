import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { dropDir, isWritableFolder } from "../src/dropbox.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-chatapi-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

/** Streams a greeting, asks to run `uname -s`, fixes sum.js, then says it is done. */
const coder: TurnFn = async (req) => {
  const results = req.messages.filter((m) => m.role === "tool").length;
  const say = (t: string): Turn => (req.onText?.(t), { content: t, toolCalls: [] });
  if (results === 0) return call("run_command", { command: "uname -s" });
  if (results === 1) return call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" });
  return say("Fixed sum.");
};

async function setup(turn: TurnFn = coder, withModel = true) {
  const workspace = repo();
  const home = mkdtempSync(join(tmpdir(), "annex-chatapi-home-"));
  const cfg = normalizeConfig({
    server: { auth: "off" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const reg = new Registry(cfg, async () => (withModel ? ["coder"] : []));
  await reg.refresh();
  const tasks = new TaskStore(reg, async () => "", mkdtempSync(join(tmpdir(), "annex-chatapi-data-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [] });
  const make = () => new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => tasks.repos(), resolveRepo: (g) => tasks.resolveRepo(g) });
  const chats = make();
  const app = createApp(cfg, reg, tasks, undefined, chats);
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  /** Reads the event stream until `stop` says so, and returns what it saw. */
  const events = async (id: string, stop: (e: ChatEvent) => boolean, lastEventId?: number) => {
    const res = await app.request(`/api/chats/${id}/events`, { headers: lastEventId === undefined ? {} : { "last-event-id": String(lastEventId) } });
    const reader = res.body!.getReader();
    const seen: { seq: number; event: ChatEvent }[] = [];
    let buf = "";
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!block.includes("event: chat")) continue;
        const data = block.split("\n").find((l) => l.startsWith("data:"))!.slice(5).trim();
        const seq = Number(block.split("\n").find((l) => l.startsWith("id:"))!.slice(3));
        const event = JSON.parse(data) as ChatEvent;
        seen.push({ seq, event });
        if (stop(event)) {
          await reader.cancel();
          return seen;
        }
      }
    }
    return seen;
  };
  return { api, events, workspace, home, make, reg, app };
}

const done = (e: ChatEvent) => e.type === "done" || e.type === "error";

describe("chat API", () => {
  it("does not bring back a chat that was deleted while it worked", async () => {
    let stopped = false;
    const { api, make } = await setup(async (req) => {
      await new Promise<void>((resolve) => req.signal!.addEventListener("abort", () => resolve(), { once: true }));
      await new Promise((r) => setTimeout(r, 500)); // a command that is slow to stop
      stopped = true;
      throw new Error("aborted");
    });
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "a long job" });
    expect((await api("DELETE", `/api/chats/${id}`)).status).toBe(200);
    for (let i = 0; i < 100 && !stopped; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 100));
    expect((await api("GET", "/api/chats")).json.chats).toEqual([]);
    expect(make().list()).toEqual([]);
  });

  it("keeps a message and its chat when the core dies while working on it", async () => {
    const { api, make } = await setup(() => new Promise<Turn>(() => undefined));
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "a long job" });
    const view = await make().get(id); // what a core started afterwards finds
    expect(view.chat).toMatchObject({ title: "a long job", status: "idle" });
    expect(view.messages.map((m) => m.text)).toEqual(["a long job", expect.stringContaining("stopped before it could answer")]);
  });

  it("starts several chats at the same moment", async () => {
    const { api } = await setup();
    const made = await Promise.all(Array.from({ length: 6 }, () => api("POST", "/api/chats", {})));
    expect(made.map((m) => m.status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(new Set(made.map((m) => m.json.id)).size).toBe(6);
  }, 60_000);

  it("runs a whole conversation: streams text, asks about a command, shows the change, applies it", async () => {
    const { api, events, workspace } = await setup();
    const made = await api("POST", "/api/chats", {});
    expect(made.status).toBe(201);
    expect(made.json.model).toBe("home/coder");
    const id = made.json.id as string;

    expect((await api("POST", `/api/chats/${id}/messages`, { text: "fix sum" })).status).toBe(202);
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "again" })).status).toBe(409); // still working

    const waiting = await events(id, (e) => e.type === "approval");
    const ask = waiting.at(-1)!.event as Extract<ChatEvent, { type: "approval" }>;
    expect(ask.command).toBe("uname -s");
    expect((await api("GET", "/api/chats")).json.chats[0].status).toBe("waiting");
    expect((await api("POST", `/api/chats/${id}/approvals/${ask.id}`, { decision: "once" })).status).toBe(200);
    expect((await api("POST", `/api/chats/${id}/approvals/${ask.id}`, { decision: "once" })).status).toBe(404); // already answered

    const all = await events(id, done);
    const kinds = all.map((e) => e.event.type);
    expect(kinds).toEqual(expect.arrayContaining(["status", "user", "approval", "approval_answer", "step", "text", "changes", "done"]));
    expect(all.map((e) => e.seq)).toEqual([...all.map((e) => e.seq)].sort((a, b) => a - b));
    expect(all.find((e) => e.event.type === "changes")!.event).toMatchObject({ files: ["M sum.js"] });
    expect(all.filter((e) => e.event.type === "text").map((e) => (e.event as { delta: string }).delta).join("")).toBe("Fixed sum.");

    // after the done event the chat settles back to idle
    for (let i = 0; i < 100 && (await api("GET", "/api/chats")).json.chats[0].status !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
    const view = await api("GET", `/api/chats/${id}`);
    expect(view.json.chat.title).toBe("fix sum");
    expect(view.json.messages.map((m: { role: string }) => m.role)).toEqual(expect.arrayContaining(["user", "assistant", "tool"]));
    expect((await api("GET", `/api/chats/${id}/diff`)).json.patch).toContain("+exports.sum = (a, b) => a + b;");

    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a - b"); // not changed yet
    expect((await api("POST", `/api/chats/${id}/apply`)).json.merged).toBe(true);
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a + b");
    expect((await api("GET", `/api/chats/${id}/diff`)).json.files).toEqual([]);
  });

  it("lets a reconnecting client catch up from the last number it saw", async () => {
    const { api, events } = await setup();
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "fix sum" });
    const first = await events(id, (e) => e.type === "approval");
    const last = first.at(-1)!;
    const ask = last.event as Extract<ChatEvent, { type: "approval" }>;
    await api("POST", `/api/chats/${id}/approvals/${ask.id}`, { decision: "once" });
    const rest = await events(id, done, last.seq);
    expect(rest[0]!.seq).toBeGreaterThan(last.seq);
    expect(rest.some((e) => e.event.type === "approval")).toBe(false);
    expect(rest.at(-1)!.event.type).toBe("done");
  });

  it("takes a message while the agent works, and hands it over before the next step", async () => {
    const heard: string[] = [];
    const { api, events } = await setup(async (req) => {
      heard.push(String(req.messages.at(-1)!.content));
      return req.messages.some((m) => m.role === "tool") ? { content: "Both done.", toolCalls: [] } : call("run_command", { command: "uname -s" });
    });
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "first" });
    const asked = (await events(id, (e) => e.type === "approval")).at(-1)!.event as { id: string };
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "second" })).status).toBe(409); // only when the client means it
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "second", during: true })).status).toBe(202);
    await api("POST", `/api/chats/${id}/approvals/${asked.id}`, { decision: "deny" });
    const seen = await events(id, done);
    expect(heard.at(-1)).toBe("second");
    expect(seen.filter((e) => e.event.type === "user").map((e) => (e.event as { text: string }).text)).toEqual(["first", "second"]);
    for (let i = 0; i < 100 && (await api("GET", "/api/chats")).json.chats[0].status !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "third", during: true })).status).toBe(202); // idle: an ordinary message
    await events(id, done);
  });

  it("keeps a message sent while it waits to try again, when the model never comes back", async () => {
    let tries = 0;
    const { api, events } = await setup(async () => {
      throw new Error(tries++ ? "home/coder: HTTP 401 no" : "home/coder: HTTP 503 busy");
    });
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "first" });
    await events(id, (e) => e.type === "notice");
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "second", during: true })).status).toBe(202);
    await events(id, (e) => e.type === "error");
    expect((await api("GET", `/api/chats/${id}`)).json.messages.map((m: { text: string }) => m.text)).toEqual(["first", "second", "(No answer: the model could not be reached.)"]);
  });

  it("takes a message during the work only from whoever started it, and only with the same key", async () => {
    let finish = (): void => undefined;
    const working = new Promise<void>((resolve) => (finish = resolve));
    const heard: string[] = [];
    const { make } = await setup(async (req) => {
      heard.push(...req.messages.filter((m) => m.role === "user").map((m) => String(m.content)));
      await working;
      return { content: "done", toolCalls: [] };
    });
    const chats = make();
    const { id } = await chats.create({});
    await chats.send(id, "first", "ada", "key-1");
    for (const [by, key] of [["bob", "key-1"], ["ada", "key-2"], [undefined, undefined]] as const) await expect(chats.send(id, "mine", by, key, true), `${by} ${key}`).rejects.toThrow("someone else's message");
    await chats.send(id, "second", "ada", "key-1", true);
    const over = new Promise<void>((resolve) => void chats.subscribe(id, 0, (_, e) => done(e) && resolve()));
    finish();
    await over;
    expect(new Set(heard)).toEqual(new Set(["first", "second"]));
  });

  it("holds five unread messages at most, and keeps them when it is stopped before it read them", async () => {
    const { api, events } = await setup();
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "first" });
    await events(id, (e) => e.type === "approval");
    const notes = ["one", "two", "three", "four", "five"];
    for (const text of notes) expect((await api("POST", `/api/chats/${id}/messages`, { text, during: true })).status, text).toBe(202);
    expect((await api("POST", `/api/chats/${id}/messages`, { text: "six", during: true })).status).toBe(409);
    expect((await api("POST", `/api/chats/${id}/stop`)).status).toBe(200);
    const seen = await events(id, (e) => e.type === "done" || e.type === "error");
    expect(seen.map((e) => e.event)).toContainEqual({ type: "notice", text: expect.stringContaining("stopped before reading") });
    const said = (await api("GET", `/api/chats/${id}`)).json.messages.filter((m: { role: string }) => m.role === "user").map((m: { text: string }) => m.text);
    expect(said).toEqual(["first", ...notes]);
  });

  it("says what was checked, keeps its own reminders out of the chat, and keeps work when the model goes away", async () => {
    let turns = 0;
    const { api, events } = await setup(async () => {
      turns++;
      if (turns === 1) return call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" });
      if (turns === 2) return { content: "", toolCalls: [] };
      if (turns === 3) return { content: "Fixed.", toolCalls: [] };
      if (turns === 4) return call("read_file", { path: "sum.js" });
      throw new Error("home/coder: HTTP 401 no");
    });
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "fix sum" });
    const first = await events(id, done);
    expect(first.at(-1)!.event).toMatchObject({ type: "done", summary: "Fixed.", checks: { state: "not_run" } });
    const view = (await api("GET", `/api/chats/${id}`)).json;
    expect(view.messages.filter((m: { role: string }) => m.role === "user")).toEqual([{ role: "user", text: "fix sum" }]);
    for (let i = 0; i < 100 && (await api("GET", "/api/chats")).json.chats[0].status !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
    await api("POST", `/api/chats/${id}/messages`, { text: "look again" });
    const second = await events(id, (e) => e.type === "error", first.at(-1)!.seq);
    expect((second.at(-1)!.event as { message: string }).message).toContain("is kept");
    expect((await api("GET", `/api/chats/${id}`)).json.messages.some((m: { text: string }) => m.text === "look again")).toBe(true);
  });

  it("denies a pending question when stopped, and refuses a second stop", async () => {
    const { api, events } = await setup();
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "fix sum" });
    await events(id, (e) => e.type === "approval");
    expect((await api("POST", `/api/chats/${id}/stop`)).status).toBe(200);
    const end = await events(id, done);
    expect(end.at(-1)!.event).toMatchObject({ type: "done", stopReason: "stopped" });
    expect(end.some((e) => e.event.type === "approval_answer" && e.event.decision === "deny")).toBe(true);
    for (let i = 0; i < 100 && (await api("GET", "/api/chats")).json.chats[0].status !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
    expect((await api("POST", `/api/chats/${id}/stop`)).status).toBe(409);
  });

  it("offers only reading tools in plan mode", async () => {
    const seen: string[][] = [];
    const { api, events } = await setup(async (req) => {
      seen.push((req.tools ?? []).map((t) => t.name));
      return { content: "Plan: change the sign.", toolCalls: [] };
    });
    const id = (await api("POST", "/api/chats", { mode: "plan" })).json.id as string;
    expect((await api("POST", `/api/chats/${id}/mode`, { mode: "bogus" })).status).toBe(400);
    await api("POST", `/api/chats/${id}/messages`, { text: "plan it" });
    await events(id, done);
    expect(seen[0]).toEqual(expect.arrayContaining(["read_file", "search_text"]));
    expect(seen[0]).not.toContain("edit_file");
    expect(seen[0]).not.toContain("run_command");
  });

  it("keeps chats across a restart and removes them on delete", async () => {
    const { api, events, make, home } = await setup();
    const id = (await api("POST", "/api/chats", {})).json.id as string;
    await api("POST", `/api/chats/${id}/messages`, { text: "fix sum" });
    const ask = (await events(id, (e) => e.type === "approval")).at(-1)!.event as Extract<ChatEvent, { type: "approval" }>;
    await api("POST", `/api/chats/${id}/approvals/${ask.id}`, { decision: "always" });
    await events(id, done);
    for (let i = 0; i < 100 && (await api("GET", "/api/chats")).json.chats[0].status !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(readdirSync(join(home, "sessions"))).toEqual([`${id}.json`]);

    const reborn = make(); // a new core process on the same folder
    expect(reborn.list().map((c) => c.id)).toEqual([id]);
    const again = await reborn.get(id);
    expect(again.messages.length).toBeGreaterThan(2);
    expect(again.chat.model).toBe("home/coder");
    expect((await reborn.diff(id)).files).toEqual(["M sum.js"]); // its working copy came back

    expect((await api("DELETE", `/api/chats/${id}`)).status).toBe(200);
    expect(existsSync(join(home, "sessions", `${id}.json`))).toBe(false);
    expect((await api("GET", `/api/chats/${id}`)).status).toBe(404);
  });

  it("opens a folder that is not on the list only for the owner on this machine", async () => {
    const { reg, home } = await setup();
    const plain = mkdtempSync(join(tmpdir(), "annex-chatapi-docs-"));
    const other = repo();
    const chats = new ChatService({ registry: reg, turn: coder, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => null });
    await expect(chats.create({ repo: plain })).rejects.toThrow(/not on this server's list/);
    await expect(chats.create({ repo: homedir(), anyFolder: true })).rejects.toThrow(/too wide/);
    await expect(chats.create({ repo: parse(homedir()).root, anyFolder: true })).rejects.toThrow(/too wide/);
    const docs = await chats.create({ repo: plain, anyFolder: true });
    expect(docs).toMatchObject({ mode: "plan", branch: "" });
    await expect(chats.setMode(docs.id, "build")).rejects.toThrow(/only read/);
    expect((await chats.create({ repo: other, anyFolder: true })).branch).toMatch(/^annex\//);
  });

  it("says why when it cannot start", async () => {
    const none = await setup(coder, false);
    expect((await none.api("POST", "/api/chats", {})).status).toBe(503);
    const ok = await setup();
    expect((await ok.api("POST", "/api/chats", { repo: "nope" })).status).toBe(400);
    expect((await ok.api("POST", "/api/chats", { model: "ghost" })).status).toBe(400);
    expect((await ok.api("GET", "/api/chats/abcd1234")).status).toBe(404);
    expect((await ok.api("GET", "/api/chats/abcd1234/events")).status).toBe(404);
    const id = (await ok.api("POST", "/api/chats", {})).json.id as string;
    expect((await ok.api("POST", `/api/chats/${id}/messages`, { text: "   " })).status).toBe(400);
    expect((await ok.api("POST", `/api/chats/${id}/messages`, {})).status).toBe(400);
  });
});

describe("shared folder", () => {
  it("is the system service's shared work folder on macOS, then the older agent-work folder, then one in the home folder", () => {
    const only = (path: string) => (candidate: string) => candidate === path;
    expect(dropDir({}, only("/Users/Shared/annex/work"))).toBe("/Users/Shared/annex/work");
    expect(dropDir({}, only("/Users/Shared/agent-work"))).toBe("/Users/Shared/agent-work");
    expect(dropDir({}, () => true)).toBe("/Users/Shared/annex/work");
    expect(dropDir({}, () => false)).toBe(join(homedir(), "annex-files"));
    expect(dropDir({ ANNEX_DROP_DIR: "/srv/drop" }, () => true)).toBe("/srv/drop");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("counts a shared folder only when this user can write to it", () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-drop-writable-"));
    const file = join(dir, "file");
    writeFileSync(file, "");
    const locked = mkdtempSync(join(tmpdir(), "annex-drop-locked-"));
    chmodSync(locked, 0o555);
    try {
      expect(isWritableFolder(dir)).toBe(true);
      expect(isWritableFolder(locked)).toBe(false);
      expect(isWritableFolder(file)).toBe(false);
      expect(isWritableFolder(join(dir, "missing"))).toBe(false);
      symlinkSync(join(dir, "loop-b"), join(dir, "loop-a"));
      symlinkSync(join(dir, "loop-a"), join(dir, "loop-b"));
      expect(isWritableFolder(join(dir, "loop-a"))).toBe(false);
      expect(isWritableFolder(join(dir, "x".repeat(300)))).toBe(false);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("takes files without overwriting or escaping, and opens a read-only chat on it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-drop-"));
    process.env.ANNEX_DROP_DIR = dir;
    try {
      const { app } = await setup();
      const put = async (name: string) => (await app.request(`/api/files?name=${encodeURIComponent(name)}`, { method: "POST", body: "hi" })).json() as Promise<{ name?: string; error?: string }>;
      expect((await put("a.txt")).name).toBe("a.txt");
      expect((await put("a.txt")).name).toBe("a (2).txt");
      expect((await put("../../escape.txt")).name).toBe("escape.txt");
      expect((await put(".zshrc")).error).toMatch(/not allowed/);
      const list = (await (await app.request("/api/files")).json()) as { files: { name: string }[] };
      expect(list.files.map((f) => f.name)).toEqual(["a (2).txt", "a.txt", "escape.txt"]);
      const made = await app.request("/api/chats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "shared" }) });
      const chat = (await made.json()) as { id: string };
      expect(chat).toMatchObject({ branch: "", mode: "plan", canAct: true });
      // The owner may let it act there, as in Code, and is still asked. Any other plain folder stays read only.
      const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await post(`/api/chats/${chat.id}/mode`, { mode: "build" })).status).toBe(200);
      const opened = (await (await app.request(`/api/chats/${chat.id}`)).json()) as { chat: { mode: string } };
      expect(opened.chat.mode).toBe("build");
      expect(await (await post("/api/chats", { repo: "shared", mode: "build" })).json()).toMatchObject({ mode: "build", canAct: true });
    } finally {
      delete process.env.ANNEX_DROP_DIR;
    }
  });
});
