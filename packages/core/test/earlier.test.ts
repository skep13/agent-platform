import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { SUMMARY_PREFIX } from "../src/context.js";
import { normalizeConfig } from "../src/config.js";
import { addEarlier, wholeChat } from "../src/earlier.js";
import { HARNESS_MARK } from "../src/agent.js";
import type { AgentMessage, TurnFn, TurnRequest } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { SessionStore } from "../src/sessions.js";

const user = (content: string): AgentMessage => ({ role: "user", content });

describe("what a summary took the place of", () => {
  it("is kept without pictures, harness notes, long output or older summaries", () => {
    const first = addEarlier([], [user("one"), { role: "user", content: "look", images: [{ data: "AAAA", mimeType: "image/png" }] } as never, user(`${HARNESS_MARK} go on`)]);
    expect(first).toEqual([user("one"), user("look")]);
    const next = addEarlier(first, [
      user(`${SUMMARY_PREFIX}retold`),
      { role: "assistant", content: null, toolCalls: [{ id: "c", name: "write_file", arguments: JSON.stringify({ path: "a.txt", content: "x".repeat(5_000) }) }] },
      { role: "tool", toolCallId: "c", content: "y".repeat(5_000) },
    ]);
    expect(JSON.stringify(next)).not.toContain("retold");
    expect(JSON.stringify(next).length).toBeLessThan(2_500);
    expect(JSON.stringify(next)).toContain("a.txt");
  });

  it("keeps a summary from before this existed: it is all there is of that part", () => {
    expect(addEarlier([], [user(`${SUMMARY_PREFIX}retold`), user("two")])).toHaveLength(2);
  });

  it("drops the oldest first, and never starts with half of a tool call", () => {
    const big: AgentMessage[] = Array.from({ length: 400 }, (_, i): AgentMessage[] => [
      { role: "assistant", content: `step ${i} ${"z".repeat(900)}`, toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: `c${i}`, content: "r".repeat(900) },
    ]).flat();
    const kept = addEarlier([], big);
    expect(kept.length).toBeLessThan(big.length);
    expect(kept[0]!.role).toBe("assistant");
    expect(kept.at(-1)).toEqual(big.at(-1));
  });

  it("shows a chat with nothing summarised as it is", () => {
    const history = [user(`${SUMMARY_PREFIX}retold`), user("two")];
    expect(wholeChat({ history })).toBe(history);
    expect(wholeChat({ history, earlier: [user("one")] })).toEqual([user("one"), user("two")]);
  });
});

describe("a long chat", () => {
  async function longChat(reply: (n: number, req: TurnRequest) => ReturnType<TurnFn>) {
    const folder = mkdtempSync(join(tmpdir(), "annex-earlier-repo-"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder });
    git("init", "-q", "-b", "main");
    writeFileSync(join(folder, "a.txt"), "a\n");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    const home = mkdtempSync(join(tmpdir(), "annex-earlier-home-"));
    const config = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }], models: { "home/small": { roles: ["worker"], score: 0.3 } } });
    const registry = new Registry(config, async () => ["small"]);
    await registry.refresh();
    let n = 0;
    const seen: TurnRequest[] = [];
    const turn: TurnFn = async (req) => {
      if (String(req.messages[0]!.content).startsWith("Summarise")) return { content: "SHORT-VERSION", toolCalls: [] };
      seen.push(req);
      return reply(++n, req);
    };
    const make = () => new ChatService({ registry, turn, home, sandboxDir: join(home, "sbx"), repos: () => [], resolveRepo: () => folder });
    const chats = make();
    const { id } = await chats.create({ repo: folder, anyFolder: true });
    return { chats, make, id, home, seen };
  }

  it("can still be read from its first message, while the model works on from the summary", async () => {
    const s = await longChat(async (n) => ({ content: `answer ${n}`, toolCalls: [] }));
    for (let i = 1; i <= 6; i++) await s.chats.ask(s.id, `question ${i}`);
    expect(await s.chats.compact(s.id)).not.toBeNull();
    await s.chats.ask(s.id, "question 7");
    expect(JSON.stringify(s.seen.at(-1)!.messages)).toContain("SHORT-VERSION");
    expect(JSON.stringify(s.seen.at(-1)!.messages)).not.toContain("question 1");
    for (const service of [s.chats, s.make()]) {
      const shown = (await service.get(s.id)).messages.map((m) => m.text);
      expect(shown).toEqual([1, 2, 3, 4, 5, 6, 7].flatMap((i) => [`question ${i}`, `answer ${i}`]));
    }
  });

  it("keeps the messages once when it is summarised twice", async () => {
    const s = await longChat(async (n) => ({ content: `answer ${n}`, toolCalls: [] }));
    for (let i = 1; i <= 5; i++) await s.chats.ask(s.id, `question ${i}`);
    await s.chats.compact(s.id);
    for (let i = 6; i <= 9; i++) await s.chats.ask(s.id, `question ${i}`);
    await s.chats.compact(s.id);
    const shown = (await s.chats.get(s.id)).messages.map((m) => m.text);
    expect(shown).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((i) => [`question ${i}`, `answer ${i}`]));
  });

  it("keeps what is summarised in the middle of one long request", async () => {
    const s = await longChat(async (n) => (n <= 12 ? { content: `looking ${n} ${"w".repeat(6_000)}`, toolCalls: [{ id: `c${n}`, name: "read_file", arguments: `{"path":"a.txt","from":${n}}` }] } : { content: "all done", toolCalls: [] }));
    await s.chats.ask(s.id, "the first request");
    const saved = new SessionStore(s.home).load(s.id)!;
    expect(saved.earlier?.[0]).toEqual(user("the first request"));
    expect((await s.chats.get(s.id)).messages.filter((m) => m.text === "the first request")).toHaveLength(1);
  });

  it("is gone when the owner clears it", async () => {
    const s = await longChat(async (n) => ({ content: `answer ${n}`, toolCalls: [] }));
    for (let i = 1; i <= 5; i++) await s.chats.ask(s.id, `question ${i}`);
    await s.chats.compact(s.id);
    await s.chats.clear(s.id);
    expect((await s.chats.get(s.id)).messages).toEqual([]);
    await s.chats.ask(s.id, "fresh");
    expect(new SessionStore(s.home).load(s.id)!.earlier).toBeUndefined();
  });
});
