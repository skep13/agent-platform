import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChat, type ChatIo } from "../src/chat.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";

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
