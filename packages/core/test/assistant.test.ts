import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { knowledgePrompt, knowledgeTools, listSkills, readMemory, writeMemory, writeSkill } from "../src/knowledge.js";
import type { TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { nextRun, Scheduler } from "../src/schedules.js";
import { Telegram } from "../src/telegram.js";

const tmp = () => mkdtempSync(join(tmpdir(), "tether-assist-"));

describe("memory and skills", () => {
  it("keeps notes and skills as files and puts them in the prompt", async () => {
    const home = tmp();
    expect(knowledgePrompt(home)).toBe("");
    const [remember] = knowledgeTools(home, true);
    await remember!.run({ note: "Prefers short answers" }, {} as never);
    expect(readMemory(home)).toBe("- Prefers short answers\n");
    writeSkill(home, "release-notes", "---\ndescription: Write release notes\n---\nList changes.");
    expect(listSkills(home)).toEqual([{ name: "release-notes", description: "Write release notes" }]);
    expect(knowledgePrompt(home)).toContain("release-notes: Write release notes");
    expect(() => writeSkill(home, "../escape", "x")).toThrow(/lower-case/);
    expect(() => writeMemory(home, "x".repeat(7000))).toThrow(/limited/);
    expect(knowledgeTools(home, false).map((t) => t.spec.name)).toEqual(["use_skill"]);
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
