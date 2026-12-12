import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { jailAvailable } from "../src/jail.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { decideSkill, knowledgePrompt, knowledgeTools, listPending, listSkills, proposeSkill, searchChats, readMemory, writeMemory, writeSkill } from "../src/knowledge.js";
import type { TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { nextRun, Scheduler } from "../src/schedules.js";
import { Discord } from "../src/discord.js";
import { SessionStore } from "../src/sessions.js";
import { Telegram } from "../src/telegram.js";

const tmp = () => mkdtempSync(join(tmpdir(), "annex-assist-"));

describe("memory and skills", () => {
  it("keeps notes and skills as files and puts them in the prompt", async () => {
    const home = tmp();
    const remember = knowledgeTools(home, true).find((t) => t.spec.name === "remember");
    await remember!.run({ note: "Prefers short answers" }, {} as never);
    expect(readMemory(home)).toBe("- Prefers short answers\n");
    writeSkill(home, "release-notes", "---\ndescription: Write release notes\n---\nList changes.");
    expect(listSkills(home)).toEqual([{ name: "release-notes", description: "Write release notes" }]);
    expect(knowledgePrompt(home)).toContain("release-notes: Write release notes");
    expect(() => writeSkill(home, "../escape", "x")).toThrow(/lower-case/);
    expect(() => writeMemory(home, "x".repeat(7000))).toThrow(/limited/);
    expect(knowledgeTools(home, false).map((t) => t.spec.name)).toEqual(["search_chats", "propose_skill", "use_skill"]);
  });
});

describe("schedules", () => {
  const from = new Date(2026, 0, 5, 10, 0); // a Monday
  it("works out the next time", () => {
    expect(nextRun({ every: "daily", time: "09:00" }, from)).toEqual(new Date(2026, 0, 6, 9, 0));
    expect(nextRun({ every: "daily", time: "11:00" }, from)).toEqual(new Date(2026, 0, 5, 11, 0));
    expect(nextRun({ every: "weekly", day: 0, time: "09:00" }, from)).toEqual(new Date(2026, 0, 11, 9, 0));
    expect(nextRun({ every: "minutes", minutes: 30 }, from)).toEqual(new Date(2026, 0, 5, 10, 30));
  });

  it("runs what is due once and moves it on", async () => {
    let now = from;
    const ran: string[] = [];
    const s = new Scheduler(tmp(), async (job) => (ran.push(job.name), { chat: "abc" }), () => now);
    expect(() => s.add({ name: "x", prompt: "y", every: "minutes", minutes: 1 })).toThrow(/15/);
    s.add({ name: "tidy", prompt: "look", every: "daily", time: "11:00" });
    await Promise.all(s.tick());
    expect(ran).toEqual([]);
    now = new Date(2026, 0, 8, 12, 0); // three days later: one run, not three
    await Promise.all(s.tick());
    await Promise.all(s.tick());
    expect(ran).toEqual(["tidy"]);
    expect(s.list()[0]).toMatchObject({ lastChat: "abc", next: new Date(2026, 0, 9, 11, 0).toISOString() });
  });
});

describe("telegram", () => {
  it("answers only chats the owner paired", async () => {
    const sent: { chat_id: number; text: string }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sendMessage")) sent.push(JSON.parse(init!.body as string));
      if (String(url).endsWith("/getUpdates")) return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      return new Response(JSON.stringify({ ok: true, result: { username: "mybot" } }));
    }) as typeof fetch;
    const asked: string[] = [];
    const t = new Telegram(tmp(), async (_, q) => (asked.push(q), "the answer"), fakeFetch);
    await expect(t.setToken("nonsense")).rejects.toThrow(/BotFather/);
    await t.setToken(`123456:${"a".repeat(35)}`);
    await t.receive({ chat: { id: 7, type: "private" }, from: { username: "me" }, text: "hello" });
    expect(asked).toEqual([]);
    const code = t.status().waiting[0]!.code;
    expect(sent[0]!.text).toContain(code);
    expect(() => t.approve("000000")).toThrow();
    t.approve(code);
    await t.receive({ chat: { id: 7, type: "private" }, text: "hello" });
    expect(asked).toEqual(["hello"]);
    expect(sent.at(-1)).toEqual({ chat_id: 7, text: "the answer" });
    await t.receive({ chat: { id: 8, type: "group" }, text: "hi" });
    expect(sent.at(-1)!.chat_id).toBe(7);
    t.stop();
  });
});

