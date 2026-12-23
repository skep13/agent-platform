import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttp2Server, type ServerHttp2Session } from "node:http2";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BedrockClient } from "@aws-sdk/client-bedrock";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import type { ProviderAdapter } from "../../core/src/adapters.js";
import { adapter, type AgentMessage, type ProviderInfo, type TurnRequest } from "../src/index.js";

const KEY_ID = "AKIAFAKEFAKEFAKEFAKE";
const SECRET = "fake-secret-access-key-for-tests";
const BEDROCK_KEY = "fake-bedrock-api-key";
const CLAUDE = "us.anthropic.claude-test-v1:0";
const NOVA = "amazon.nova-test-v1:0";

interface Seen {
  url: string;
  authorization: string;
  headers: IncomingMessage["headers"];
  body: any;
}

type Reply = (res: ServerResponse) => void;

const seen: Seen[] = [];
const replies: Reply[] = [];
const sessions = new Set<ServerHttp2Session>();
let home: string;
let runtime: Server;
let control: Server;
let provider: ProviderInfo;
let controlAddress: string;

const addressOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function answer(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    seen.push({ url: req.url ?? "", authorization: String(req.headers.authorization ?? ""), headers: { ...req.headers }, body: text ? JSON.parse(text) : null });
    (replies.shift() ?? json(500, { message: "no reply queued" }))(res);
  });
}

function json(status: number, body: unknown, type?: string): Reply {
  return (res) => {
    res.writeHead(status, { "content-type": "application/json", ...(type ? { "x-amzn-errortype": type } : {}) });
    res.end(JSON.stringify(body));
  };
}

function frame(headers: Record<string, string>, payload: unknown): Buffer {
  const encodedHeaders = Buffer.concat(
    Object.entries(headers).map(([name, value]) => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(Buffer.byteLength(value));
      return Buffer.concat([Buffer.from([Buffer.byteLength(name)]), Buffer.from(name), Buffer.from([7]), length, Buffer.from(value)]);
    }),
  );
  const body = Buffer.from(JSON.stringify(payload));
  const prelude = Buffer.alloc(8);
  prelude.writeUInt32BE(16 + encodedHeaders.length + body.length, 0);
  prelude.writeUInt32BE(encodedHeaders.length, 4);
  const checksum = (bytes: Buffer) => {
    const out = Buffer.alloc(4);
    out.writeUInt32BE(crc32(bytes));
    return out;
  };
  const start = Buffer.concat([prelude, checksum(prelude), encodedHeaders, body]);
  return Buffer.concat([start, checksum(start)]);
}

const event = (type: string, payload: unknown) => frame({ ":message-type": "event", ":event-type": type, ":content-type": "application/json" }, payload);
const failure = (type: string) => frame({ ":message-type": "exception", ":exception-type": type, ":content-type": "application/json" }, { message: SECRET });

function stream(frames: Buffer[], open = false): Reply {
  return (res) => {
    res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
    for (const bytes of frames) res.write(bytes);
    if (!open) res.end();
  };
}

function converse(content: unknown[], stopReason = "end_turn", usage: Record<string, number> = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }): Reply {
  return json(200, { output: { message: { role: "assistant", content } }, stopReason, usage, metrics: { latencyMs: 1 } });
}

const hello = { role: "user" as const, content: "Hi" };
const ask = (extra: Partial<TurnRequest> = {}): TurnRequest => ({ provider, model: CLAUDE, messages: [hello], ...extra });

async function failureOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(() => undefined, (e: Error) => e);
  expect(error).toBeInstanceOf(Error);
  expect(`${error!.message}\n${error!.stack}\n${JSON.stringify(error)}`).not.toContain(SECRET);
  return error!.message;
}

beforeAll(async () => {
  runtime = createHttp2Server((req, res) => answer(req as unknown as IncomingMessage, res as unknown as ServerResponse)) as unknown as Server;
  runtime.on("session", (session: ServerHttp2Session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
  });
  control = createHttpServer(answer) as unknown as Server;
  for (const server of [runtime, control]) await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  provider = { id: "aws", baseUrl: addressOf(runtime), region: "eu-west-1" };
  controlAddress = addressOf(control);
});

