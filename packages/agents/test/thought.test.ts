import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent, Thinking, withoutThoughts, type AgentMessage, type Thought, type Turn, type TurnRequest } from "../src/index.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a model's thinking", () => {
  it("is passed on in whole words, a few times a second", () => {
    const said: string[] = [];
    const t = new Thinking((d) => said.push(d));
    for (const d of ["\n", "First ", "I lo", "ok at", " the tests"]) (t.hear(d), vi.advanceTimersByTime(250));
    t.end();
    expect(said).toEqual(["First ", "I look ", "at the tests"]);
  });

  it("says how long it took, without the time spent on other things", () => {
    const over: Thought[] = [];
    const t = new Thinking(undefined, (thought) => over.push(thought));
    t.hear("");
    vi.advanceTimersByTime(3_000);
    t.hear("One.");
    t.end();
    vi.advanceTimersByTime(60_000);
    t.hear("Two.");
    vi.advanceTimersByTime(2_000);
    t.hear("");
    expect(t.all()).toEqual({ thought: { text: "One.\n\nTwo.", seconds: 5 } });
    expect(over.map((o) => o.seconds)).toEqual([3, 5]);
  });

  it("is nothing when the model only says that it thinks", () => {
    const over = vi.fn();
    const t = new Thinking(over, over);
    t.hear("");
    vi.advanceTimersByTime(3_000);
    expect(t.all()).toEqual({});
    expect(over).not.toHaveBeenCalled();
  });

  it("stops at a length that keeps a chat small", () => {
    const t = new Thinking();
    for (let i = 0; i < 2_000; i++) t.hear("word ".repeat(20));
    expect(t.all().thought!.text.length).toBeLessThan(31_000);
  });

  it("stays with the reply it came before, and no model gets it back", async () => {
    vi.useRealTimers();
    const asked: AgentMessage[][] = [];
    const heard: string[] = [];
    const replies: Turn[] = [{ content: "", toolCalls: [{ id: "a", name: "look", arguments: "{}" }] }, { content: "Done.", toolCalls: [] }];
    const turn = async (req: TurnRequest) => {
      asked.push([...req.messages]);
      req.onThinking?.(`Thought ${asked.length}`);
      const reply = replies.shift()!;
      if (reply.content) req.onText?.(reply.content);
      return reply;
    };
    const look = { spec: { name: "look", description: "", parameters: { type: "object", properties: {} } }, run: async () => (heard.push("step"), { ok: true, output: "seen" }) };
    const history: AgentMessage[] = [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello", thought: { text: "secret plan", seconds: 1 } }];
    const result = await runAgent({ provider: { id: "h", baseUrl: "http://h.test/v1" }, model: "m", task: "go", root: ".", turn, tools: [look], history, onText: (d) => heard.push(d), onThinking: (d) => heard.push(d), onThought: () => heard.push("over") });
    expect(heard.join("|")).toBe("Thought |1|over|step|Thought |2|over|Done.");
    expect(result.messages.filter((m) => m.role === "assistant").map((m) => ("thought" in m ? m.thought?.text : null))).toEqual(["secret plan", "Thought 1", "Thought 2"]);
    expect(JSON.stringify(asked)).not.toMatch(/secret plan|Thought 1|thought/);
    expect(withoutThoughts(result.messages)).toHaveLength(result.messages.length);
  });
});