describe("a scheduled job", () => {
  it("runs read-only on the folder, cannot remember, and keeps its answer as a chat", async () => {
    const seen: string[][] = [];
    const turn: TurnFn = async (req) => (seen.push((req.tools ?? []).map((t) => t.name)), { content: "All fine.", toolCalls: [] });
    const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
    await reg.refresh();
    const home = tmp();
    const folder = tmp();
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null });
    const a = createAssistant(chats, home, () => folder);
    const job = a.scheduler.add({ name: "check", prompt: "look", every: "daily", time: "09:00" });
    await a.scheduler.fire(job.id);
    const done = a.scheduler.list()[0]!;
    expect(done.lastError).toBeUndefined();
    expect((await chats.get(done.lastChat!)).messages.at(-1)).toMatchObject({ role: "assistant", text: "All fine." });
    expect(seen[0]).toContain("read_file");
    expect(seen[0]).not.toContain("remember");
    expect(seen[0]).not.toContain("run_command");
  });
});

describe("a job that may act", () => {
  const UNAME_OUTPUT = /Darwin|Linux|MSYS_NT/;
  const call = (name: string, args: Record<string, unknown>) => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
  const turn: TurnFn = async (req) => {
    const done = req.messages.filter((m) => m.role === "tool").length;
    if (done === 0) return call("write_file", { path: "report.txt", content: "new" });
    if (done === 1) return call("run_command", { command: "uname -s" });
    return { content: String(req.messages.filter((m) => m.role === "tool").at(-1)!.content).slice(0, 200), toolCalls: [] };
  };

  async function run(access: string) {
    const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
    await reg.refresh();
    const home = tmp();
    const folder = tmp();
    writeFileSync(join(folder, "report.txt"), "old");
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null });
    const a = createAssistant(chats, home, () => folder);
    const job = a.scheduler.add({ name: "write", prompt: "go", every: "daily", time: "09:00", access });
    await a.scheduler.fire(job.id);
    const done = a.scheduler.list()[0]!;
    expect(done.lastError).toBeUndefined();
    const answer = (await chats.get(done.lastChat!)).messages.at(-1)!.text;
    return { answer, file: readFileSync(join(folder, "report.txt"), "utf8"), home };
  }

  it("edits and runs without asking at full access, after backing the folder up", async () => {
    const r = await run("full");
    expect(r.file).toBe("new");
    // Unattended commands run only inside the macOS sandbox; elsewhere they are refused.
    if (jailAvailable()) expect(r.answer).toMatch(UNAME_OUTPUT);
    else expect(r.answer).toContain("needs a sandbox");
    const [copy] = readdirSync(join(r.home, "backups"));
    expect(readFileSync(join(r.home, "backups", copy!, "report.txt"), "utf8")).toBe("old");
  });

  it("edits but refuses the unusual command when asked to ask and no phone is paired", async () => {
    const r = await run("ask");
    expect(r.file).toBe("new");
    expect(r.answer).not.toMatch(UNAME_OUTPUT);
  });

  it("changes nothing by default", async () => {
    const r = await run("read");
    expect(r.file).toBe("old");
    expect(existsSync(join(r.home, "backups"))).toBe(false);
  });
});

