import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { parseVerdict, secondLookOn, setSecondLook } from "../src/second-look.js";

let n = 0;
const call = (name: string, args: unknown): Turn => ({ content: "", toolCalls: [{ id: `c${n++}`, name, arguments: JSON.stringify(args) }] });
const say = (content: string): Turn => ({ content, toolCalls: [] });
const edit = (path: string, old_text: string, new_text: string) => call("edit_file", { path, old_text, new_text });
const PROBLEMS = say('{"verdict":"problems","problems":["b.js:1 bigger() has the same mistake: equal values give false"]}');
const FINE = say('```json\n{"verdict":"done","problems":[]}\n```');

/** A chat whose worker and second look each play their own replies. */
async function chatWith(worker: Turn[], look: (Turn | Error)[], more: { on?: boolean; mode?: "plan" | "build" } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "annex-look-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder });
  git("init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.js"), "export const atLeast = (a, b) => a > b;\n");
  writeFileSync(join(folder, "b.js"), "export const bigger = (a, b) => a > b;\n");
  writeFileSync(join(folder, "notes.md"), "old\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const home = mkdtempSync(join(tmpdir(), "annex-look-home-"));
  if (more.on !== false) setSecondLook(home, true);
  const config = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }], models: { "home/small": { roles: ["worker"], score: 0.3 } } });
  const registry = new Registry(config, async () => ["small"]);
  await registry.refresh();
  const asWorker: TurnRequest[] = [];
  const asLook: TurnRequest[] = [];
  const turn: TurnFn = async (req) => {
    const system = String(req.messages[0]!.content);
    const looking = system.startsWith("You check another agent's") || system.startsWith("Turn this report");
    const [seen, replies] = looking ? [asLook, look] : [asWorker, worker];
    seen.push({ ...req, messages: structuredClone(req.messages) });
    const reply = replies[Math.min(seen.length, replies.length) - 1]!;
    if (reply instanceof Error) throw reply;
    return structuredClone(reply);
  };
  const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sbx"), repos: () => [], resolveRepo: () => folder });
  const { id } = await chats.create({ repo: folder, anyFolder: true, mode: more.mode ?? "build" });
  const events: ChatEvent[] = [];
  await chats.subscribe(id, 0, (_seq, e) => void events.push(e));
  const patch = async () => (await chats.diff(id)).patch;
  const notices = () => events.map((e) => (e.type === "notice" ? e.text : "")).join("\n");
  return { chats, id, asWorker, asLook, patch, events, notices };
}

const FIRST = edit("a.js", "a > b", "a >= b");

