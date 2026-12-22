import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderAdapter } from "../../core/src/adapters.js";
import { adapter, type AgentMessage, type Turn, type TurnRequest } from "../src/index.js";

const FAKE_KEY = "sk-ant-fake-test-key";
const MODEL = "claude-test";

interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown> | null;
}

type Reply = (res: ServerResponse, req: SeenRequest) => void;

const seen: SeenRequest[] = [];
const replies: Reply[] = [];
let server: Server;
let provider: { id: string; kind: "anthropic"; baseUrl: string };

function json(status: number, body: unknown): Reply {
  return (res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

function message(content: unknown[], stopReason = "end_turn"): Record<string, unknown> {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function sse(events: Record<string, unknown>[]): Reply {
  return (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
}

function stall(firstEvents: Record<string, unknown>[] = []): Reply {
  return (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of firstEvents) res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
  };
}

function rateLimited(retryAfterMs: number): Reply {
  return (res) => {
    res.writeHead(429, { "content-type": "application/json", "retry-after-ms": String(retryAfterMs) });
    res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }));
  };
}

function everythingAbout(error: unknown): string {
  const e = error as Error & { cause?: unknown };
  return [e.message, e.stack, String(e.cause), JSON.stringify(e.cause ?? null), JSON.stringify(Object.entries(e))].join("\n");
}

const SHORT_TIMEOUT_MS = 200;
const WELL_INSIDE_TEST_LIMIT_MS = 2000;

function keyHeaders(req: SeenRequest): string {
  return `${String(req.headers["x-api-key"] ?? "")} ${String(req.headers.authorization ?? "")}`;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const request: SeenRequest = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
      seen.push(request);
      const reply = replies.shift();
      if (!reply) return json(500, { type: "error", error: { type: "api_error", message: "no reply queued" } })(res, request);
      reply(res, request);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  provider = { id: "claude", kind: "anthropic", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});

afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  seen.length = 0;
  replies.length = 0;
});

describe("the adapter contract", () => {
  it("matches what the core expects of an adapter", () => {
    const checked: ProviderAdapter = adapter;
    expect(typeof checked.chat).toBe("function");
  });
});

describe("chat", () => {
  it("sends system text apart, caches the request, sends no temperature and returns the text", async () => {
    replies.push(json(200, message([{ type: "text", text: "Hello " }, { type: "text", text: "there." }])));
    const reply = await adapter.chat(
      {
        provider,
        model: MODEL,
        temperature: 0.3,
        messages: [
          { role: "system", content: "Be brief." },
          { role: "system", content: "Answer in English." },
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello." },
          { role: "user", content: "How are you?" },
        ],
      },
      { apiKey: FAKE_KEY },
    );
    expect(reply).toBe("Hello there.");
    const [request] = seen;
    expect(request!.method).toBe("POST");
    expect(request!.url).toBe("/v1/messages");
    expect(keyHeaders(request!)).toContain(FAKE_KEY);
    expect(request!.body).toMatchObject({
      model: MODEL,
      max_tokens: 2048,
      system: "Be brief.\n\nAnswer in English.",
      cache_control: { type: "ephemeral" },
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello." },
        { role: "user", content: "How are you?" },
      ],
    });
    expect(request!.body).not.toHaveProperty("temperature");
  });

  it("sends a user message's images as base64 image blocks before its text", async () => {
    replies.push(json(200, message([{ type: "text", text: "A cat." }])));
    await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "What is this?", images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }] }] }, { apiKey: FAKE_KEY });
    expect(seen[0]!.body!.messages).toEqual([
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }, { type: "text", text: "What is this?" }] },
    ]);
  });

  it("refuses an image type Anthropic does not take, sending nothing", async () => {
    const failed = adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x", images: [{ mediaType: "image/svg+xml", base64: "PHN2Zz4=" }] }] }, { apiKey: FAKE_KEY });
    await expect(failed).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it("asks for one JSON object in the system text when json is set", async () => {
    replies.push(json(200, message([{ type: "text", text: '{"skill":"code"}' }])));
    await adapter.chat({ provider, model: MODEL, json: true, maxTokens: 200, messages: [{ role: "user", content: "route this" }] }, { apiKey: FAKE_KEY });
    expect(String(seen[0]!.body!.system)).toMatch(/one JSON object/);
    expect(seen[0]!.body!.max_tokens).toBe(200);
  });

  it("reports a refusal instead of returning an empty reply", async () => {
    replies.push(json(200, message([], "refusal")));
    await expect(adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY })).rejects.toThrow(/claude\/claude-test: the model refused/);
  });

  it("names the provider, model and status on an HTTP error and never shows the key", async () => {
    replies.push(json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    const failure = adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY });
    await expect(failure).rejects.toThrow(/claude\/claude-test: HTTP 401/);
    await expect(failure).rejects.not.toThrow(FAKE_KEY);
  });
});