describe("telegram questions", () => {
  it("takes a yes from a paired phone while a turn is waiting", async () => {
    const sent: string[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sendMessage")) sent.push(JSON.parse(init!.body as string).text);
      if (String(url).endsWith("/getUpdates")) return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      return new Response(JSON.stringify({ ok: true, result: { username: "mybot" } }));
    }) as typeof fetch;
    const t: Telegram = new Telegram(tmp(), async () => String(await t.confirm("Run it?")), fakeFetch);
    await t.setToken(`123456:${"a".repeat(35)}`);
    expect(await t.confirm("nobody paired")).toBe(false);
    await t.receive({ chat: { id: 7 }, text: "hi" });
    t.approve(t.status().waiting[0]!.code);
    const turnDone = t.receive({ chat: { id: 7 }, text: "do it" });
    for (let i = 0; i < 100 && !sent.some((s) => s.includes("Run it?")); i++) await new Promise((r) => setTimeout(r, 5));
    const code = /yes (\d{4})/.exec(sent.find((s) => s.includes("Run it?"))!)![1]!;
    await t.receive({ chat: { id: 7 }, text: `yes ${code}` });
    await turnDone;
    expect(sent.at(-1)).toBe("true");
    t.stop();
  });

  it("puts a network or publish question to the owner's phone only, the first one paired", async () => {
    const sent: { chat: number; text: string }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sendMessage")) {
        const body = JSON.parse(init!.body as string);
        sent.push({ chat: body.chat_id, text: body.text });
      }
      if (String(url).endsWith("/getUpdates")) return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      return new Response(JSON.stringify({ ok: true, result: { username: "mybot" } }));
    }) as typeof fetch;
    const t = new Telegram(tmp(), async () => "", fakeFetch);
    await t.setToken(`123456:${"a".repeat(35)}`);
    expect(await t.confirm("Nobody?", 60_000, { ownerOnly: true })).toBe(false);
    for (const [id, username] of [[7, "ann"], [8, "bob"]] as const) {
      await t.receive({ chat: { id }, from: { username }, text: "hi" });
      t.approve(t.status().waiting[0]!.code);
    }
    expect(t.status().owner).toBe(7);
    let who = "";
    const asked = t.confirm("Publish?", 60_000, { ownerOnly: true, answeredBy: (name) => (who = name) });
    for (let i = 0; i < 100 && !sent.some((s) => s.text.includes("Publish?")); i++) await new Promise((r) => setTimeout(r, 5));
    const question = sent.filter((s) => s.text.includes("Publish?"));
    expect(question.map((s) => s.chat)).toEqual([7]);
    const code = /yes (\d{4})/.exec(question[0]!.text)![1]!;
    await t.receive({ chat: { id: 8 }, text: `yes ${code}` });
    expect(sent.at(-1)).toEqual({ chat: 8, text: "Only the owner's phone can answer this one." });
    await t.receive({ chat: { id: 7 }, text: `no ${code}` });
    expect(await asked).toBe(false);
    expect(who).toBe("ann");
    t.unpair(7);
    expect(t.status().owner).toBe(8);
    t.stop();
  });

  it("names who answered, and once a question is settled elsewhere says so to a late reply", async () => {
    const sent: { chat: number; text: string }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sendMessage")) {
        const body = JSON.parse(init!.body as string);
        sent.push({ chat: body.chat_id, text: body.text });
      }
      if (String(url).endsWith("/getUpdates")) return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      return new Response(JSON.stringify({ ok: true, result: { username: "mybot" } }));
    }) as typeof fetch;
    const t = new Telegram(tmp(), async () => "", fakeFetch);
    await t.setToken(`123456:${"a".repeat(35)}`);
    await t.receive({ chat: { id: 7 }, from: { username: "ann" }, text: "hi" });
    t.approve(t.status().waiting[0]!.code);
    const codeOf = (question: string) => /yes (\d{4})/.exec(sent.find((s) => s.text.includes(question))!.text)![1]!;

    let who = "";
    const first = t.confirm("First?", 60_000, { answeredBy: (name) => (who = name) });
    for (let i = 0; i < 100 && !sent.some((s) => s.text.includes("First?")); i++) await new Promise((r) => setTimeout(r, 5));
    await t.receive({ chat: { id: 7 }, text: `no ${codeOf("First?")}` });
    expect(await first).toBe(false);
    expect(who).toBe("ann");

    const settled = new AbortController();
    const second = t.confirm("Second?", 60_000, { signal: settled.signal });
    for (let i = 0; i < 100 && !sent.some((s) => s.text.includes("Second?")); i++) await new Promise((r) => setTimeout(r, 5));
    settled.abort();
    expect(await second).toBe(false);
    await t.receive({ chat: { id: 7 }, text: `yes ${codeOf("Second?")}` });
    expect(sent.at(-1)).toEqual({ chat: 7, text: "Already answered." });
    t.stop();
  });
});

