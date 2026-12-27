import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatSystemPrompt } from "../src/chat.js";
import { ChatService } from "../src/chat-service.js";
import { Leftovers } from "../src/coding.js";
import { normalizeConfig } from "../src/config.js";
import type { AgentMessage, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";

const BUG = "  const start = (page - 1) * size - 1;";
const FIXED = "  const start = (page - 1) * size;";
const list = (name: string, line = BUG) => `function ${name}(all, page, size) {\n${line}\n  return all.slice(start, start + size);\n}\nmodule.exports = { ${name} };\n`;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-coding-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe("the same line left in other files", () => {
  it("is found with its file and line, whatever its indentation", () => {
    const left = new Leftovers();
    left.note(BUG, FIXED);
    const dir = folder({ "users.js": list("users", FIXED), "deep/orders.js": list("orders", `    ${BUG.trim()}`), "notes.md": BUG });
    expect(left.find(dir)).toEqual([{ path: "deep/orders.js", line: 2, text: BUG.trim() }]);
    expect(left.ask(dir)).toContain("deep/orders.js:2");
  });

  it("asks nothing when the change was the only place", () => {
    const left = new Leftovers();
    left.note(BUG, FIXED);
    expect(left.ask(folder({ "users.js": list("users", FIXED) }))).toBeNull();
    expect(new Leftovers().ask(folder({ "users.js": list("users") }))).toBeNull();
  });

  it("does not count short lines, imports, comments, or lines that were kept", () => {
    const left = new Leftovers();
    const lines = ["});", "return;", 'import { a } from "./somewhere.js";', 'const fs = require("node:fs");', "// a comment that is long enough", "  keepThisLineAsItIs(value);"];
    left.note(lines.join("\n"), "  keepThisLineAsItIs(value);\n  more();");
    expect(left.find(folder({ "other.js": lines.join("\n") }))).toEqual([]);
  });
});

describe("a chat on a project", () => {
  const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
  const say = (content: string): Turn => ({ content, toolCalls: [] });

  async function chat(replies: Turn[]) {
    const dir = folder({ "users.js": list("users"), "orders.js": list("orders") });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "start");
    const seen: AgentMessage[][] = [];
    const turn: TurnFn = async (req) => {
      seen.push([...req.messages]);
      return replies.shift() ?? say("Done.");
    };
    const home = mkdtempSync(join(tmpdir(), "annex-coding-home-"));
    const registry = new Registry(normalizeConfig({ providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } }), async () => ["coder"]);
    await registry.refresh();
    const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
    const { id } = await chats.create({ repo: dir });
    return { said: await chats.ask(id, "page 2 is wrong for users"), seen };
  }
  const nudges = (seen: AgentMessage[][]) => seen.at(-1)!.filter((m) => m.role === "user" && String(m.content).includes("still the same in other places"));

  it("is told once where the same line is left, before it may finish", async () => {
    const { seen, said } = await chat([call("edit_file", { path: "users.js", old_text: BUG, new_text: FIXED }), say("Fixed."), say("The orders list is right as it is.")]);
    expect(nudges(seen)).toHaveLength(1);
    expect(String(nudges(seen)[0]!.content)).toContain("orders.js:2");
    expect(said).toBe("The orders list is right as it is.");
  });

  it("is told when it replaced only part of the line, or wrote the whole file", async () => {
    const part = await chat([call("edit_file", { path: "users.js", old_text: "size - 1;", new_text: "size;" }), say("Fixed.")]);
    expect(nudges(part.seen)).toHaveLength(1);
    const whole = await chat([call("write_file", { path: "users.js", content: list("users", FIXED) }), say("Fixed.")]);
    expect(nudges(whole.seen)).toHaveLength(1);
  });

  it("is not told when it fixed both", async () => {
    const { seen } = await chat([call("edit_file", { path: "users.js", old_text: BUG, new_text: FIXED }), call("edit_file", { path: "orders.js", old_text: BUG, new_text: FIXED }), say("Fixed both.")]);
    expect(nudges(seen)).toHaveLength(0);
  });

  it("gets the instructions for code", async () => {
    const { seen } = await chat([say("Hello.")]);
    expect(String(seen[0]![0]!.content)).toContain("Fix the cause");
  });
});

describe("an everyday chat", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("has its own instructions, and says whether it can change the shared files", () => {
    const dir = folder({ "notes.md": "Basil: indoors until May." });
    const reading = chatSystemPrompt("plan", dir, false, "Wren", "chat");
    expect(reading).toContain("You are Wren, the owner's personal agent");
    expect(reading).toContain("not change them");
    expect(reading).toContain("notes.md");
    expect(reading).not.toMatch(/engineer|PLAN MODE|Project files/);
    expect(chatSystemPrompt("build", dir, false, "Wren", "chat")).toContain("You can change the shared files");
    expect(chatSystemPrompt("plan", dir, true, "Wren", "code")).toMatch(/engineer[^]*PLAN MODE/);
  });

  /** The names of the tools a chat in this folder is offered. */
  async function offered(dir: string): Promise<string[]> {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "start");
    let names: string[] = [];
    const turn: TurnFn = async (req) => {
      names = (req.tools ?? []).map((t) => t.name);
      return { content: "Until May.", toolCalls: [] };
    };
    const home = mkdtempSync(join(tmpdir(), "annex-chat-home-"));
    const registry = new Registry(normalizeConfig({ providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } }), async () => ["coder"]);
    await registry.refresh();
    const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
    const { id } = await chats.create({ repo: dir });
    await chats.ask(id, "how long does basil stay indoors?");
    return names;
  }

  it("is not given the helper that reads code, but a project kept in the shared folder is", async () => {
    const shared = folder({ "notes.md": "Basil: indoors until May." });
    vi.stubEnv("ANNEX_DROP_DIR", shared);
    const project = join(shared, "shop");
    mkdirSync(project);
    writeFileSync(join(project, "users.js"), list("users"));
    const inProject = await offered(project);
    const inChat = await offered(shared);
    expect(inChat).toEqual(expect.arrayContaining(["read_file", "web_search"]));
    expect(inChat).not.toContain("explore");
    expect(inProject).toContain("explore");
  });
});