describe("turns with tools", () => {
  it("translates tools, tool calls and tool results, and reads tool calls back", async () => {
    replies.push(json(200, message([{ type: "text", text: "Reading it." }, { type: "tool_use", id: "toolu_2", name: "read_file", input: { path: "b.ts" } }], "tool_use")));
    const turn = await adapter.turn(
      {
        provider,
        model: MODEL,
        tools: [{ name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } }],
        messages: [
          { role: "system", content: "You edit code." },
          { role: "user", content: "Look at a.ts and c.ts" },
          {
            role: "assistant",
            content: "Looking.",
            toolCalls: [
              { id: "toolu_1", name: "read_file", arguments: '{"path":"a.ts"}' },
              { id: "toolu_3", name: "read_file", arguments: "not json" },
            ],
          },
          { role: "tool", toolCallId: "toolu_1", content: "export const a = 1;" },
          { role: "tool", toolCallId: "toolu_3", content: "export const c = 3;" },
        ],
      },
      { apiKey: FAKE_KEY },
    );
    expect(turn).toEqual({ content: "Reading it.", toolCalls: [{ id: "toolu_2", name: "read_file", arguments: '{"path":"b.ts"}' }], usage: { inputTokens: 10, outputTokens: 5 } });
    const body = seen[0]!.body!;
    expect(body.max_tokens).toBe(4096);
    expect(body.system).toBe("You edit code.");
    expect(body.tools).toEqual([{ name: "read_file", description: "Read a file", input_schema: { type: "object", properties: { path: { type: "string" } } } }]);
    expect(body.messages).toEqual([
      { role: "user", content: "Look at a.ts and c.ts" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.ts" } },
          { type: "tool_use", id: "toolu_3", name: "read_file", input: { arguments: "not json" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: "export const a = 1;" },
          { type: "tool_result", tool_use_id: "toolu_3", content: "export const c = 3;" },
        ],
      },
    ]);
  });

  it("streams text to onText and still returns the whole turn", async () => {
    replies.push(
      sse([
        { type: "message_start", message: message([], null as unknown as string) },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me " } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "check." } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_9", name: "list_files", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"dir":' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"src"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 12 } },
        { type: "message_stop" },
      ]),
    );
    const pieces: string[] = [];
    const turn = await adapter.turn({ provider, model: MODEL, messages: [{ role: "user", content: "list src" }], onText: (d) => pieces.push(d) }, { apiKey: FAKE_KEY });
    expect(pieces.join("")).toBe("Let me check.");
    expect(turn).toEqual({ content: "Let me check.", toolCalls: [{ id: "toolu_9", name: "list_files", arguments: '{"dir":"src"}' }], usage: { inputTokens: 10, outputTokens: 12 } });
    expect(seen[0]!.body!.stream).toBe(true);
  });

  it("reports a refusal that arrives at the end of a stream", async () => {
    replies.push(
      sse([
        { type: "message_start", message: message([], null as unknown as string) },
        { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 0 } },
        { type: "message_stop" },
      ]),
    );
    await expect(adapter.turn({ provider, model: MODEL, messages: [{ role: "user", content: "x" }], onText: () => {} }, { apiKey: FAKE_KEY })).rejects.toThrow(/refused/);
  });
});