afterAll(() => {
  for (const session of sessions) session.destroy();
  runtime.close();
  control.close();
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  seen.length = 0;
  replies.length = 0;
  home = mkdtempSync(join(tmpdir(), "annex-bedrock-"));
  mkdirSync(join(home, ".aws"));
  for (const name of Object.keys(process.env).filter((key) => key.startsWith("AWS_"))) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AWS_EC2_METADATA_DISABLED", "true");
  vi.stubEnv("AWS_ACCESS_KEY_ID", KEY_ID);
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", SECRET);
});

afterEach(() => {
  expect(vi.mocked(console.warn).mock.calls, "nothing the AWS client warns about is printed").toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("matches what the core expects of an adapter", () => {
  const checked: ProviderAdapter = adapter;
  expect(typeof checked.turn).toBe("function");
});

describe("signing in", () => {
  it("signs for the region with the keys the AWS client finds, and never sends the secret", async () => {
    replies.push(converse([{ text: "Hello." }]));
    expect(await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {})).toBe("Hello.");
    expect(seen[0]!.url).toBe(`/model/${encodeURIComponent(CLAUDE)}/converse`);
    expect(seen[0]!.authorization).toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=${KEY_ID}/\\d{8}/eu-west-1/bedrock/aws4_request`));
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  it("uses the named profile over keys and a Bedrock key in the environment", async () => {
    writeFileSync(join(home, ".aws/credentials"), `[work]\naws_access_key_id = AKIAWORKWORKWORKWORK\naws_secret_access_key = ${SECRET}\n`);
    vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "someone-elses-key");
    replies.push(converse([{ text: "ok" }]));
    await adapter.chat({ provider: { ...provider, profile: "work" }, model: CLAUDE, messages: [hello] }, {});
    expect(seen[0]!.authorization).toContain("Credential=AKIAWORKWORKWORKWORK/");
  });

  it("sends a named Bedrock key as a bearer token", async () => {
    replies.push(converse([{ text: "ok" }]));
    await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, { apiKey: BEDROCK_KEY });
    expect(seen[0]!.authorization).toBe(`Bearer ${BEDROCK_KEY}`);
  });

  it("ignores an address set in the environment", async () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "http://127.0.0.1:9");
    vi.stubEnv("AWS_ENDPOINT_URL_BEDROCK_RUNTIME", "http://127.0.0.1:9");
    replies.push(converse([{ text: "ok" }]));
    expect(await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {})).toBe("ok");
  });

  it("takes no header, address or key from the environment when a key is named", async () => {
    const settings = {
      AWS_ENDPOINT_URL: "http://127.0.0.1:9/another-address",
      AWS_ENDPOINT_URL_BEDROCK: "http://127.0.0.1:9/another-address",
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: "http://127.0.0.1:9/another-address",
      AWS_BEARER_TOKEN_BEDROCK: "another-key",
      AWS_ACCESS_KEY_ID: "another-key",
      AWS_SECRET_ACCESS_KEY: "another-key",
      AWS_SESSION_TOKEN: "another-key",
      AWS_AUTH_SCHEME_PREFERENCE: "sigv4",
      AWS_PROFILE: "another-profile",
      AWS_ACCOUNT_ID: "another-account",
      AWS_REGION: "another-region",
      AWS_DEFAULT_REGION: "another-region",
      AWS_SDK_UA_APP_ID: "another-app",
      AWS_EXECUTION_ENV: "another-place",
      AWS_LAMBDA_FUNCTION_NAME: "another-function",
      _X_AMZN_TRACE_ID: "another-trace",
      AWS_USE_DUALSTACK_ENDPOINT: "true",
    };
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    replies.push(converse([{ text: "ok" }]), json(200, { modelSummaries: [] }), json(200, { inferenceProfileSummaries: [] }));
    await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, { apiKey: BEDROCK_KEY });
    await adapter.listModels({ ...provider, baseUrl: controlAddress }, { apiKey: BEDROCK_KEY }, 3000);
    expect(seen.map((request) => request.authorization)).toEqual(Array(3).fill(`Bearer ${BEDROCK_KEY}`));
    expect(JSON.stringify(seen)).not.toMatch(/another-/);
  });

  it("still calls the address of the region when a profile asks for dual-stack", async () => {
    writeFileSync(join(home, ".aws/config"), "[profile work]\nuse_dualstack_endpoint = true\n");
    writeFileSync(join(home, ".aws/credentials"), `[work]\naws_access_key_id = ${KEY_ID}\naws_secret_access_key = ${SECRET}\n`);
    replies.push(converse([{ text: "ok" }]));
    expect(await adapter.chat({ provider: { ...provider, profile: "work" }, model: CLAUDE, messages: [hello] }, {})).toBe("ok");
  });

  describe("when FIPS addresses are asked for", () => {
    const FIPS = "use_fips_endpoint = true\n";
    const inEnvironment = "AWS_USE_FIPS_ENDPOINT is true in the environment";
    const inProfile = (name: string) => `use_fips_endpoint is true in the AWS profile "${name}"`;
    const setUp = (files: Record<string, string>, variables: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
      for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value.replace("~", home));
    };

    it.each<[string, Record<string, string>, Record<string, string>, string | undefined, string]>([
      ["the variable", {}, { AWS_USE_FIPS_ENDPOINT: "true" }, undefined, inEnvironment],
      ["the variable in capitals", {}, { AWS_USE_FIPS_ENDPOINT: "TRUE" }, undefined, inEnvironment],
      ["the variable with spaces around it", {}, { AWS_USE_FIPS_ENDPOINT: " true " }, undefined, inEnvironment],
      ["the provider's profile", { ".aws/config": `[profile work]\n${FIPS}` }, {}, "work", inProfile("work")],
      ["a profile in mixed case", { ".aws/config": "[profile work]\nuse_fips_endpoint=True\n" }, {}, "work", inProfile("work")],
      ["the default profile", { ".aws/config": `[default]\n${FIPS}` }, {}, undefined, inProfile("default")],
      ["the profile AWS_PROFILE names", { ".aws/config": `[profile other]\n${FIPS}` }, { AWS_PROFILE: "other" }, undefined, inProfile("other")],
      ["the credentials file", { ".aws/credentials": `[work]\n${FIPS}` }, {}, "work", inProfile("work")],
      ["a configuration file kept elsewhere", { "moved-config": `[default]\n${FIPS}` }, { AWS_CONFIG_FILE: "~/moved-config" }, undefined, inProfile("default")],
      ["a credentials file kept elsewhere", { "moved-credentials": `[default]\n${FIPS}` }, { AWS_SHARED_CREDENTIALS_FILE: "~/moved-credentials" }, undefined, inProfile("default")],
      ["a profile, with a variable AWS's client cannot read", { ".aws/config": `[default]\n${FIPS}` }, { AWS_USE_FIPS_ENDPOINT: "FALSE" }, undefined, inProfile("default")],
    ])("neither starts nor sends, and names the setting: %s", async (_case, files, variables, profile, found) => {
      setUp(files, variables);
      const asked = { ...provider, ...(profile ? { profile } : {}) };
      const why = `${found}, but this kind of provider cannot use AWS's FIPS addresses, so nothing was sent; if you must use FIPS, remove this provider, and if not, turn that setting off`;
      for (const credentials of [{}, { apiKey: BEDROCK_KEY }]) {
        expect(await failureOf(adapter.chat({ provider: asked, model: CLAUDE, messages: [hello] }, credentials))).toBe(`aws/${CLAUDE}: ${why}`);
        expect(await failureOf(adapter.turn(ask({ provider: asked, onText: () => {} }), credentials))).toBe(`aws/${CLAUDE}: ${why}`);
        expect(await failureOf(adapter.listModels({ ...asked, baseUrl: controlAddress }, credentials, 3000))).toBe(`aws: ${why}`);
        expect(await failureOf(adapter.listModels({ ...asked, include: [CLAUDE] }, credentials, 3000))).toBe(`aws: ${why}`);
      }
      expect(seen).toEqual([]);
    });

    it.each<[string, Record<string, string>, Record<string, string>]>([
      ["another profile asks", { ".aws/config": `[profile other]\n${FIPS}` }, {}],
      ["the variable switches it off", { ".aws/config": `[default]\n${FIPS}` }, { AWS_USE_FIPS_ENDPOINT: "false" }],
      ["the configuration file switches off what the credentials file asks", { ".aws/config": "[default]\nuse_fips_endpoint = false\n", ".aws/credentials": `[default]\n${FIPS}` }, {}],
    ])("sends as usual when %s", async (_case, files, variables) => {
      setUp(files, variables);
      replies.push(converse([{ text: "ok" }]));
      expect(await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {})).toBe("ok");
    });

    it("starts no request when the caller stops while the setting is looked up", async () => {
      vi.stubEnv("AWS_USE_FIPS_ENDPOINT", "false");
      const send = vi.spyOn(BedrockRuntimeClient.prototype, "send");
      const stop = new AbortController();
      const work = failureOf(adapter.chat({ provider, model: CLAUDE, messages: [hello], signal: stop.signal }, {}));
      stop.abort();
      expect(await work).toMatch(/: stopped$/);
      await new Promise((done) => setTimeout(done, 20));
      expect(send).not.toHaveBeenCalled();
    });

    it("notices a profile that starts to ask while the core runs", async () => {
      setUp({ ".aws/config": "[default]\nuse_fips_endpoint = false\n" }, {});
      replies.push(converse([{ text: "ok" }]));
      await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {});
      setUp({ ".aws/config": `[default]\n${FIPS}` }, {});
      expect(await failureOf(adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {}))).toContain(inProfile("default"));
      expect(seen).toHaveLength(1);
    });
  });

  it("says how to sign in when there is no sign-in, sending nothing", async () => {
    vi.stubEnv("AWS_ACCESS_KEY_ID", undefined);
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", undefined);
    expect(await failureOf(adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {}))).toMatch(/^aws\/.*: no usable AWS sign-in was found; sign in with aws login/);
    expect(await failureOf(adapter.listModels({ ...provider, include: [CLAUDE] }, {}, 2000))).toMatch(/no usable AWS sign-in/);
    expect(seen).toEqual([]);
  });
});

