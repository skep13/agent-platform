import { describe, expect, it } from "vitest";
import { compactMessages, HIDDEN_SECRET, OTHER_WORK_LEFT_OUT, outgoingMessages, type AgentMessage } from "../src/index.js";

const SECRET = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
const history: AgentMessage[] = [
  { role: "system", content: "rules", notes: { text: "private note", level: "no-training" } },
  { role: "assistant", content: null, toolCalls: [{ id: "1", name: "search_chats", arguments: "{}" }] },
  { role: "tool", toolCallId: "1", content: "another chat" },
  { role: "user", content: `key ${SECRET}` },
];

describe("what leaves the machine", () => {
  it("is everything for a local model", () => {
    const sent = outgoingMessages({ data: "local-only" }, "local-only", history);
    expect(sent[0]!.content).toBe("rules\n\nprivate note");
    expect(sent[2]!.content).toBe("another chat");
    expect(sent[3]!.content).toBe(`key ${SECRET}`);
  });

  it("has no secret, no note above its level, and no other work when the job is stricter than the model", () => {
    const sent = outgoingMessages({ data: "allow" }, "local-only", history);
    expect(sent[0]).toEqual({ role: "system", content: "rules" });
    expect(sent[2]!.content).toBe(OTHER_WORK_LEFT_OUT);
    expect(sent[3]!.content).toBe(`key ${HIDDEN_SECRET}`);
  });

  it("keeps other work out of a summary", async () => {
    let told = "";
    await compactMessages([...history, { role: "user", content: "next" }], async (text) => ((told = text), "summary"), 1);
    expect(told).toContain(OTHER_WORK_LEFT_OUT);
    expect(told).not.toContain("another chat");
  });
});
