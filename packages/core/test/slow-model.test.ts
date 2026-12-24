import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderConfig } from "@agent-platform/registry";
import { chat, chatTurn, QUIET_MS } from "../src/llm.js";

let server: Server | undefined;
afterEach(() => {
  vi.useRealTimers();
  server?.closeAllConnections();
  server?.close();
});

async function modelThat(answers: (res: ServerResponse) => void): Promise<ProviderConfig> {
  server = createServer((_req, res) => answers(res));
  await new Promise<void>((ready) => server!.listen(0, "127.0.0.1", ready));
  return { id: "slow", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } as ProviderConfig;
}
const word = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
const messages = [{ role: "user" as const, content: "hi" }];

describe("a slow model", () => {
  it("is not cut off while it is still writing, however long the reply takes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let reply!: ServerResponse;
    const provider = await modelThat((res) => { reply = res; res.writeHead(200, { "content-type": "text/event-stream" }); res.write(word("one ")); });
    let words = 0;
    const turn = chatTurn({ provider, model: "m", messages, onText: () => { words++; } });
    turn.catch(() => undefined);
    for (let i = 1; i <= 4; i++) {
      await vi.waitUntil(() => words === i, { timeout: 4000 });
      vi.advanceTimersByTime(QUIET_MS * 0.8);
      reply.write(word("more "));
    }
    await vi.waitUntil(() => words === 5, { timeout: 4000 });
    reply.end("data: [DONE]\n\n");
    expect((await turn).content).toBe("one more more more more");
  });

  it("is given up on when nothing comes, and says so plainly", async () => {
    const provider = await modelThat(() => undefined);
    await expect(chatTurn({ provider, model: "m", messages, onText: () => undefined, timeoutMs: 50 })).rejects.toThrow(/nothing came from the model.*busy with other work/);
    await expect(chat({ provider, model: "m", messages, timeoutMs: 50 })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("stops at once when the owner stops it", async () => {
    const provider = await modelThat(() => undefined);
    const owner = new AbortController();
    const turn = chatTurn({ provider, model: "m", messages, signal: owner.signal, onText: () => undefined });
    setTimeout(() => owner.abort(), 30);
    await expect(turn).rejects.toMatchObject({ name: "AbortError" });
  });
});
