import { afterEach, describe, expect, it, vi } from "vitest";
import { chatTurn, type Turn } from "../src/llm.js";
import { ThinkingSeen } from "../src/thinking.js";

const provider = { id: "local", baseUrl: "http://127.0.0.1:1/v1" };
const asked = { provider, model: "m", messages: [{ role: "user" as const, content: "x" }] };
afterEach(() => void vi.unstubAllGlobals());

describe("whether a model thinks", () => {
  async function streamed(...deltas: object[]): Promise<Turn> {
    const events = deltas.map((delta) => ({ choices: [{ delta }] }));
    vi.stubGlobal("fetch", async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n"));
    return chatTurn({ ...asked, onText: () => undefined });
  }
  async function whole(message: object, usage?: object): Promise<Turn> {
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message }], ...(usage ? { usage } : {}) }));
    return chatTurn(asked);
  }

  it("is read from the reply, in any of the ways servers say it", async () => {
    expect((await streamed({ reasoning_content: "Hm" }, { content: "Hi" })).thought).toBe(true);
    expect((await streamed({ reasoning: "Hm" }, { content: "Hi" })).thought).toBe(true);
    expect((await streamed({ content: "<thi" }, { content: "nk>Hm</think>Hi" })).thought).toBe(true);
    expect((await whole({ content: "Hi", reasoning_content: "Hm" })).thought).toBe(true);
    expect((await whole({ content: "Hm</think>Hi" })).thought).toBe(true);
    expect((await whole({ content: "Hi" }, { completion_tokens_details: { reasoning_tokens: 9 } })).thought).toBe(true);
  });

  it("is not claimed for a plain reply or an empty block, and the reasoning isn't in the answer", async () => {
    expect((await streamed({ content: "Hi" })).thought).toBeUndefined();
    expect((await streamed({ content: "<think>\n\n</think>\n\nHi" })).thought).toBeUndefined();
    expect((await whole({ content: "Hi", reasoning_content: "" }, { completion_tokens_details: { reasoning_tokens: 0 } })).thought).toBeUndefined();
    expect((await streamed({ reasoning_content: "Hm" }, { content: "Hi" })).content).toBe("Hi");
  });

  it("is passed on as it arrives, from either field and from think tags cut in two", async () => {
    const heard = async (...deltas: object[]) => {
      vi.stubGlobal("fetch", async () => new Response(deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join("") + "data: [DONE]\n\n"));
      const said: string[] = [];
      await chatTurn({ ...asked, onText: (d) => said.push(d), onThinking: (d) => said.push(`(${d})`) });
      return said.join("");
    };
    expect(await heard({ reasoning_content: "Hm" }, { reasoning_content: " ok" }, { content: "Hi" })).toBe("(Hm)( ok)Hi");
    expect(await heard({ reasoning: "Hm", reasoning_content: null }, { content: "Hi" })).toBe("(Hm)Hi");
    expect((await heard({ content: "<thi" }, { content: "nk>Hm</th" }, { content: "ink>Hi" })).replaceAll("()", "")).toBe("(Hm)Hi");
  });

  it("goes by the last few replies of each model", async () => {
    const seen = new ThinkingSeen();
    let thought = true;
    const turn = seen.watch(async () => ({ content: "Hi", toolCalls: [], ...(thought ? { thought } : {}) }));
    expect(seen.of("local/m")).toBeUndefined();
    await turn(asked);
    thought = false;
    await turn(asked);
    expect(seen.of("local/m")).toBe(true);
    for (let i = 0; i < 4; i++) await turn(asked);
    expect(seen.of("local/m")).toBe(false);
    expect(seen.of("local/other")).toBeUndefined();
  });
});