describe("what is sent", () => {
  it("puts system text apart, merges neighbours of one role, and marks the cache only for Claude", async () => {
    replies.push(converse([{ text: "a" }]), converse([{ text: "b" }]));
    const messages: AgentMessage[] = [{ role: "system", content: "Be brief." }, hello, { role: "user", content: "And?" }, { role: "assistant", content: "" }];
    await adapter.turn(ask({ messages, temperature: 0.4 }), {});
    await adapter.turn(ask({ messages, temperature: 0.4, model: NOVA, maxTokens: 9 }), {});
    const said = [{ text: "Hi" }, { text: "And?" }];
    expect(seen[0]!.body).toEqual({ system: [{ text: "Be brief." }], messages: [{ role: "user", content: [...said, { cachePoint: { type: "default" } }] }], inferenceConfig: { maxTokens: 4096 } });
    expect(seen[1]!.body).toEqual({ system: [{ text: "Be brief." }], messages: [{ role: "user", content: said }], inferenceConfig: { maxTokens: 9, temperature: 0.4 } });
  });

  it("sends images as bytes, and refuses a type Bedrock does not take", async () => {
    replies.push(converse([{ text: "A cat." }]));
    const picture = (mediaType: string) => [{ role: "user" as const, content: "What?", images: [{ mediaType, base64: "iVBORw0KGgo=" }] }];
    await adapter.chat({ provider, model: NOVA, messages: picture("image/png") }, {});
    expect(seen[0]!.body.messages[0].content).toEqual([{ image: { format: "png", source: { bytes: "iVBORw0KGgo=" } } }, { text: "What?" }]);
    expect(await failureOf(adapter.chat({ provider, model: NOVA, messages: picture("image/svg+xml") }, {}))).toMatch(/not image\/svg\+xml/);
    expect(seen).toHaveLength(1);
  });

  it("asks for one JSON object in the system text", async () => {
    replies.push(converse([{ text: "{}" }]));
    await adapter.chat({ provider, model: NOVA, json: true, messages: [hello] }, {});
    expect(seen[0]!.body.system[0].text).toMatch(/one JSON object/);
  });
});