describe("listing models", () => {
  it("follows the pages and returns every model id", async () => {
    replies.push(json(200, { data: [{ id: "claude-a", type: "model" }], has_more: true, first_id: "claude-a", last_id: "claude-a" }));
    replies.push(json(200, { data: [{ id: "claude-b", type: "model" }], has_more: false, first_id: "claude-b", last_id: "claude-b" }));
    expect(await adapter.listModels(provider, { apiKey: FAKE_KEY }, 5000)).toEqual(["claude-a", "claude-b"]);
    expect(seen.map((r) => r.url.split("?")[0])).toEqual(["/v1/models", "/v1/models"]);
    expect(seen[1]!.url).toContain("after_id=claude-a");
    expect(keyHeaders(seen[0]!)).toContain(FAKE_KEY);
  });
});

describe("review round 1", () => {
  it("never puts the key into an error, even when the server echoes it back", async () => {
    replies.push((res, req) => json(401, { type: "error", error: { type: "authentication_error", message: `bad credential ${keyHeaders(req)}` } })(res, req));
    const error = await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/claude\/claude-test: HTTP 401/);
    expect(everythingAbout(error)).not.toContain(FAKE_KEY);
  });

  it("keeps the configured key when ANTHROPIC_CUSTOM_HEADERS names other credentials", async () => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "Authorization: Bearer other-token\nX-Api-Key: other-key");
    replies.push(json(200, message([{ type: "text", text: "ok" }])));
    await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY });
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(seen[0]!.headers["x-api-key"]).toBeUndefined();
  });

  it("refuses a tool call that was cut off at max_tokens in a stream", async () => {
    replies.push(
      sse([
        { type: "message_start", message: message([], null as unknown as string) },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "write_file", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"config.json","content":"tru' } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "max_tokens", stop_sequence: null }, usage: { output_tokens: 4096 } },
        { type: "message_stop" },
      ]),
    );
    await expect(adapter.turn({ provider, model: MODEL, messages: [{ role: "user", content: "x" }], onText: () => {} }, { apiKey: FAKE_KEY })).rejects.toThrow(/max_tokens.*tool call/);
  });

  it("refuses a tool call that was cut off at max_tokens without streaming", async () => {
    replies.push(json(200, message([{ type: "tool_use", id: "toolu_1", name: "write_file", input: { path: "a" } }], "max_tokens")));
    await expect(adapter.turn({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY })).rejects.toThrow(/max_tokens.*tool call/);
  });

  it("gives up on a stalled stream when timeoutMs runs out", async () => {
    replies.push(stall([{ type: "message_start", message: message([], null as unknown as string) }]));
    const started = Date.now();
    await expect(adapter.turn({ provider, model: MODEL, timeoutMs: SHORT_TIMEOUT_MS, messages: [{ role: "user", content: "x" }], onText: () => {} }, { apiKey: FAKE_KEY })).rejects.toThrow(
      new RegExp(`no reply within ${SHORT_TIMEOUT_MS} ms`),
    );
    expect(Date.now() - started).toBeLessThan(WELL_INSIDE_TEST_LIMIT_MS);
  });

  it("does not wait out a retry delay longer than timeoutMs", async () => {
    replies.push(rateLimited(3000));
    const started = Date.now();
    await expect(adapter.chat({ provider, model: MODEL, timeoutMs: SHORT_TIMEOUT_MS, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY })).rejects.toThrow(/no reply within/);
    expect(Date.now() - started).toBeLessThan(WELL_INSIDE_TEST_LIMIT_MS);
  });

  it("gives up on a stalled model list when its timeout runs out", async () => {
    replies.push(() => {});
    const started = Date.now();
    await expect(adapter.listModels(provider, { apiKey: FAKE_KEY }, SHORT_TIMEOUT_MS)).rejects.toThrow(/no reply within/);
    expect(Date.now() - started).toBeLessThan(WELL_INSIDE_TEST_LIMIT_MS);
  });
});

const LONG_KEY = `sk-ant-api03-${"a1B2c3D4e5".repeat(9)}`;
const LONG_TOKEN = `tok_${"Z9y8X7w6V5".repeat(8)}`;
const NO_PROFILES = () => mkdtempSync(join(tmpdir(), "annex-anthropic-empty-config-"));

function federationConfig(baseUrl: string): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-anthropic-federation-"));
  mkdirSync(join(dir, "configs"));
  writeFileSync(join(dir, "identity.txt"), "synthetic-identity", { mode: 0o600 });
  writeFileSync(
    join(dir, "configs", "default.json"),
    JSON.stringify({
      organization_id: "synthetic-org",
      base_url: baseUrl,
      authentication: { type: "oidc_federation", federation_rule_id: "synthetic-rule", identity_token: { source: "file", path: join(dir, "identity.txt") } },
    }),
  );
  return dir;
}

