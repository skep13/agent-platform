import { describe, expect, it } from "vitest";
import { viewOf } from "../src/chat-service.js";
import type { AgentMessage } from "../src/llm.js";

const call = (id: string, name: string, args: string): AgentMessage[] => [
  { role: "assistant", content: null, toolCalls: [{ id, name, arguments: args }] },
  { role: "tool", toolCallId: id, content: "ok" },
];
const lineOf = (name: string, args: string) => viewOf(call("c1", name, args))[0];

describe("the steps of a chat that was opened again", () => {
  it("read as they did live, not as raw arguments", () => {
    expect(lineOf("read_file", '{"path":"src/queue.ts"}')).toEqual({ role: "tool", text: "read_file src/queue.ts", output: "ok" });
    expect(lineOf("read_file", '{"file_path":"src/queue.ts"}')?.text).toBe("read_file src/queue.ts");
    expect(lineOf("write_file", JSON.stringify({ content: "a\nsecret".repeat(100), path: "a.txt" }))?.text).toBe("write_file a.txt");
    expect(lineOf("run_command", '{"command":"npm  test\\n--run"}')?.text).toBe("run_command npm test --run");
  });

  it("have the thinking before the reply it led to", () => {
    const thought = { text: "Look first.", seconds: 4 };
    const history: AgentMessage[] = [{ role: "assistant", content: "Reading.", toolCalls: [{ id: "c", name: "read_file", arguments: '{"path":"a"}' }], thought }, { role: "assistant", content: "Done.", thought }];
    expect(viewOf(history).map((v) => `${v.role}: ${v.text}`)).toEqual(["thinking: Look first.", "assistant: Reading.", "tool: read_file a", "thinking: Look first.", "assistant: Done."]);
    expect(viewOf(history)[0]!.seconds).toBe(4);
  });

  it("show the name alone when the arguments cannot be read", () => {
    for (const args of ["", "{}", '{"path":', "[1]", '{"depth":2}']) expect(lineOf("list_files", args)?.text).toBe("list_files");
  });
});
