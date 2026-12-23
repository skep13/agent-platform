import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderAdapter } from "../../core/src/adapters.js";
import { adapter } from "../src/index.js";

const KEY = "fake-google-configured-key";
const MODEL = "gemini-test";
type Seen = { url: string; headers: IncomingMessage["headers"]; body: Record<string, any> };
type Reply = (res: ServerResponse, req: Seen) => void;
const seen: Seen[] = [];
const replies: Reply[] = [];
let server: Server;
let provider: { id: string; kind: "google"; baseUrl: string };
const messages = [{ role: "user" as const, content: "hello" }];
const credentials = { apiKey: KEY };

function json(status: number, body: unknown): Reply {
  return (res) => {
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(body));
  };
}

function response(parts: unknown[] = [{ text: "hello" }], finishReason = "STOP") {
  return { candidates: [{ content: { role: "model", parts }, finishReason }] };
}

function stream(chunks: unknown[], end = true): Reply {
  return (res) => {
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    if (end) res.end();
  };
}

function everythingAbout(error: unknown): string {
  const e = error as Error & { cause?: unknown };
  return [e.message, e.stack, String(e.cause), JSON.stringify(e.cause ?? null), JSON.stringify(Object.entries(e))].join("\n");
}

function failingFetch(code: string): () => Promise<never> {
  return async () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(`synthetic ${KEY}`), { code }) });
  };
}

const LONG_KEY = `AIza${"a1B2c3D4e5".repeat(4)}`;
const SHORT_TIMEOUT_MS = 200;
const WELL_INSIDE_TEST_LIMIT_MS = 2000;
const POOLED_SOCKET_CLOSE_MS = 20;
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      const request = { url: req.url ?? "", headers: req.headers, body: body ? JSON.parse(body) : {} };
      seen.push(request);
      (replies.shift() ?? json(500, { error: { message: "no queued reply" } }))(res, request);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  provider = { id: "google", kind: "google", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});
afterAll(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); server.closeAllConnections(); await settle(POOLED_SOCKET_CLOSE_MS); });
beforeEach(() => { seen.length = 0; replies.length = 0; });

it("satisfies the core contract", () => {
  const checked: ProviderAdapter = adapter;
  expect(checked.chat).toBeTypeOf("function");
});

it("sends system text, model, generation settings and JSON mode through the SDK", async () => {
  replies.push(json(200, response([{ text: '{"ok":true}' }])));
  expect(await adapter.chat({ provider, model: MODEL, messages: [{ role: "system", content: "Be brief" }, { role: "system", content: "Be accurate" }, ...messages], temperature: 0.2, maxTokens: 50, json: true }, credentials)).toBe('{"ok":true}');
  expect(seen[0]!.url).toBe(`/v1beta/models/${MODEL}:generateContent`);
  expect(seen[0]!.headers["x-goog-api-key"]).toBe(KEY);
  expect(seen[0]!.body).toMatchObject({ systemInstruction: { parts: [{ text: "Be brief\n\nBe accurate\n\nReply with one JSON object and nothing else." }] }, contents: [{ role: "user", parts: [{ text: "hello" }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 50, responseMimeType: "application/json" } });
});

it("sends a user message's images as inline data parts before its text", async () => {
  replies.push(json(200, response()));
  await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "What is this?", images: [{ mediaType: "image/jpeg", base64: "/9j/4AAQ" }] }] }, credentials);
  expect(seen[0]!.body.contents).toEqual([{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "/9j/4AAQ" } }, { text: "What is this?" }] }]);
});

it("refuses an image type Google does not take, sending nothing", async () => {
  const failed = adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "x", images: [{ mediaType: "image/svg+xml", base64: "PHN2Zz4=" }] }] }, credentials);
  await expect(failed).rejects.toThrow(/image\/svg\+xml/);
  expect(seen).toHaveLength(0);
});

