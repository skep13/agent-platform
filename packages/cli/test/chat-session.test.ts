import { describe, expect, it } from "vitest";
import { chatSession } from "../src/chatsession.js";
import type { Client } from "../src/client.js";
import type { ChatEvent, ChatSummary } from "../src/types.js";

const at = "2026-12-19T10:00:00.000Z";

function fakeClient(repo: string, events: ChatEvent[] = []) {
  const calls: string[] = [];
  const chat = (id: string): ChatSummary => ({ id, title: "Chat", repo, branch: "", model: "home/coder", mode: "build", status: "idle", updated: at, created: at, todos: [] });
  let streams = 0;
  const client = {
    chats: async () => [chat("earlier")],
    createChat: async () => (calls.push("create"), chat("fresh")),
    chat: async (id: string) => ({ chat: chat(id), messages: [], since: 0 }),
    agentName: async () => "Wren",
    chatSend: async (_id: string, text: string) => void calls.push(`send ${text}`),
    chatAnswer: async (_id: string, approval: string, decision: string) => void calls.push(`answer ${approval} ${decision}`),
    chatAction: async (_id: string, action: string) => void calls.push(action),
    chatEvents: async function* () {
      if (streams++ > 0) for (const [seq, event] of events.entries()) yield { seq: seq + 1, event };
    },
  };
  return { client: client as unknown as Client, calls };
}

describe("--continue on Windows, where one folder is written in several ways", () => {
  const continues = async (repo: string, folder: string) => {
    const { client, calls } = fakeClient(repo);
    await chatSession(client, { resume: "latest", plan: false, folder }, () => undefined, { ask: async () => null, write: () => undefined });
    return !calls.includes("create");
  };

  it.each([
    ["in another letter case", "C:\\Work\\App", "c:\\work\\app"],
    ["with the other slashes", "C:/Work/App", "C:\\Work\\App"],
    ["in another case, with the other slashes, from a folder inside", "C:/Work/App", "c:\\work\\APP\\src"],
    ["on a network share", "\\\\server\\share\\App", "\\\\SERVER\\share\\app\\src"],
  ])("finds the chat of a folder written %s", async (_how, repo, folder) => {
    expect(await continues(repo, folder)).toBe(true);
  });

  it.each([
    ["a folder beside it whose name starts the same", "C:/Work/App", "c:\\work\\apple"],
    ["another letter case where that is another folder", "/work/App", "/work/app"],
  ])("does not take %s for the same one", async (_what, repo, folder) => {
    expect(await continues(repo, folder)).toBe(false);
  });
});

describe("an approval question in a chat", () => {
  const approval: ChatEvent = { type: "approval", id: "ab12", command: "uname -s", reason: "not on the allowed list" };
  const done: ChatEvent = { type: "done", summary: "", stopReason: "stopped" };

  async function answering(answer: (turn: AbortController) => string | null) {
    const { client, calls } = fakeClient("/work/app", [approval, done]);
    const turn = new AbortController();
    const lines = ["go"];
    const signals: (AbortSignal | undefined)[] = [];
    await chatSession(client, { plan: false }, () => undefined, {
      ask: async (question, signal) => (question === "you> " ? (lines.shift() ?? null) : (signals.push(signal), answer(turn))),
      turnSignal: () => turn.signal,
      write: () => undefined,
    });
    return { calls, turn, signals };
  }

  it("is given up with the turn: Ctrl-C stops the agent and answers nothing", async () => {
    const r = await answering((turn) => (turn.abort(), null));
    expect(r.signals).toEqual([r.turn.signal]);
    expect(r.calls).toEqual(["create", "send go", "stop"]);
  });

  it("sends the answer when the turn goes on, and a no when the input ended", async () => {
    expect((await answering(() => "y")).calls).toContain("answer ab12 once");
    expect((await answering(() => null)).calls).toContain("answer ab12 deny");
  });
});