const tools = [{ name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } }];

describe("tools", () => {
  it("sends tools and results, and reads calls back", async () => {
    replies.push(converse([{ text: "Reading." }, { toolUse: { toolUseId: "t2", name: "read_file", input: { path: "b" } } }], "tool_use"));
    const messages: AgentMessage[] = [
      hello,
      { role: "assistant", content: null, toolCalls: [{ id: "t0", name: "read_file", arguments: '{"path":"a"}' }, { id: "t1", name: "read_file", arguments: "broken" }] },
      { role: "tool", toolCallId: "t0", content: "text of a" },
      { role: "tool", toolCallId: "t1", content: "" },
    ];
    const turn = await adapter.turn(ask({ model: NOVA, tools, messages }), {});
    expect(turn).toEqual({ content: "Reading.", toolCalls: [{ id: "t2", name: "read_file", arguments: '{"path":"b"}' }], usage: { inputTokens: 10, outputTokens: 5 } });
    expect(seen[0]!.body.toolConfig).toEqual({ tools: [{ toolSpec: { name: "read_file", description: "Read a file", inputSchema: { json: tools[0]!.parameters } } }] });
    expect(seen[0]!.body.messages.slice(1)).toEqual([
      { role: "assistant", content: [{ toolUse: { toolUseId: "t0", name: "read_file", input: { path: "a" } } }, { toolUse: { toolUseId: "t1", name: "read_file", input: { arguments: "broken" } } }] },
      { role: "user", content: [{ toolResult: { toolUseId: "t0", content: [{ text: "text of a" }] } }, { toolResult: { toolUseId: "t1", content: [{ text: "(no output)" }] } }] },
    ]);
  });

  it("gives reasoning back unchanged with its tool call, and leaves it out once an earlier message changed", async () => {
    const reasoning = [{ reasoningContent: { reasoningText: { text: "Hm.", signature: "sig" } } }, { reasoningContent: { redactedContent: "AAEC" } }];
    const use = { toolUse: { toolUseId: "t1", name: "read_file", input: { path: "a" } } };
    replies.push(converse([...reasoning, use], "tool_use"), converse([{ text: "done" }]), converse([{ text: "done" }]));
    const first = await adapter.turn(ask({ tools }), {});
    const toolCalls = JSON.parse(JSON.stringify(first.toolCalls));
    const next = (opening: string): AgentMessage[] => [{ role: "user", content: opening }, { role: "assistant", content: first.content, toolCalls }, { role: "tool", toolCallId: "t1", content: "x" }];
    await adapter.turn(ask({ tools, messages: next("Hi") }), {});
    await adapter.turn(ask({ tools, messages: next("Changed") }), {});
    expect(seen[1]!.body.messages[1].content).toEqual([...reasoning, use]);
    expect(seen[2]!.body.messages[1].content).toEqual([use]);
  });
});