it("pins the explicit key, endpoint and Gemini route over SDK environment defaults", async () => {
  for (const [name, value] of Object.entries({ GOOGLE_API_KEY: "fake-other-google-key", GEMINI_API_KEY: "fake-other-gemini-key", GOOGLE_GENAI_USE_ENTERPRISE: "true", GOOGLE_GENAI_API_VERSION: "invalid", GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_CLOUD_PROJECT: "fake-project", GOOGLE_CLOUD_LOCATION: "fake-region", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:1", GOOGLE_VERTEX_BASE_URL: "http://127.0.0.1:1" })) vi.stubEnv(name, value);
  replies.push(json(200, response()));
  expect(await adapter.chat({ provider, model: MODEL, messages }, credentials)).toBe("hello");
  expect(seen[0]!.headers["x-goog-api-key"]).toBe(KEY);
  expect(seen[0]!.url).toBe(`/v1beta/models/${MODEL}:generateContent`);
});

it("requires an explicit API key even if SDK environment credentials exist", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "fake-env-key");
  await expect(adapter.chat({ provider, model: MODEL, messages }, {})).rejects.toThrow("google/gemini-test: no Gemini API key; name one with apiKeyEnv or apiKeyFile");
  await expect(adapter.listModels(provider, { apiKey: "   " }, 5000)).rejects.toThrow("google: no Gemini API key; name one with apiKeyEnv or apiKeyFile");
  expect(seen).toHaveLength(0);
});

it("keeps every key out of an HTTP error, which carries no SDK cause", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "fake-env-google");
  vi.stubEnv("GEMINI_API_KEY", "fake-env-gemini");
  replies.push(json(401, { error: { code: 401, message: `${KEY} fake-env-google fake-env-gemini`, status: "UNAUTHENTICATED" } }));
  const error = await adapter.chat({ provider, model: MODEL, messages }, credentials).catch((e: unknown) => e) as Error;
  expect(error.message).toBe("google/gemini-test: HTTP 401 UNAUTHENTICATED");
  for (const key of [KEY, "fake-env-google", "fake-env-gemini"]) expect(everythingAbout(error)).not.toContain(key);
  expect(error.cause).toBeUndefined();
});

it("pairs generated and supplied call ids with tool results, keeping parallel results together", async () => {
  replies.push(json(200, response([{ functionCall: { name: "read_file", args: { path: "a" } } }, { functionCall: { id: "remote-id", name: "read_file", args: { path: "b" } } }])));
  const first = await adapter.turn({ provider, model: MODEL, messages }, credentials);
  expect(first.toolCalls[0]).toMatchObject({ name: "read_file", arguments: '{"path":"a"}' });
  expect(first.toolCalls[0]!.id).toBeTruthy();
  expect(first.toolCalls[1]!.id).toBe("remote-id");
  replies.push(json(200, response()));
  await adapter.turn({ provider, model: MODEL, messages: [...messages, { role: "assistant", content: null, toolCalls: first.toolCalls }, ...first.toolCalls.map((call, i) => ({ role: "tool" as const, toolCallId: call.id, content: `file ${i}` }))], tools: [{ name: "read_file", description: "Read", parameters: { type: "object", properties: { path: { type: "string" } } } }] }, credentials);
  expect(seen[1]!.body.contents[1].parts).toEqual(first.toolCalls.map((call, i) => ({ functionCall: { id: call.id, name: "read_file", args: { path: i ? "b" : "a" } } })));
  expect(seen[1]!.body.contents[2]).toEqual({ role: "user", parts: first.toolCalls.map((call, i) => ({ functionResponse: { id: call.id, name: "read_file", response: { result: `file ${i}` } } })) });
  expect(seen[1]!.body.tools[0].functionDeclarations[0]).toMatchObject({ name: "read_file", parametersJsonSchema: { type: "object" } });
});

it("generates repeatable distinct ids without colliding with supplied ids", async () => {
  const parts = [{ functionCall: { name: "read", args: {} } }, { functionCall: { name: "read", args: {} } }];
  replies.push(json(200, response(parts)), json(200, response(parts)));
  const a = await adapter.turn({ provider, model: MODEL, messages }, credentials);
  const b = await adapter.turn({ provider, model: MODEL, messages }, credentials);
  expect(a.toolCalls).toEqual(b.toolCalls);
  expect(new Set(a.toolCalls.map((call) => call.id)).size).toBe(2);
  replies.push(json(200, response([{ functionCall: { name: "read", args: {} } }, { functionCall: { id: a.toolCalls[0]!.id, name: "read", args: {} } }])));
  const colliding = await adapter.turn({ provider, model: MODEL, messages }, credentials);
  expect(colliding.toolCalls[1]!.id).toBe(a.toolCalls[0]!.id);
  expect(colliding.toolCalls[0]!.id).not.toBe(colliding.toolCalls[1]!.id);
});

