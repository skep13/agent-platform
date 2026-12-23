import { describe, expect, it } from "vitest";
import { chatSession } from "../src/chatsession.js";
import { RequestError } from "../src/errors.js";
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

describe("typing while the agent works", () => {
  const user = (text: string): ChatEvent => ({ type: "user", text, attached: [] });
  const done = (summary: string): ChatEvent => ({ type: "done", summary, stopReason: "finished" });

  /** A core whose events come one by one, and a person who types `lines` once the agent has said "working". */
  async function working(lines: string[], after: ChatEvent[], refuse?: (text: string) => Error | undefined) {
    const { client, calls } = fakeClient("/work/app");
    const printed: string[] = [];
    const prompts = ["go"];
    let take: ((line: string) => void) | undefined;
    let streams = 0;
    Object.assign(client, {
      chatSend: async (_id: string, text: string, during?: boolean) => {
        const error = during ? refuse?.(text) : undefined;
        if (error) throw error;
        calls.push(`${during ? "during" : "send"} ${text}`);
      },
      chatEvents: async function* () {
        if (streams++ === 0) return;
        if (streams > 2) return void (yield { seq: 99, event: done("later") });
        yield { seq: 1, event: user("go") };
        for (const l of lines) take?.(l);
        await new Promise((r) => setImmediate(r));
        for (const [i, event] of after.entries()) yield { seq: 2 + i, event };
      },
    });
    await chatSession(client, { plan: false }, (t) => printed.push(t), {
      ask: async () => prompts.shift() ?? null,
      typed: { next: () => undefined, listen: (fn) => ((take = fn), () => (take = undefined)) },
      write: () => undefined,
    });
    return { calls, printed: printed.join("\n") };
  }

  it("sends it to the agent at work, and keeps commands for afterwards", async () => {
    const r = await working(["also the readme", "/diff"], [user("also the readme"), done("both done")]);
    expect(r.calls.slice(1, 4)).toEqual(["send go", "during also the readme", "diff"]);
    expect(r.printed).toContain("it reads that before its next step");
    expect(r.printed).toContain("/diff runs when it has finished");
  });

  it("goes on showing answers when the message started the agent again", async () => {
    const r = await working(["one more"], [done("first answer"), user("one more"), done("second answer")]);
    expect(r.printed).toContain("first answer");
    expect(r.printed).toContain("second answer");
  });

  it("sends a message that came too late as the next one, and loses none", async () => {
    const r = await working(["too late"], [done("finished")], () => new RequestError("still working", 409));
    expect(r.calls.filter((c) => c.startsWith("send"))).toEqual(["send go", "send too late"]);
  });

  it("stops on /stop at once", async () => {
    expect((await working(["/stop"], [done("")])).calls.slice(1, 3)).toEqual(["send go", "stop"]);
  });
});
