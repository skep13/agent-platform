import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChat, type ChatIo } from "../src/chat.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { Auth } from "../src/auth.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });

function repo(): string {
  const dir = tmp("annex-pub-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const twice = (command: string): TurnFn => async (req) => {
  const results = req.messages.filter((m) => m.role === "tool").length;
  return results < 2 ? call("run_command", { command }) : { content: "Done.", toolCalls: [] };
};

async function askedInChat(command: string): Promise<number> {
  const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
  await reg.refresh();
  const home = tmp("annex-pub-home-");
  const folder = repo();
  const chats = new ChatService({ registry: reg, turn: twice(command), home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => folder });
  const chat = await chats.create({ repo: folder, anyFolder: true });
  let asked = 0;
  await chats.subscribe(chat.id, 0, (_seq, event: ChatEvent) => {
    if (event.type !== "approval") return;
    asked++;
    setTimeout(() => chats.answerApproval(chat.id, event.id, "always"), 0);
  });
  await chats.ask(chat.id, "go");
  return asked;
}

async function askedInTerminal(command: string): Promise<string[]> {
  const prompts: string[] = [];
  const said: string[] = ["go", "/exit"];
  const io: ChatIo = {
    env: {},
    cwd: repo(),
    write: () => undefined,
    line: () => undefined,
    read: async (p) => (prompts.push(p), p.includes("Allow?") ? "a" : (said.shift() ?? null)),
    turn: twice(command),
    home: tmp("annex-pub-thome-"),
    providers: [{ id: "fake", baseUrl: "http://fake.invalid/v1" }],
    modelsFor: async () => ["m1"],
    delegates: [],
  };
  await runChat([], io);
  return prompts.filter((p) => p.includes("Allow?"));
}

describe("a chat's network or publish question", () => {
  it("is answered only with the owner token; a named token can still answer the others", async () => {
    const cfg = normalizeConfig({ server: { auth: "token" }, providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } });
    const reg = new Registry(cfg, async () => ["m"]);
    await reg.refresh();
    const home = tmp("annex-pub-auth-");
    const folder = repo();
    const steps = ["uname -s", "git fetch"];
    const turn: TurnFn = async (req) => {
      const results = req.messages.filter((m) => m.role === "tool").length;
      return results < steps.length ? call("run_command", { command: steps[results]! }) : { content: "Done.", toolCalls: [] };
    };
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => folder });
    const auth = new Auth(join(home, "data"));
    const laptop = auth.createToken("laptop").token;
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const app = createApp(cfg, reg, new TaskStore(reg, async () => "", null), auth, chats);
    const answer = (token: string, chatId: string, approvalId: string, decision: string) =>
      app.fetch(new Request(`http://127.0.0.1:4400/api/chats/${chatId}/approvals/${approvalId}`, { method: "POST", headers: { host: "127.0.0.1:4400", authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ decision }) }));
    const chat = await chats.create({ repo: folder, anyFolder: true, by: "laptop", byToken: auth.itemStampOfName("laptop") });
    const statuses: number[] = [];
    await chats.subscribe(chat.id, 0, (_seq, event: ChatEvent) => {
      if (event.type !== "approval") return;
      setTimeout(async () => {
        const named = await answer(laptop, chat.id, event.id, "once");
        statuses.push(named.status);
        if (named.status === 403) statuses.push((await answer(owner, chat.id, event.id, "deny")).status);
      }, 0);
    });
    await chats.ask(chat.id, "go");
    expect(statuses).toEqual([200, 403, 200]);
  });
});

describe("an always answer in a chat", () => {
  it("is not remembered for a command that reaches the network or publishes", async () => {
    expect(await askedInChat("git fetch")).toBe(2);
  });

  it("is still remembered for an ordinary command outside the allowlist", async () => {
    expect(await askedInChat("uname -s")).toBe(1);
  });

  it("is not offered or remembered in the terminal chat either", async () => {
    const publish = await askedInTerminal("git fetch");
    expect(publish).toHaveLength(2);
    expect(publish[0]).toContain("asked every time");
    expect(await askedInTerminal("uname -s")).toHaveLength(1);
  });
});

describe("a chat approval event", () => {
  it("carries the tier and whether the core asks every time, so a client can route it", async () => {
    const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
    await reg.refresh();
    const home = tmp("annex-pub-tier-");
    const folder = repo();
    const steps = ["uname -s", "git fetch"];
    const turn: TurnFn = async (req) => {
      const results = req.messages.filter((m) => m.role === "tool").length;
      return results < steps.length ? call("run_command", { command: steps[results]! }) : { content: "Done.", toolCalls: [] };
    };
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => folder });
    const chat = await chats.create({ repo: folder, anyFolder: true });
    const asked: unknown[] = [];
    await chats.subscribe(chat.id, 0, (_seq, event: ChatEvent) => {
      if (event.type !== "approval") return;
      asked.push({ command: event.command, tier: event.tier, everyTime: event.everyTime });
      setTimeout(() => chats.answerApproval(chat.id, event.id, "deny"), 0);
    });
    await chats.ask(chat.id, "go");
    expect(asked).toEqual([
      { command: "uname -s", tier: "outside", everyTime: false },
      { command: "git fetch", tier: "publish", everyTime: true },
    ]);
  });
});
