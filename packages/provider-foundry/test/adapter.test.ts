import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderAdapter } from "../../core/src/adapters.js";
import type { ProviderInfo, TurnRequest } from "../src/index.js";

const KEY = "fake-foundry-key-for-tests";
const ENTRA_TOKEN = "fake-entra-token-for-tests";
const MODEL = "my-gpt";

interface Seen {
  url: string;
  headers: Record<string, unknown>;
  body: any;
}

type Reply = (res: ServerResponse) => void;

const seen: Seen[] = [];
const replies: Reply[] = [];
let server: Server;
let provider: ProviderInfo;
let folder: string;
let adapter: ProviderAdapter;

const json = (status: number, body: unknown): Reply => (res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const completion = (message: Record<string, unknown>, finish_reason = "stop") =>
  json(200, { id: "c", object: "chat.completion", created: 1, model: MODEL, choices: [{ index: 0, finish_reason, message: { role: "assistant", content: null, ...message } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });

const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta, finish_reason }] });

function stream(chunks: unknown[], ending: "done" | "cut" | "open" = "done"): Reply {
  return (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const part of chunks) res.write(`data: ${JSON.stringify(part)}\n\n`);
    if (ending === "done") res.write("data: [DONE]\n\n");
    if (ending !== "open") res.end();
  };
}

const elsewhere = (res: ServerResponse) => {
  res.writeHead(307, { location: "/elsewhere" });
  res.end();
};

const hello = { role: "user" as const, content: "Hi" };
const question = () => ({ provider, model: MODEL, messages: [hello] });
const ask = (extra: Partial<TurnRequest> = {}) => ({ provider, model: MODEL, messages: [hello], ...extra });
const tools = [{ name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } }];

async function failureOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(() => undefined, (e: Error) => e);
  expect(error).toBeInstanceOf(Error);
  expect(`${error!.message}\n${error!.stack}\n${JSON.stringify(error)}`).not.toMatch(new RegExp(`${KEY}|${ENTRA_TOKEN}`));
  return error!.message;
}