const usageEvent = event("metadata", { usage: { inputTokens: 3, outputTokens: 7, totalTokens: 110, cacheReadInputTokens: 60, cacheWriteInputTokens: 40 }, metrics: { latencyMs: 1 } });

describe("streaming", () => {
  it("passes text on as it comes, joins a tool call and reports all input tokens", async () => {
    replies.push(
      stream([
        event("messageStart", { role: "assistant" }),
        event("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hel" } }),
        event("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "lo" } }),
        event("contentBlockStart", { contentBlockIndex: 1, start: { toolUse: { toolUseId: "t1", name: "read_file" } } }),
        event("contentBlockDelta", { contentBlockIndex: 1, delta: { toolUse: { input: '{"path":' } } }),
        event("contentBlockDelta", { contentBlockIndex: 1, delta: { toolUse: { input: '"a"}' } } }),
        event("messageStop", { stopReason: "tool_use" }),
        usageEvent,
      ]),
    );
    const heard: string[] = [];
    const used: unknown[] = [];
    const turn = await adapter.turn(ask({ tools, onText: (t) => heard.push(t), onUsage: (u) => used.push(u) }), {});
    const usage = { inputTokens: 103, outputTokens: 7, cacheReadTokens: 60, cacheWriteTokens: 40 };
    expect(seen[0]!.url).toMatch(/\/converse-stream$/);
    expect(heard).toEqual(["Hel", "lo"]);
    expect(turn).toEqual({ content: "Hello", toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"a"}' }], usage });
    expect(used).toEqual([usage]);
  });

  it("names a failure that comes in the middle of a stream by its status", async () => {
    replies.push(stream([event("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hel" } }), failure("throttlingException")]));
    expect(await failureOf(adapter.turn(ask({ onText: () => {} }), {}))).toBe(`aws/${CLAUDE}: HTTP 429 ThrottlingException`);
  });

  it("does not take a stream that was cut off for a whole reply", async () => {
    replies.push(stream([event("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hel" } })]));
    expect(await failureOf(adapter.turn(ask({ onText: () => {} }), {}))).toMatch(/ended before a stop reason/);
  });

  it("stops at once when asked, and at its time limit", async () => {
    const opening = [event("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hel" } })];
    replies.push(stream(opening, true), stream(opening, true));
    const stop = new AbortController();
    expect(await failureOf(adapter.turn(ask({ signal: stop.signal, onText: () => stop.abort() }), {}))).toMatch(/: stopped$/);
    expect(await failureOf(adapter.turn(ask({ timeoutMs: 200, onText: () => {} }), {}))).toMatch(/: no reply within 200 ms$/);
    await vi.waitFor(() => expect(sessions.size).toBe(0));
  });
});