describe("review round 2", () => {
  it("hides a key that comes back cut short", async () => {
    replies.push(json(401, { type: "error", error: { type: "authentication_error", message: `invalid key ${LONG_KEY.slice(0, -4)}****` } }));
    const error = await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: LONG_KEY }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/HTTP 401/);
    expect(everythingAbout(error)).not.toContain(LONG_KEY.slice(0, 24));
  });

  it("hides a token the SDK found by itself when the core passed no key", async () => {
    vi.stubEnv("ANTHROPIC_CONFIG_DIR", NO_PROFILES());
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", `Authorization: Bearer ${LONG_TOKEN}`);
    replies.push((res, req) => json(403, { type: "error", error: { type: "permission_error", message: `bad ${String(req.headers.authorization)}` } })(res, req));
    const error = await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, {}).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/HTTP 403/);
    expect(everythingAbout(error)).not.toContain(LONG_TOKEN);
  });

  it("keeps the SDK quiet even when ANTHROPIC_LOG asks for debug output", async () => {
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    const logged: unknown[] = [];
    const spies = (["debug", "info", "warn", "error", "log"] as const).map((name) => vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void logged.push(args)));
    replies.push((res, req) => json(401, { type: "error", error: { type: "authentication_error", message: `bad ${keyHeaders(req)}` } })(res, req));
    await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: LONG_KEY }).catch(() => undefined);
    for (const spy of spies) spy.mockRestore();
    expect(JSON.stringify(logged)).not.toContain(LONG_KEY);
  });

  it("holds the deadline while the SDK exchanges credentials", async () => {
    vi.stubEnv("ANTHROPIC_CONFIG_DIR", federationConfig(provider.baseUrl));
    replies.push(() => {});
    const started = Date.now();
    await expect(adapter.chat({ provider, model: MODEL, timeoutMs: SHORT_TIMEOUT_MS, messages: [{ role: "user", content: "x" }] }, {})).rejects.toThrow(/no reply within/);
    expect(Date.now() - started).toBeLessThan(WELL_INSIDE_TEST_LIMIT_MS);
  });

  it("reports a stop by the caller as a stop, not a timeout, even during the credential exchange", async () => {
    vi.stubEnv("ANTHROPIC_CONFIG_DIR", federationConfig(provider.baseUrl));
    replies.push(() => {});
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = Date.now();
    const error = await adapter.chat({ provider, model: MODEL, timeoutMs: 1500, signal: stop.signal, messages: [{ role: "user", content: "x" }] }, {}).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/stopped/);
    expect((error as Error).message).not.toMatch(/no reply within/);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("review round 3", () => {
  it("passes on no upstream error prose, so a key sent back in pieces cannot leak", async () => {
    const pieces = [LONG_KEY.slice(0, 12), LONG_KEY.slice(12, 24), LONG_KEY.slice(24, 36)];
    replies.push(json(400, { type: "error", error: { type: "invalid_request_error", message: `invalid key chunks ${JSON.stringify(pieces)}` } }));
    const error = await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x" }] }, { apiKey: LONG_KEY }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("claude/claude-test: HTTP 400 invalid_request_error");
    for (const piece of pieces) expect(everythingAbout(error)).not.toContain(piece);
  });

  it("keeps the model name in errors", async () => {
    replies.push(json(404, { type: "error", error: { type: "not_found_error", message: "model: claude-test-very-long-model-name-20991231" } }));
    const error = await adapter.chat({ provider, model: "claude-test-very-long-model-name-20991231", messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("claude/claude-test-very-long-model-name-20991231: HTTP 404 not_found_error");
  });

  it("cancels a credential exchange it gave up on", async () => {
    vi.stubEnv("ANTHROPIC_CONFIG_DIR", federationConfig(provider.baseUrl));
    let closedBeforeAnswer = false;
    replies.push((res) => res.on("close", () => (closedBeforeAnswer = !res.writableEnded)));
    await expect(adapter.chat({ provider, model: MODEL, timeoutMs: SHORT_TIMEOUT_MS, messages: [{ role: "user", content: "x" }] }, {})).rejects.toThrow(/no reply within/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(closedBeforeAnswer).toBe(true);
  });

  it("stops calling onText once the caller has stopped", async () => {
    const events: Record<string, unknown>[] = [{ type: "message_start", message: message([], null as unknown as string) }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }];
    for (let i = 0; i < 200; i++) events.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } });
    events.push({ type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 200 } }, { type: "message_stop" });
    replies.push(sse(events));
    const stop = new AbortController();
    let calls = 0;
    const onText = () => {
      calls += 1;
      stop.abort();
    };
    await expect(adapter.turn({ provider, model: MODEL, signal: stop.signal, messages: [{ role: "user", content: "x" }], onText }, { apiKey: FAKE_KEY })).rejects.toThrow(/stopped/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBe(1);
  });
});