function variablesReadBy(entry: string): string[] {
  const source = readFileSync(createRequire(import.meta.url).resolve(entry), "utf8");
  return [...source.matchAll(/readEnv\)?\(["']([A-Z_]+)["']\)/g)].map((match) => match[1]!);
}

async function withClientsNoted(note: (options: object) => void): Promise<void> {
  vi.doMock("openai", async (importOriginal) => {
    const original = await importOriginal<typeof import("openai")>();
    class Noted extends original.default {
      constructor(options: object) {
        note(options);
        super(options);
      }
    }
    return { ...original, default: Noted };
  });
  vi.resetModules();
  adapter = (await import("../src/index.js")).adapter;
}

function standInAzureCli(script: string): void {
  writeFileSync(join(folder, "az"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(folder, "az"), 0o755);
  vi.stubEnv("PATH", `${folder}:/usr/bin:/bin`);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (part: Buffer) => chunks.push(part));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      seen.push({ url: req.url ?? "", headers: req.headers, body: text ? JSON.parse(text) : null });
      (replies.shift() ?? json(500, { error: { code: "none_queued" } }))(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  provider = { id: "azure", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(async () => {
  seen.length = 0;
  replies.length = 0;
  folder = mkdtempSync(join(tmpdir(), "annex-foundry-"));
  for (const name of Object.keys(process.env).filter((key) => /^(AZURE|OPENAI)_/.test(key))) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", folder);
  vi.stubEnv("USERPROFILE", folder);
  vi.stubEnv("AZURE_TOKEN_CREDENTIALS", "AzureCliCredential");
  vi.resetModules();
  adapter = (await import("../src/index.js")).adapter;
});

afterEach(() => {
  vi.doUnmock("openai");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe("signing in", () => {
  it("sends a named key as a bearer token to the resource's v1 address, whatever the environment says", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:9");
    vi.stubEnv("OPENAI_API_KEY", "another-key");
    vi.stubEnv("OPENAI_ORG_ID", "another-org");
    vi.stubEnv("OPENAI_CUSTOM_HEADERS", "Authorization: Bearer another-key");
    replies.push(completion({ content: "Hello." }));
    expect(await adapter.chat(question(), { apiKey: KEY })).toBe("Hello.");
    expect(seen[0]!.url).toBe("/openai/v1/chat/completions");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(seen[0]!.headers)).not.toMatch(/another-/);
  });

  it("takes no header, address or key from any variable its client reads, and leaves them set", async () => {
    const names = variablesReadBy("openai/client");
    expect(names).toEqual(expect.arrayContaining(["OPENAI_CUSTOM_HEADERS", "OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_ORG_ID"]));
    for (const name of names) vi.stubEnv(name, `another-${name}`);
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:9/another-address");
    vi.stubEnv("OPENAI_CUSTOM_HEADERS", "X-Gateway-Secret: another-secret\nAuthorization: Bearer another-key");
    replies.push(completion({ content: "Hello." }), stream([chunk({ role: "assistant", content: "Hello." }), chunk({}, "stop")]));
    await adapter.chat(question(), { apiKey: KEY });
    await adapter.turn(ask({ onText: () => {} }), { apiKey: KEY });
    expect(seen).toHaveLength(2);
    expect(JSON.stringify(seen)).not.toMatch(/another-|gateway/i);
    expect(process.env.OPENAI_CUSTOM_HEADERS).toContain("another-secret");
  });

  it("prints nothing of its own, whatever the environment asks for", async () => {
    vi.stubEnv("OPENAI_LOG", "debug");
    const settings: { logger?: object; logLevel?: string }[] = [];
    await withClientsNoted((options) => settings.push(options));
    const printed = (["debug", "info", "warn", "error", "log"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    replies.push(completion({ content: "Hello." }));
    await adapter.chat(question(), { apiKey: KEY });
    for (const write of Object.values(settings[0]!.logger!)) (write as (text: string) => void)(KEY);
    expect(printed.flatMap((spy) => spy.mock.calls)).toEqual([]);
    expect(settings[0]!.logLevel).toBe("off");
  });

  it.skipIf(process.platform === "win32")("uses the Entra sign-in of the Azure CLI, asks it for the Foundry scope, and keeps the token until it is due", async () => {
    const asked = join(folder, "asked");
    standInAzureCli(`echo "$@" >> '${asked}'\necho '{"accessToken":"${ENTRA_TOKEN}","expires_on":${Math.floor(Date.now() / 1000) + 3600}}'`);
    replies.push(completion({ content: "one" }), completion({ content: "two" }));
    await adapter.chat(question(), {});
    await adapter.chat(question(), {});
    expect(seen.map((request) => request.headers.authorization)).toEqual([`Bearer ${ENTRA_TOKEN}`, `Bearer ${ENTRA_TOKEN}`]);
    const calls = readFileSync(asked, "utf8").trim().split("\n");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("https://ai.azure.com");
  });

  it.skipIf(process.platform === "win32")("says how to sign in when there is no sign-in, sending nothing, and tries again next time", async () => {
    standInAzureCli(`echo "ERROR: ${KEY} Please run 'az login'" >&2; exit 1`);
    expect(await failureOf(adapter.chat(question(), {}))).toMatch(/^azure\/my-gpt: no usable Microsoft Entra sign-in was found; sign in with az login/);
    expect(await failureOf(adapter.listModels({ ...provider, include: [MODEL] }, {}, 5000))).toMatch(/no usable Microsoft Entra sign-in/);
    expect(seen).toEqual([]);
    standInAzureCli(`echo '{"accessToken":"${ENTRA_TOKEN}","expires_on":${Math.floor(Date.now() / 1000) + 3600}}'`);
    expect(await adapter.listModels({ ...provider, include: [MODEL] }, {}, 5000)).toEqual([MODEL]);
  });
});

describe("requests", () => {
  it("sends tools, results and images, and reads calls and usage back", async () => {
    replies.push(completion({ content: "Reading.", tool_calls: [{ id: "t2", type: "function", function: { name: "read_file", arguments: '{"path":"b"}' } }] }, "tool_calls"));
    const used: unknown[] = [];
    const turn = await adapter.turn(
      ask({
        tools,
        temperature: 0.2,
        onUsage: (usage) => used.push(usage),
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "What?", images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }] },
          { role: "assistant", content: null, toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"a"}' }] },
          { role: "tool", toolCallId: "t1", content: "text of a" },
        ],
      }),
      { apiKey: KEY },
    );
    const usage = { inputTokens: 10, outputTokens: 5 };
    expect(turn).toEqual({ content: "Reading.", toolCalls: [{ id: "t2", name: "read_file", arguments: '{"path":"b"}' }], usage });
    expect(used).toEqual([usage]);
    expect(seen[0]!.body).toEqual({
      model: MODEL,
      max_completion_tokens: 4096,
      tools: [{ type: "function", function: tools[0] }],
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }, { type: "text", text: "What?" }] },
        { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }] },
        { role: "tool", tool_call_id: "t1", content: "text of a" },
      ],
    });
  });

  it("asks for JSON, and refuses an image type it cannot send", async () => {
    replies.push(completion({ content: "{}" }));
    await adapter.chat({ ...question(), json: true }, { apiKey: KEY });
    expect(seen[0]!.body).toMatchObject({ response_format: { type: "json_object" }, messages: [{ role: "system", content: expect.stringMatching(/one JSON object/) }, hello] });
    const picture = { ...hello, images: [{ mediaType: "image/svg+xml", base64: "PHN2Zz4=" }] };
    expect(await failureOf(adapter.turn(ask({ messages: [picture] }), { apiKey: KEY }))).toMatch(/not image\/svg\+xml/);
    expect(seen).toHaveLength(1);
  });
});