describe("stopping", () => {
  it.skipIf(process.platform === "win32")("does not wait for a sign-in that takes its time", async () => {
    writeFileSync(join(home, ".aws/config"), "[profile slow]\ncredential_process = sleep 3\n");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = performance.now();
    expect(await failureOf(adapter.turn(ask({ provider: { ...provider, profile: "slow" }, signal: stop.signal }), {}))).toMatch(/: stopped$/);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(seen).toEqual([]);
  });

  it("reports nothing from a reply that comes after the stop", async () => {
    const stop = new AbortController();
    const reported: unknown[] = [];
    let answerLate = () => {};
    vi.spyOn(BedrockRuntimeClient.prototype, "send").mockImplementation((() => new Promise((resolve) => {
      answerLate = () => resolve({ output: { message: { content: [{ text: "late" }] } }, stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } });
    })) as never);
    const work = failureOf(adapter.turn(ask({ signal: stop.signal, onUsage: (usage) => reported.push(usage) }), {}));
    await vi.waitFor(() => expect(BedrockRuntimeClient.prototype.send).toHaveBeenCalled());
    stop.abort();
    answerLate();
    expect(await work).toMatch(/: stopped$/);
    await new Promise((done) => setTimeout(done, 20));
    expect(reported).toEqual([]);
  });

  it("closes each client once its call ends, whether it worked or not", async () => {
    const runtimeClosed = vi.spyOn(BedrockRuntimeClient.prototype, "destroy");
    const controlClosed = vi.spyOn(BedrockClient.prototype, "destroy");
    replies.push(converse([{ text: "ok" }]), json(400, {}, "ValidationException"), json(200, { modelSummaries: [] }), json(200, { inferenceProfileSummaries: [] }));
    await adapter.turn(ask(), {});
    expect(runtimeClosed).toHaveBeenCalledTimes(1);
    await failureOf(adapter.turn(ask(), {}));
    expect(runtimeClosed).toHaveBeenCalledTimes(2);
    await adapter.listModels({ ...provider, baseUrl: controlAddress }, {}, 3000);
    expect(controlClosed).toHaveBeenCalledTimes(1);
  });
});

describe("failures", () => {
  it("gives the status and name, says what to do about access, and never repeats the service's words", async () => {
    replies.push(json(403, { message: SECRET }, "AccessDeniedException"), json(400, { message: SECRET }, "ValidationException"));
    expect(await failureOf(adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {}))).toMatch(/: HTTP 403 AccessDeniedException: the sign-in was refused, or it may not use this model in this region/);
    expect(await failureOf(adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {}))).toBe(`aws/${CLAUDE}: HTTP 400 ValidationException`);
  });

  it("tries again when the service is busy", async () => {
    replies.push(json(429, { message: "slow down" }, "ThrottlingException"), converse([{ text: "ok" }]));
    expect(await adapter.chat({ provider, model: CLAUDE, messages: [hello] }, {})).toBe("ok");
  });

  it("says when nothing answers at the address", async () => {
    expect(await failureOf(adapter.chat({ provider: { ...provider, baseUrl: "http://127.0.0.1:9" }, model: CLAUDE, messages: [hello] }, {}))).toMatch(/: the connection to the API failed$/);
  });

  it.each([
    ["guardrail_intervened", /the model refused/],
    ["content_filtered", /the model refused/],
    ["model_context_window_exceeded", /context window/],
    ["malformed_tool_use", /was stopped \(malformed_tool_use\)/],
  ])("does not pass on a reply that ended with %s", async (reason, words) => {
    replies.push(converse([{ text: "part" }], reason));
    expect(await failureOf(adapter.turn(ask(), {}))).toMatch(words);
  });

  it("does not pass on a tool call cut off by the token limit", async () => {
    replies.push(converse([{ toolUse: { toolUseId: "t", name: "read_file", input: {} } }], "max_tokens"));
    expect(await failureOf(adapter.turn(ask({ tools }), {}))).toMatch(/incomplete/);
  });
});