it("rejects orphan tool results and unanswered calls before HTTP", async () => {
  await expect(adapter.turn({ provider, model: MODEL, messages: [{ role: "tool", toolCallId: "missing", content: "x" }] }, credentials)).rejects.toThrow("google/gemini-test: a tool result has no matching function call");
  await expect(adapter.turn({ provider, model: MODEL, messages: [{ role: "assistant", content: null, toolCalls: [{ id: "x", name: "read", arguments: "{}" }] }] }, credentials)).rejects.toThrow("google/gemini-test: tool calls are missing their results");
  expect(seen).toHaveLength(0);
});

it("wraps call arguments that are not a JSON object, as the Anthropic adapter does", async () => {
  replies.push(json(200, response()));
  await adapter.turn({ provider, model: MODEL, messages: [...messages, { role: "assistant", content: null, toolCalls: [{ id: "x", name: "read", arguments: "not json" }] }, { role: "tool", toolCallId: "x", content: "done" }] }, credentials);
  expect(seen[0]!.body.contents[1].parts[0].functionCall).toEqual({ id: "x", name: "read", args: { arguments: "not json" } });
});

it("streams visible text and tool calls, excluding thought text", async () => {
  replies.push(stream([response([{ text: "private", thought: true }, { text: "Hi " }]), response([{ text: "there" }, { functionCall: { name: "read", args: {} } }])]));
  const deltas: string[] = [];
  const turn = await adapter.turn({ provider, model: MODEL, messages, onText: (text) => deltas.push(text) }, credentials);
  expect(deltas).toEqual(["Hi ", "there"]);
  expect(turn.content).toBe("Hi there");
  expect(turn.toolCalls).toHaveLength(1);
  expect(seen[0]!.url).toContain(":streamGenerateContent?alt=sse");
});