describe("streaming", () => {
  it("passes text on as it comes, joins a tool call and reports usage", async () => {
    const part = (args: string, start = {}) => ({ tool_calls: [{ index: 0, ...start, function: { arguments: args, ...(Object.keys(start).length ? { name: "read_file" } : {}) } }] });
    replies.push(
      stream([
        chunk({ role: "assistant", content: "Hel" }),
        chunk({ content: "lo" }),
        chunk(part('{"path":', { id: "t1", type: "function" })),
        chunk(part('"a"}')),
        chunk({}, "tool_calls"),
        { ...chunk({}), choices: [], usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37, prompt_tokens_details: { cached_tokens: 20 } } },
      ]),
    );
    const heard: string[] = [];
    const used: unknown[] = [];
    const turn = await adapter.turn(ask({ tools, onText: (text) => heard.push(text), onUsage: (usage) => used.push(usage) }), { apiKey: KEY });
    const usage = { inputTokens: 30, outputTokens: 7, cacheReadTokens: 20 };
    expect(seen[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(heard.join("")).toBe("Hello");
    expect(turn).toEqual({ content: "Hello", toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"a"}' }], usage });
    expect(used).toEqual([usage]);
  });

  it("does not take a stream that was cut off for a whole reply", async () => {
    replies.push(stream([chunk({ role: "assistant", content: "Hel" })], "cut"));
    expect(await failureOf(adapter.turn(ask({ onText: () => {} }), { apiKey: KEY }))).toMatch(/ended before a finish reason/);
  });

  it("stops at once when asked, and at its time limit", async () => {
    const opening = [chunk({ role: "assistant", content: "Hel" })];
    replies.push(stream(opening, "open"), stream(opening, "open"));
    const stop = new AbortController();
    expect(await failureOf(adapter.turn(ask({ signal: stop.signal, onText: () => stop.abort() }), { apiKey: KEY }))).toMatch(/: stopped$/);
    expect(await failureOf(adapter.turn(ask({ timeoutMs: 200, onText: () => {} }), { apiKey: KEY }))).toMatch(/: no reply within 200 ms$/);
  });
});

describe("stopping", () => {
  it.skipIf(process.platform === "win32")("does not wait for a sign-in that takes its time, and makes no client with a token that comes later", async () => {
    let made = 0;
    await withClientsNoted(() => made++);
    standInAzureCli(`sleep 1\necho '{"accessToken":"${ENTRA_TOKEN}","expires_on":${Math.floor(Date.now() / 1000) + 3600}}'\ntouch '${join(folder, "answered")}'`);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = performance.now();
    expect(await failureOf(adapter.chat({ ...question(), signal: stop.signal }, {}))).toMatch(/: stopped$/);
    expect(performance.now() - started).toBeLessThan(900);
    await vi.waitFor(() => expect(existsSync(join(folder, "answered"))).toBe(true), { timeout: 5000 });
    replies.push(completion({ content: "next" }));
    expect(await adapter.chat(question(), {})).toBe("next");
    expect(made).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it("passes on no text and no usage that its client still sends after the stop", async () => {
    let stop = new AbortController();
    const reported: unknown[] = [];
    const usage = { prompt_tokens: 1, completion_tokens: 1 };
    const late = { choices: [{ finish_reason: "stop", message: { content: "late" } }], usage };
    let sent = 0;
    const answerAfterStop = async () => {
      stop.abort();
      sent++;
      return late;
    };
    const stream = () => {
      const listeners: Record<string, ((value: unknown) => void)[]> = { content: [], chunk: [] };
      return {
        on: (name: string, listener: (value: unknown) => void) => listeners[name]!.push(listener),
        finalChatCompletion: async () => {
          const completed = await answerAfterStop();
          for (const listener of listeners.content!) listener("late");
          for (const listener of listeners.chunk!) listener({ choices: [], usage });
          return completed;
        },
      };
    };
    vi.doMock("openai", async (importOriginal) => ({
      ...(await importOriginal<typeof import("openai")>()),
      default: class {
        chat = { completions: { create: answerAfterStop, stream } };
      },
    }));
    vi.resetModules();
    adapter = (await import("../src/index.js")).adapter;
    const onUsage = (value: unknown) => reported.push(value);
    for (const onText of [undefined, (text: string) => reported.push(text)]) {
      stop = new AbortController();
      const stopped = ask({ signal: stop.signal, onUsage, ...(onText ? { onText } : {}) });
      expect(await failureOf(adapter.turn(stopped, { apiKey: KEY }))).toMatch(/: stopped$/);
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(sent).toBe(2);
    expect(reported).toEqual([]);
  });
});

describe("failures", () => {
  it("gives the status and code, says what to do about access, and never repeats the service's words", async () => {
    replies.push(json(401, { error: { code: "PermissionDenied", message: KEY } }), json(404, { error: { code: "DeploymentNotFound", message: KEY } }));
    expect(await failureOf(adapter.chat(question(), { apiKey: KEY }))).toMatch(/^azure\/my-gpt: HTTP 401 PermissionDenied: the sign-in was refused or may not use this deployment/);
    expect(await failureOf(adapter.chat(question(), { apiKey: KEY }))).toBe("azure/my-gpt: HTTP 404 DeploymentNotFound");
  });

  it("does not follow a redirect, so that neither a key nor a message goes elsewhere", async () => {
    replies.push(elsewhere);
    expect(await failureOf(adapter.chat(question(), { apiKey: KEY }))).toMatch(/^azure\/my-gpt: HTTP 307/);
    expect(seen.map((request) => request.url)).not.toContain("/elsewhere");
  });

  it("says when nothing answers at the address", async () => {
    expect(await failureOf(adapter.chat({ ...question(), provider: { ...provider, baseUrl: "http://127.0.0.1:9" } }, { apiKey: KEY }))).toMatch(/: could not connect to the API$/);
  });

  it("does not pass on a filtered or refused reply, or a tool call cut off by the token limit", async () => {
    const call = { id: "t", type: "function", function: { name: "read_file", arguments: "{" } };
    replies.push(completion({ content: "part" }, "content_filter"), completion({ refusal: "no" }), completion({ tool_calls: [call] }, "length"));
    expect(await failureOf(adapter.turn(ask(), { apiKey: KEY }))).toMatch(/refused this request \(content filter\)/);
    expect(await failureOf(adapter.turn(ask(), { apiKey: KEY }))).toMatch(/refused this request \(refusal\)/);
    expect(await failureOf(adapter.turn(ask({ tools }), { apiKey: KEY }))).toMatch(/incomplete/);
  });

  it("asks for the names of the deployments, since they cannot be listed", async () => {
    expect(await failureOf(adapter.listModels(provider, { apiKey: KEY }, 1000))).toMatch(/include/);
  });
});