describe("the model list", () => {
  it("offers text models that can be called directly or through an inference profile", async () => {
    const model = (modelId: string, inferenceTypesSupported: string[], status = "ACTIVE") => ({ modelId, modelArn: `arn:aws:bedrock:eu-west-1::foundation-model/${modelId}`, inferenceTypesSupported, modelLifecycle: { status } });
    const profile = (inferenceProfileId: string, to: string) => ({ inferenceProfileId, inferenceProfileName: "n", inferenceProfileArn: "a", status: "ACTIVE", type: "SYSTEM_DEFINED", models: [{ modelArn: `arn:aws:bedrock:eu-central-1::foundation-model/${to}` }] });
    replies.push(
      json(200, { modelSummaries: [model(NOVA, ["ON_DEMAND"]), model("anthropic.claude-new", ["INFERENCE_PROFILE"]), model("old.model", ["ON_DEMAND"], "LEGACY")] }),
      json(200, { inferenceProfileSummaries: [profile("eu.anthropic.claude-new", "anthropic.claude-new")], nextToken: "more" }),
      json(200, { inferenceProfileSummaries: [profile("eu.picture-model", "picture-model")] }),
    );
    expect(await adapter.listModels({ ...provider, baseUrl: controlAddress }, {}, 3000)).toEqual([NOVA, "eu.anthropic.claude-new"]);
    expect(seen[0]!.url).toBe("/foundation-models?byOutputModality=TEXT");
  });

  it("leaves out profiles that may run outside the area of the region, unless include names them", async () => {
    const id = "anthropic.claude-new";
    const profile = (inferenceProfileId: string, ...regions: string[]) => ({ inferenceProfileId, status: "ACTIVE", type: "SYSTEM_DEFINED", models: regions.map((region) => ({ modelArn: `arn:aws:bedrock:${region}::foundation-model/${id}` })) });
    const inferenceProfileSummaries = [
      profile(`eu.${id}`, "eu-west-1", "eu-north-1"),
      profile(`us.${id}`, "us-east-1", "us-west-2"),
      profile(`us-gov.${id}`, "us-gov-west-1"),
      profile(`apac.${id}`, "ap-south-1"),
      profile(`global.${id}`, "eu-west-1", ""),
      profile(`global.named-only.${id}`, "eu-west-1"),
      profile(`mixed.${id}`, "eu-west-1", "us-east-1"),
    ];
    const listed = async (region: string) => {
      replies.push(json(200, { modelSummaries: [{ modelId: id, inferenceTypesSupported: ["INFERENCE_PROFILE"] }] }), json(200, { inferenceProfileSummaries }));
      return adapter.listModels({ ...provider, region, baseUrl: controlAddress }, {}, 3000);
    };
    expect(await listed("eu-west-1")).toEqual([`eu.${id}`]);
    expect(await listed("us-east-1")).toEqual([`us.${id}`]);
    expect(await listed("us-gov-west-1")).toEqual([`us-gov.${id}`]);
    expect(await adapter.listModels({ ...provider, include: [`global.${id}`] }, {}, 2000)).toEqual([`global.${id}`]);
  });

  it("asks the region's own Bedrock address, not the one models run on", async () => {
    const asked: string[] = [];
    vi.spyOn(BedrockClient.prototype, "send").mockImplementation(async function (this: BedrockClient) {
      asked.push((await this.config.endpoint!()).hostname);
      return {};
    } as never);
    await adapter.listModels({ ...provider, baseUrl: "https://bedrock-runtime.eu-west-1.amazonaws.com" }, {}, 3000);
    expect(new Set(asked)).toEqual(new Set(["bedrock.eu-west-1.amazonaws.com"]));
  });

  it("takes the names in include as they are once there is a sign-in", async () => {
    expect(await adapter.listModels({ ...provider, include: [CLAUDE] }, {}, 2000)).toEqual([CLAUDE]);
    expect(seen).toEqual([]);
  });
});