it.each(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "MALFORMED_FUNCTION_CALL"])("reports %s as an error", async (reason) => {
  replies.push(json(200, response([], reason)));
  await expect(adapter.chat({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(new RegExp(reason));
});

it.each([{ candidates: [] }, { promptFeedback: { blockReason: "SAFETY" } }, response([])])("rejects an empty or blocked reply %j", async (body) => {
  replies.push(json(200, body));
  await expect(adapter.chat({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(/no candidates|empty reply|blocked the prompt \(SAFETY\)/);
});

it.each([false, true])("rejects token-truncated tool calls, streamed=%s", async (streamed) => {
  const body = response([{ functionCall: { name: "write", args: { path: "a" } } }], "MAX_TOKENS");
  replies.push(streamed ? stream([body]) : json(200, body));
  await expect(adapter.turn({ provider, model: MODEL, messages, ...(streamed ? { onText: () => {} } : {}) }, credentials)).rejects.toThrow(/MAX_TOKENS while writing a function call/);
});

it("follows all model pages and strips the models prefix", async () => {
  replies.push(json(200, { models: [{ name: "models/gemini-a" }], nextPageToken: "next" }), json(200, { models: [{ name: "models/gemini-b" }] }));
  expect(await adapter.listModels(provider, credentials, 5000)).toEqual(["gemini-a", "gemini-b"]);
  expect(seen[1]!.url).toContain("pageToken=next");
});

it.each(["stream", "retry", "paging"])("enforces one deadline across %s", async (mode) => {
  if (mode === "stream") replies.push(stream([response([{ text: "started" }])], false));
  if (mode === "retry") replies.push(json(429, { error: { code: 429, message: "retry" } }));
  if (mode === "paging") replies.push(json(200, { models: [{ name: "models/a" }], nextPageToken: "next" }), () => {});
  const started = Date.now();
  const pending = mode === "paging" ? adapter.listModels(provider, credentials, 120) : adapter.turn({ provider, model: MODEL, messages, timeoutMs: 120, ...(mode === "stream" ? { onText: () => {} } : {}) }, credentials);
  await expect(pending).rejects.toThrow(/no reply within 120 ms/);
  expect(Date.now() - started).toBeLessThan(1500);
});

it("honors caller cancellation", async () => {
  replies.push(() => {});
  const controller = new AbortController();
  const pending = adapter.chat({ provider, model: MODEL, messages, signal: controller.signal }, credentials);
  setTimeout(() => controller.abort(), 40);
  await expect(pending).rejects.toThrow("google/gemini-test: stopped");
});

it("preserves opaque thought signatures on tool calls across turns", async () => {
  replies.push(json(200, response([{ thoughtSignature: "opaque-signature", functionCall: { name: "read", args: {} } }])));
  const first = await adapter.turn({ provider, model: MODEL, messages }, credentials);
  replies.push(json(200, response()));
  await adapter.turn({ provider, model: MODEL, messages: [...messages, { role: "assistant", content: null, toolCalls: first.toolCalls }, { role: "tool", toolCallId: first.toolCalls[0]!.id, content: "done" }] }, credentials);
  expect(seen[1]!.body.contents[1].parts[0].thoughtSignature).toBe("opaque-signature");
});

it("passes on no text of other failures and does not retain their cause", async () => {
  replies.push(stream([response()]));
  const error = await adapter.turn({ provider, model: MODEL, messages, onText: () => { throw new Error(KEY, { cause: new Error(KEY) }); } }, credentials).catch((error: unknown) => error) as Error;
  expect(error.message).toBe("google/gemini-test: failed (Error)");
  expect(everythingAbout(error)).not.toContain(KEY);
  expect(error.cause).toBeUndefined();
});

it("rejects a late streaming safety block even after text was delivered", async () => {
  replies.push(stream([response([{ text: "start" }]), response([], "SAFETY")]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/SAFETY/);
});

it("rejects an unfinished stream rather than executing its tool calls", async () => {
  replies.push(stream([{ candidates: [{ content: { parts: [{ functionCall: { name: "write", args: {} } }] } }] }]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/before a finish reason/);
});

it("allows token-limited text while rejecting token-limited calls from earlier chunks", async () => {
  replies.push(json(200, response([{ text: "partial text" }], "MAX_TOKENS")));
  expect(await adapter.chat({ provider, model: MODEL, messages }, credentials)).toBe("partial text");
  replies.push(stream([{ candidates: [{ content: { parts: [{ functionCall: { name: "write", args: {} } }] } }] }, response([], "MAX_TOKENS")]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/MAX_TOKENS while writing a function call/);
});

it("does not issue HTTP for an already cancelled caller", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(adapter.chat({ provider, model: MODEL, messages, signal: controller.signal }, credentials)).rejects.toThrow("google/gemini-test: stopped");
  expect(seen).toHaveLength(0);
});

it("rejects duplicate supplied ids before passing on tool calls", async () => {
  replies.push(json(200, response([{ functionCall: { id: "same", name: "read", args: {} } }, { functionCall: { id: "same", name: "read", args: {} } }])));
  await expect(adapter.turn({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(/repeated a function call id/);
});

it("runs independent calls concurrently with their own credentials and deadlines", async () => {
  replies.push(json(200, response([{ text: "one" }])), json(200, response([{ text: "two" }])));
  const answers = await Promise.all([adapter.chat({ provider, model: MODEL, messages }, credentials), adapter.chat({ provider, model: MODEL, messages }, { apiKey: "fake-parallel-key" })]);
  expect(answers.sort()).toEqual(["one", "two"]);
  expect(seen.map((request) => request.headers["x-goog-api-key"]).sort()).toEqual([KEY, "fake-parallel-key"].sort());
});

it("treats FINISH_REASON_UNSPECIFIED as an unfinished streaming chunk", async () => {
  replies.push(stream([response([{ text: "hello " }], "FINISH_REASON_UNSPECIFIED"), response([{ text: "world" }])]));
  const deltas: string[] = [];
  const turn = await adapter.turn({ provider, model: MODEL, messages, onText: (text) => deltas.push(text) }, credentials);
  expect(turn.content).toBe("hello world");
  expect(deltas).toEqual(["hello ", "world"]);
});

const USAGE_ONLY = { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } };
const WRITE_CALL = { functionCall: { name: "write_file", args: { path: "a" } } };

it.each([
  ["a missing finish reason", { candidates: [{ content: { role: "model", parts: [WRITE_CALL] } }] }],
  ["FINISH_REASON_UNSPECIFIED", response([WRITE_CALL], "FINISH_REASON_UNSPECIFIED")],
  ["a continuation token and no finish reason", { candidates: [{ content: { role: "model", parts: [WRITE_CALL] }, continuationToken: "tok" }] }],
])("rejects a non-streamed reply with %s, so its tool calls are not passed on", async (_label, body) => {
  replies.push(json(200, body));
  await expect(adapter.turn({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(/before a finish reason|needs continuing/);
});

it("rejects a non-streamed reply carrying a continuation token even with a finish reason", async () => {
  replies.push(json(200, { candidates: [{ content: { role: "model", parts: [{ text: "hi" }] }, finishReason: "STOP", continuationToken: "tok" }] }));
  await expect(adapter.chat({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(/needs continuing/);
});

it("accepts a streamed checkpoint chunk that a later STOP completes", async () => {
  replies.push(stream([{ candidates: [{ content: { parts: [{ text: "part one " }] }, continuationToken: "ckpt1" }] }, response([{ text: "part two" }])]));
  expect((await adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).content).toBe("part one part two");
});

it("rejects a stream that ends on a checkpoint chunk, and CONTINUATION replies on both paths", async () => {
  replies.push(stream([{ candidates: [{ content: { parts: [WRITE_CALL] }, continuationToken: "ckpt1" }] }]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/before a finish reason/);
  replies.push(stream([response([WRITE_CALL], "CONTINUATION")]), json(200, response([WRITE_CALL], "CONTINUATION")));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/CONTINUATION/);
  await expect(adapter.turn({ provider, model: MODEL, messages }, credentials)).rejects.toThrow(/CONTINUATION/);
});

it("skips a usage-only chunk after the finished reply", async () => {
  replies.push(stream([response([{ text: "done" }]), USAGE_ONLY]));
  const deltas: string[] = [];
  const turn = await adapter.turn({ provider, model: MODEL, messages, onText: (text) => deltas.push(text) }, credentials);
  expect(turn.content).toBe("done");
  expect(deltas).toEqual(["done"]);
});

it("skips a usage-only chunk before the reply", async () => {
  replies.push(stream([USAGE_ONLY, response([{ text: "done" }])]));
  expect((await adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).content).toBe("done");
});

it("still fails a streamed turn when the prompt was blocked", async () => {
  replies.push(stream([{ promptFeedback: { blockReason: "SAFETY" } }]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/blocked the prompt \(SAFETY\)/);
});

it("fails a stream that sent only usage chunks", async () => {
  replies.push(stream([USAGE_ONLY, USAGE_ONLY]));
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/before a finish reason/);
});

it("closes the connection after a mid-stream failure while the server keeps writing", async () => {
  let closedBeforeEnd = false;
  let writer: NodeJS.Timeout | undefined;
  replies.push((res) => {
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    res.on("close", () => {
      closedBeforeEnd = !res.writableEnded;
      clearInterval(writer);
    });
    res.write(`data: ${JSON.stringify(response([], "SAFETY"))}\n\n`);
    writer = setInterval(() => res.write(`data: ${JSON.stringify(response([{ text: "more" }], "FINISH_REASON_UNSPECIFIED"))}\n\n`), 10);
  });
  await expect(adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials)).rejects.toThrow(/SAFETY/);
  await settle(200);
  clearInterval(writer);
  expect(closedBeforeEnd).toBe(true);
});

it("lists only models that can generate content, keeping models that name no actions", async () => {
  replies.push(json(200, { models: [{ name: "models/gemini-a", supportedGenerationMethods: ["generateContent", "countTokens"] }, { name: "models/embedding-001", supportedGenerationMethods: ["embedContent"] }, { name: "models/gemini-b" }] }));
  expect(await adapter.listModels(provider, credentials, 5000)).toEqual(["gemini-a", "gemini-b"]);
});

describe("final rules shared with the Anthropic adapter", () => {
  it("passes on no upstream error prose, so a key sent back in pieces cannot leak", async () => {
    const pieces = [LONG_KEY.slice(0, 12), LONG_KEY.slice(12, 24), LONG_KEY.slice(24, 36)];
    replies.push(json(400, { error: { code: 400, message: `invalid key chunks ${JSON.stringify(pieces)}`, status: "INVALID_ARGUMENT" } }));
    const error = await adapter.chat({ provider, model: MODEL, messages }, { apiKey: LONG_KEY }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: HTTP 400 INVALID_ARGUMENT");
    for (const piece of pieces) expect(everythingAbout(error)).not.toContain(piece);
  });

  it("drops an error status that is not a plain status word", async () => {
    replies.push(json(403, { error: { code: 403, message: "denied", status: `DENIED ${KEY}` } }));
    const error = await adapter.chat({ provider, model: MODEL, messages }, credentials).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: HTTP 403");
    expect(everythingAbout(error)).not.toContain(KEY);
  });

  it("reads only the code and status of an error sent inside a stream", async () => {
    replies.push(stream([response([{ text: "partial" }], "FINISH_REASON_UNSPECIFIED"), { error: { code: 400, message: `bad ${KEY}`, status: "FAILED_PRECONDITION" } }]));
    const error = await adapter.turn({ provider, model: MODEL, messages, onText: () => {} }, credentials).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: HTTP 400 FAILED_PRECONDITION");
    expect(everythingAbout(error)).not.toContain(KEY);
  });

  it("describes a refused connection in fixed words", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const error = await adapter.chat({ provider: { ...provider, baseUrl: `http://127.0.0.1:${port}` }, model: MODEL, messages }, credentials).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: the connection to the API failed");
    expect((error as Error).cause).toBeUndefined();
  });

  it("describes a connection timeout in fixed words", async () => {
    vi.stubGlobal("fetch", failingFetch("UND_ERR_HEADERS_TIMEOUT"));
    const error = await adapter.chat({ provider, model: MODEL, messages }, credentials).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: the connection timed out");
    expect(everythingAbout(error)).not.toContain(KEY);
  });

  it("keeps the SDK quiet even when its debug switch and both key variables are set", async () => {
    vi.stubEnv("GOOGLE_GENAI_DEBUG", "true");
    vi.stubEnv("GOOGLE_API_KEY", "fake-env-google");
    vi.stubEnv("GEMINI_API_KEY", "fake-env-gemini");
    const logged: unknown[] = [];
    const spies = (["debug", "info", "warn", "error", "log"] as const).map((name) => vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void logged.push(args)));
    replies.push((res, req) => json(401, { error: { code: 401, message: `bad ${String(req.headers["x-goog-api-key"])}`, status: "UNAUTHENTICATED" } })(res, req));
    replies.push(json(200, response()));
    await adapter.chat({ provider, model: MODEL, messages }, credentials).catch(() => undefined);
    await adapter.chat({ provider, model: MODEL, messages }, credentials);
    for (const spy of spies) spy.mockRestore();
    expect(logged).toEqual([]);
  });

  it("reports a stop by the caller as a stop, not a timeout", async () => {
    replies.push(() => {});
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = Date.now();
    const error = await adapter.chat({ provider, model: MODEL, messages, timeoutMs: 1500, signal: stop.signal }, credentials).catch((e: unknown) => e);
    expect((error as Error).message).toBe("google/gemini-test: stopped");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("reports the deadline as a timeout when the caller stops only afterwards", async () => {
    replies.push(() => {});
    const stop = new AbortController();
    setTimeout(() => stop.abort(), SHORT_TIMEOUT_MS + 50);
    const error = await adapter.chat({ provider, model: MODEL, messages, timeoutMs: SHORT_TIMEOUT_MS, signal: stop.signal }, credentials).catch((e: unknown) => e);
    await settle(100);
    expect((error as Error).message).toBe(`google/gemini-test: no reply within ${SHORT_TIMEOUT_MS} ms`);
  });

  it("sends no further request once a stop lands during a retry wait", async () => {
    replies.push(json(429, { error: { code: 429, message: "slow down", status: "RESOURCE_EXHAUSTED" } }), json(200, response()));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = Date.now();
    await expect(adapter.chat({ provider, model: MODEL, messages, signal: stop.signal }, credentials)).rejects.toThrow("google/gemini-test: stopped");
    expect(Date.now() - started).toBeLessThan(1000);
    await settle(2200);
    expect(seen).toHaveLength(1);
  });

  it.each([false, true])("cancels the request it gave up on, streamed=%s", async (streamed) => {
    let closedBeforeAnswer = false;
    replies.push((res) => {
      res.on("close", () => (closedBeforeAnswer = !res.writableEnded));
      if (streamed) stream([response([{ text: "started" }], "FINISH_REASON_UNSPECIFIED")], false)(res, seen[0]!);
    });
    await expect(adapter.turn({ provider, model: MODEL, messages, timeoutMs: SHORT_TIMEOUT_MS, ...(streamed ? { onText: () => {} } : {}) }, credentials)).rejects.toThrow(/no reply within/);
    await settle(200);
    expect(closedBeforeAnswer).toBe(true);
  });

  it("cancels a stalled second model page it gave up on", async () => {
    let closedBeforeAnswer = false;
    replies.push(json(200, { models: [{ name: "models/a" }], nextPageToken: "next" }), (res) => res.on("close", () => (closedBeforeAnswer = !res.writableEnded)));
    await expect(adapter.listModels(provider, credentials, SHORT_TIMEOUT_MS)).rejects.toThrow(`google: no reply within ${SHORT_TIMEOUT_MS} ms`);
    await settle(200);
    expect(seen).toHaveLength(2);
    expect(closedBeforeAnswer).toBe(true);
  });

  it("stops calling onText once the caller has stopped", async () => {
    const first = response(Array.from({ length: 50 }, () => ({ text: "x" })), "FINISH_REASON_UNSPECIFIED");
    const later = Array.from({ length: 100 }, () => response([{ text: "y" }], "FINISH_REASON_UNSPECIFIED"));
    replies.push(stream([first, ...later, response([{ text: "z" }])]));
    const stop = new AbortController();
    let calls = 0;
    const onText = () => {
      calls += 1;
      stop.abort();
    };
    await expect(adapter.turn({ provider, model: MODEL, signal: stop.signal, messages, onText }, credentials)).rejects.toThrow("google/gemini-test: stopped");
    await settle(100);
    expect(calls).toBe(1);
  });

  it("treats a huge timeoutMs as the longest timer, not as one millisecond", async () => {
    replies.push(json(200, response([{ text: "in time" }])));
    expect(await adapter.chat({ provider, model: MODEL, messages, timeoutMs: 2 ** 32 }, credentials)).toBe("in time");
  });

  it("does not echo a finish or block reason that is not a plain word", async () => {
    replies.push(json(200, response([], `ODD ${KEY}`)), json(200, { promptFeedback: { blockReason: `ODD ${KEY}` } }));
    for (let i = 0; i < 2; i++) {
      const error = await adapter.chat({ provider, model: MODEL, messages }, credentials).catch((e: unknown) => e);
      expect((error as Error).message).toMatch(/^google\/gemini-test: .*an unrecognized reason/);
      expect(everythingAbout(error)).not.toContain(KEY);
    }
  });

  it("names the provider and model on the errors it writes itself", async () => {
    replies.push(json(200, response([], "SAFETY")));
    await expect(adapter.chat({ provider, model: MODEL, messages }, credentials)).rejects.toThrow("google/gemini-test: Gemini stopped the reply (SAFETY)");
  });
});

describe("usage figures", () => {
  const usageMetadata = { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 7, thoughtsTokenCount: 13, totalTokenCount: 120 };
  const totals = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 60 };

  it("reports a chat's tokens, with thinking counted as output", async () => {
    replies.push(json(200, { ...response(), usageMetadata }));
    const reported: unknown[] = [];
    await adapter.chat({ provider, model: MODEL, messages, onUsage: (usage) => reported.push(usage) }, credentials);
    expect(reported).toEqual([totals]);
  });

  it("puts a turn's tokens on the turn, taking the last figures of a stream", async () => {
    replies.push(json(200, { ...response(), usageMetadata }));
    expect((await adapter.turn({ provider, model: MODEL, messages }, credentials)).usage).toEqual(totals);
    replies.push(stream([{ candidates: [{ content: { role: "model", parts: [{ text: "he" }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1 } }, { ...response([{ text: "llo" }]), usageMetadata }]));
    expect((await adapter.turn({ provider, model: MODEL, messages, onText: () => undefined }, credentials)).usage).toEqual(totals);
  });

  it("reports the tokens of a blocked prompt, since they are billed", async () => {
    replies.push(json(200, { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 9, totalTokenCount: 9 } }));
    const reported: unknown[] = [];
    await expect(adapter.turn({ provider, model: MODEL, messages, onUsage: (usage) => reported.push(usage) }, credentials)).rejects.toThrow(/blocked/);
    expect(reported).toEqual([{ inputTokens: 9, outputTokens: 0 }]);
  });

  it("leaves usage out when the reply has none", async () => {
    replies.push(json(200, response()));
    expect((await adapter.turn({ provider, model: MODEL, messages }, credentials)).usage).toBeUndefined();
  });
});