describe("time limits beyond what a timer can hold", () => {
  it("treats a huge timeoutMs as the longest timer, not as one millisecond", async () => {
    replies.push(json(200, message([{ type: "text", text: "in time" }])));
    expect(await adapter.chat({ provider, model: MODEL, timeoutMs: 2 ** 32, messages: [{ role: "user", content: "x" }] }, { apiKey: FAKE_KEY })).toBe("in time");
  });
});

describe("usage figures", () => {
  const CACHED = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 200, cache_creation_input_tokens: 30 };
  const TOTALS = { inputTokens: 240, outputTokens: 5, cacheReadTokens: 200, cacheWriteTokens: 30 };
  const user = [{ role: "user" as const, content: "Hi" }];

  it("reports a chat's tokens, with cached input counted in the total", async () => {
    replies.push(json(200, { ...message([{ type: "text", text: "Hello" }]), usage: CACHED }));
    const seenUsage: unknown[] = [];
    await adapter.chat({ provider, model: MODEL, messages: user, onUsage: (usage) => seenUsage.push(usage) }, { apiKey: FAKE_KEY });
    expect(seenUsage).toEqual([TOTALS]);
  });

  it("puts a turn's tokens on the turn, plain and streamed", async () => {
    replies.push(json(200, { ...message([{ type: "text", text: "Hello" }]), usage: CACHED }));
    expect((await adapter.turn({ provider, model: MODEL, messages: user }, { apiKey: FAKE_KEY })).usage).toEqual(TOTALS);
    replies.push(sse([
      { type: "message_start", message: { ...message([]), stop_reason: null, usage: { ...CACHED, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]));
    expect((await adapter.turn({ provider, model: MODEL, messages: user, onText: () => undefined }, { apiKey: FAKE_KEY })).usage).toEqual(TOTALS);
  });

  it("reports the tokens of a reply it refuses to pass on, since they are billed", async () => {
    replies.push(json(200, message([], "refusal")));
    const seenUsage: unknown[] = [];
    await expect(adapter.turn({ provider, model: MODEL, messages: user, onUsage: (usage) => seenUsage.push(usage) }, { apiKey: FAKE_KEY })).rejects.toThrow(/refused/);
    expect(seenUsage).toEqual([{ inputTokens: 10, outputTokens: 5 }]);
  });

  it("leaves usage out when the reply has none", async () => {
    const { usage: _usage, ...bare } = message([{ type: "text", text: "Hello" }]);
    replies.push(json(200, bare));
    expect(await adapter.turn({ provider, model: MODEL, messages: user }, { apiKey: FAKE_KEY })).toEqual({ content: "Hello", toolCalls: [] });
  });
});

describe("thinking blocks between tool turns", () => {
  const THINKING = { type: "thinking", thinking: "", signature: "sig-1" };
  const HIDDEN = { type: "redacted_thinking", data: "opaque" };
  const CALL = { type: "tool_use", id: "toolu_1", name: "list_files", input: { path: "src" } };
  const SAID = { type: "text", text: "Looking." };
  const SECOND_CALL = { ...CALL, id: "toolu_2", input: { path: "test" } };
  const REPLY = [THINKING, HIDDEN, SAID, CALL, { ...THINKING, signature: "sig-2" }, SECOND_CALL];
  const TOOLS = [{ name: "list_files", description: "List", parameters: { type: "object" } }];
  const START: AgentMessage[] = [{ role: "system", content: "Be brief." }, { role: "user", content: "list src" }];
  const ask = (messages: AgentMessage[], extra: Partial<TurnRequest> = {}) => adapter.turn({ provider, model: MODEL, messages, tools: TOOLS, ...extra }, { apiKey: FAKE_KEY });
  const answered = (turn: Turn, start = START): AgentMessage[] => [
    ...start,
    { role: "assistant", content: turn.content, toolCalls: turn.toolCalls },
    ...turn.toolCalls.map((c): AgentMessage => ({ role: "tool", toolCallId: c.id, content: "a.ts" })),
  ];
  const assistantsSent = () => (seen.at(-1)!.body!.messages as { role: string; content: unknown }[]).filter((m) => m.role === "assistant").map((m) => m.content);
  const PLAIN = [SAID, CALL, SECOND_CALL];

  async function firstTurn(extra: Partial<TurnRequest> = {}): Promise<Turn> {
    replies.push(json(200, message(REPLY, "tool_use")));
    const turn = await ask(START, extra);
    replies.push(json(200, message([{ type: "text", text: "Done." }])));
    return turn;
  }

  it("sends them back unchanged and in their first order, also after the chat was saved and opened again", async () => {
    const turn = await firstTurn();
    expect(turn.toolCalls.map(({ id, name, arguments: args }) => ({ id, name, args }))).toEqual([{ id: "toolu_1", name: "list_files", args: '{"path":"src"}' }, { id: "toolu_2", name: "list_files", args: '{"path":"test"}' }]);
    await ask(JSON.parse(JSON.stringify(answered(turn))) as AgentMessage[]);
    expect(assistantsSent()).toEqual([REPLY]);
  });

  it("does the same for a streamed reply", async () => {
    replies.push(
      sse([
        { type: "message_start", message: { ...message([]), stop_reason: null } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Look first." } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-s" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { ...CALL, input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"src"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]),
      json(200, message([{ type: "text", text: "Done." }])),
    );
    const turn = await ask(START, { onText: () => undefined });
    await ask(answered(turn));
    expect(assistantsSent()).toEqual([[{ type: "thinking", thinking: "Look first.", signature: "sig-s" }, CALL]]);
  });

  it("keeps them over several tool turns", async () => {
    const first = answered(await firstTurn());
    replies.length = 0;
    const later = [{ ...THINKING, signature: "sig-3" }, { ...CALL, id: "toolu_3" }];
    replies.push(json(200, message(later, "tool_use")), json(200, message([{ type: "text", text: "Done." }])));
    await ask(answered(await ask(first), first));
    expect(assistantsSent()).toEqual([REPLY, later]);
  });

  it.each<[string, (messages: AgentMessage[]) => AgentMessage[], Partial<TurnRequest>]>([
    ["another model", (m) => m, { model: "claude-other" }],
    ["changed tools", (m) => m, { tools: [] }],
    ["a changed system prompt", (m) => [{ role: "system", content: "Be long." }, ...m.slice(1)], {}],
    ["a changed earlier message", (m) => [m[0]!, { role: "user", content: "summary" }, ...m.slice(2)], {}],
    ["changed text next to the calls", (m) => m.map((x) => ("toolCalls" in x ? { ...x, content: "Looking" } : x)), {}],
  ])("leaves them all out with %s, since the service would refuse them", async (_what, change, extra) => {
    const turn = await firstTurn();
    await ask(change(answered(turn)), extra);
    const sent = JSON.stringify(assistantsSent());
    expect(sent).not.toMatch(/thinking|sig-|opaque/);
    expect(sent).toContain("toolu_2");
  });

  it("leaves them out, not the calls, when one call is gone", async () => {
    const turn = await firstTurn();
    await ask(answered({ ...turn, toolCalls: turn.toolCalls.slice(0, 1) }));
    expect(assistantsSent()).toEqual([PLAIN.slice(0, 2)]);
  });

  it("adds nothing to a turn without thinking", async () => {
    replies.push(json(200, message([CALL], "tool_use")));
    expect((await ask(START)).toolCalls).toEqual([{ id: "toolu_1", name: "list_files", arguments: '{"path":"src"}' }]);
  });
});