describe("proposed skills and past chats", () => {
  it("uses a proposed skill only after approval", () => {
    const home = tmp();
    proposeSkill(home, "backup", "When asked to back up\n1. Copy.");
    expect(listSkills(home)).toEqual([]);
    expect(listPending(home)[0]).toMatchObject({ name: "backup", description: "When asked to back up" });
    decideSkill(home, "backup", true);
    expect(listSkills(home).map((s) => s.name)).toEqual(["backup"]);
    proposeSkill(home, "other", "x");
    decideSkill(home, "other", false);
    expect(listPending(home)).toEqual([]);
    expect(() => proposeSkill(home, "../x", "y")).toThrow();
  });

  it("finds what was said in an earlier chat", () => {
    const home = tmp();
    new SessionStore(home).save({ id: "old1", repo: "/r", sandboxPath: "/r", branch: "", base: "", checkpoints: [], mode: "plan", todos: [], title: "Printer", created: new Date().toISOString(), updated: new Date().toISOString(), history: [{ role: "user", content: "The printer address is 10.0.0.9" }] });
    expect(searchChats(home, "printer address")).toContain("10.0.0.9");
    expect(searchChats(home, "printer", "old1")).toBe("");
    expect(searchChats(home, "zebra")).toBe("");
  });
});

describe("discord", () => {
  const fake = (reactor: string) => (async (url: string | URL | Request, init?: RequestInit) => {
    const u = decodeURIComponent(String(url));
    if (init?.method === "PUT") return new Response(null, { status: 204 });
    if (init?.method === "GET") return new Response(JSON.stringify(u.endsWith("✅") ? [{ id: "bot" }, { id: reactor }] : [{ id: "bot" }]));
    return new Response(JSON.stringify({ id: "1" }));
  }) as typeof fetch;
  const token = `${"a".repeat(24)}.abcdef.${"b".repeat(27)}`;

  it("takes a yes only from the owner's own account", async () => {
    const owner = "123456789012345678";
    const mine = new Discord(tmp(), fake(owner), 1);
    expect(await mine.confirm("not set up")).toBe(false);
    await expect(mine.connect("nope", owner)).rejects.toThrow(/token/);
    await mine.connect(token, owner);
    expect(await mine.confirm("Run it?", 200)).toBe(true);
    const stranger = new Discord(tmp(), fake("999999999999999999"), 1);
    await stranger.connect(token, owner);
    expect(await stranger.confirm("Run it?", 30)).toBe(false);
  });

  it("names who answered, and stops watching for reactions once the question is settled elsewhere", async () => {
    const owner = "123456789012345678";
    const calls: string[] = [];
    const quiet = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${decodeURIComponent(String(url))}${init?.body ? ` ${init.body}` : ""}`);
      if (init?.method === "PUT") return new Response(null, { status: 204 });
      if (init?.method === "GET") return new Response(JSON.stringify([{ id: "bot" }]));
      return new Response(JSON.stringify({ id: "1" }));
    }) as typeof fetch;
    const d = new Discord(tmp(), quiet, 1);
    await d.connect(token, owner);
    const settled = new AbortController();
    const asked = d.confirm("Run it?", 60_000, { signal: settled.signal });
    for (let i = 0; i < 200 && !calls.some((c) => c.startsWith("GET") && c.includes("reactions")); i++) await new Promise((r) => setTimeout(r, 5));
    settled.abort();
    expect(await asked).toBe(false);
    const after = calls.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.slice(after).filter((c) => c.startsWith("GET"))).toEqual([]);
    expect(calls.some((c) => c.includes("Already answered."))).toBe(true);
    let who = "";
    const mine = new Discord(tmp(), fake(owner), 1);
    await mine.connect(token, owner);
    expect(await mine.confirm("Run it?", 200, { answeredBy: (name) => (who = name) })).toBe(true);
    expect(who).toBe(owner);
  });
});