describe("a second look", () => {
  it("sends what it found back once, and the agent fixes it", async () => {
    const s = await chatWith([FIRST, say("Fixed atLeast."), edit("b.js", "a > b", "a >= b"), say("Fixed both.")], [call("search_text", { pattern: "a > b" }), PROBLEMS]);
    expect(await s.chats.ask(s.id, "equal values should count, in both helpers")).toBe("Fixed both.");
    expect(await s.patch()).toMatch(/\+export const bigger = \(a, b\) => a >= b/);
    const sent = JSON.stringify(s.asWorker.at(-1)!.messages);
    expect(sent).toContain("bigger() has the same mistake");
    expect(sent).toContain("It can be wrong");
    expect(s.asLook).toHaveLength(2);
    expect(s.notices()).toMatch(/found something to look at:\n- b\.js:1/);
    expect(s.events.some((e) => e.type === "step" && e.call.startsWith("second look: search_text"))).toBe(true);
  });

  it("starts afresh, with the request, the changes and the claim, and can only read", async () => {
    const s = await chatWith([say("Shall I make equal values count?"), FIRST, say("Done and tested.")], [FINE]);
    await s.chats.ask(s.id, "look at a.js, my private aside");
    await s.chats.ask(s.id, "yes, do that");
    expect(s.asLook).toHaveLength(1);
    const { messages, tools } = s.asLook[0]!;
    expect(messages).toHaveLength(2);
    const task = String(messages[1]!.content);
    for (const part of ["yes, do that", "Shall I make equal values count?", "+export const atLeast = (a, b) => a >= b", "Done and tested.", "No check was run"]) expect(task).toContain(part);
    expect(task).not.toContain("private aside");
    expect(tools!.map((t) => t.name).sort()).toEqual(["find_files", "list_files", "read_file", "search_text"]);
    expect(s.asWorker).toHaveLength(3);
  });

  it("looks only at what this request changed", async () => {
    const s = await chatWith([FIRST, say("One."), edit("b.js", "a > b", "a >= b"), say("Two.")], [FINE]);
    await s.chats.ask(s.id, "fix a");
    await s.chats.ask(s.id, "fix b");
    expect(String(s.asLook[1]!.messages[1]!.content)).toContain("b.js");
    expect(String(s.asLook[1]!.messages[1]!.content)).not.toContain("a.js");
  });

  it("is not taken when it is off, when nothing changed, or when only text did", async () => {
    const off = await chatWith([FIRST, say("Done.")], [PROBLEMS], { on: false });
    await off.chats.ask(off.id, "fix a");
    const none = await chatWith([call("read_file", { path: "a.js" }), say("It compares.")], [PROBLEMS]);
    await none.chats.ask(none.id, "what is a.js?");
    const text = await chatWith([edit("notes.md", "old", "new"), say("Done.")], [PROBLEMS]);
    await text.chats.ask(text.id, "update the notes");
    for (const s of [off, none, text]) expect(s.asLook).toEqual([]);
  });

  it("never loses the work when it fails or cannot be understood", async () => {
    const broken = await chatWith([FIRST, say("Done.")], [Object.assign(new Error("refused"), { status: 401 })]);
    expect(await broken.chats.ask(broken.id, "fix a")).toBe("Done.");
    expect(await broken.patch()).toContain("a >= b");
    expect(broken.notices()).toMatch(/could not be done \(refused\)/);
    const vague = await chatWith([FIRST, say("Done.")], [say("Hmm, hard to say."), say("{}")]);
    expect(await vague.chats.ask(vague.id, "fix a")).toBe("Done.");
    expect(vague.asWorker).toHaveLength(2);
    expect(vague.notices()).toMatch(/does not count as a check/);
  });

  it("understands a small model that answers in sentences", async () => {
    const s = await chatWith([FIRST, say("Done."), say("Left it: bigger is meant to be strict.")], [say("b.js still has the bug on line 1."), PROBLEMS]);
    expect(await s.chats.ask(s.id, "fix a")).toMatch(/strict/);
    expect(s.asWorker).toHaveLength(3);
  });

  it("reads verdicts without taking the unreadable for a yes", () => {
    expect(parseVerdict('{"verdict":"done"}')).toEqual({ problems: [] });
    expect(parseVerdict('Sure: {"verdict":"problems","problems":[{"file":"a.js:2","what":"empty list"}]}')).toEqual({ problems: ["a.js:2 empty list"] });
    expect(parseVerdict(JSON.stringify({ verdict: "problems", problems: Array(9).fill("x".repeat(900)) })).problems.map((p) => p.length <= 440)).toEqual(Array(5).fill(true));
    for (const text of ["", "looks good", "{}", '{"verdict":"problems","problems":[]}', '{"verdict":']) expect(parseVerdict(text).unread).toBe(true);
  });

  it("is off until the owner turns it on, and stays as they set it", () => {
    const home = mkdtempSync(join(tmpdir(), "annex-look-set-"));
    expect(secondLookOn(home)).toBe(false);
    setSecondLook(home, true);
    expect(secondLookOn(home)).toBe(true);
    writeFileSync(join(home, "second-look.json"), '{"on":"yes"}');
    expect(secondLookOn(home)).toBe(false);
    expect(readFileSync(join(home, "second-look.json.unreadable"), "utf8")).toContain("yes");
  });
});
