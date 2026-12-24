import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adapter, type AgentMessage, type ProviderInfo } from "../src/index.js";

const TOKEN = "fake-google-access-token";
const MODEL = "gemini-test";
const MODEL_PATH = `/v1beta1/projects/my-project/locations/europe-west4/publishers/google/models/${MODEL}`;

interface Seen {
  url: string;
  headers: Record<string, unknown>;
  body: any;
}

const seen: Seen[] = [];
const replies: ((res: ServerResponse) => void)[] = [];
let server: Server;
let provider: ProviderInfo;
let home: string;
let isSignInSlow = false;

const json = (status: number, body: unknown) => (res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json", "Metadata-Flavor": "Google" });
  res.end(JSON.stringify(body));
};

const reply = (parts: unknown[]) => ({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith("/computeMetadata/") && isSignInSlow) return;
    if (req.url?.startsWith("/computeMetadata/")) return json(200, { access_token: TOKEN, expires_in: 3600, token_type: "Bearer" })(res);
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      seen.push({ url: req.url ?? "", headers: req.headers, body: text ? JSON.parse(text) : null });
      (replies.shift() ?? json(400, { error: { status: "NONE_QUEUED" } }))(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  provider = { id: "gcp", kind: "vertex", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, project: "my-project", region: "europe-west4" };
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  isSignInSlow = false;
  seen.length = 0;
  replies.length = 0;
  home = mkdtempSync(join(tmpdir(), "annex-vertex-"));
  for (const name of Object.keys(process.env).filter((key) => /^(GOOGLE|GEMINI|GCLOUD|GCE|CLOUDSDK)_/.test(key))) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", home);
  vi.stubEnv("APPDATA", home);
  vi.stubEnv("GCE_METADATA_HOST", provider.baseUrl.replace("http://", ""));
  vi.stubEnv("METADATA_SERVER_DETECTION", "assume-present");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const elsewhere = (res: ServerResponse) => {
  res.writeHead(307, { location: "/elsewhere" });
  res.end();
};

const hello: AgentMessage = { role: "user", content: "Hi" };

const SIGNED_WITHOUT_A_REQUEST = { universe_domain: "cloud.invalid" };

function serviceAccountFile(folder: string, extra: Record<string, string>): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const file = join(folder, "credentials.json");
  writeFileSync(file, JSON.stringify({ type: "service_account", project_id: "my-project", client_email: "robot@cloud.invalid", private_key: privateKey, ...SIGNED_WITHOUT_A_REQUEST, ...extra }));
  return file;
}

describe("Gemini on Vertex AI", () => {
  it("signs in with the machine's Google Cloud identity and calls the named project and region, whatever the environment says", async () => {
    vi.stubEnv("GOOGLE_VERTEX_BASE_URL", "http://127.0.0.1:9");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "another-project");
    vi.stubEnv("GOOGLE_CLOUD_LOCATION", "us-central1");
    vi.stubEnv("GOOGLE_API_KEY", "another-key");
    replies.push(json(200, reply([{ text: "Hello." }])));
    expect(await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "Hi" }] }, {})).toBe("Hello.");
    expect(seen[0]!.url).toBe(`${MODEL_PATH}:generateContent`);
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(seen)).not.toMatch(/another-/);
  });

  it("takes no header, address or key from any variable its client or its sign-in reads", async () => {
    for (const name of ["GOOGLE_VERTEX_BASE_URL", "GOOGLE_GEMINI_BASE_URL"]) vi.stubEnv(name, "http://127.0.0.1:9/another-address");
    for (const name of ["GOOGLE_API_KEY", "GEMINI_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GCLOUD_PROJECT", "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_API_VERSION", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_ENTERPRISE"]) vi.stubEnv(name, `another-${name}`);
    replies.push(json(200, reply([{ text: "Hello." }])), json(200, { publisherModels: [] }));
    await adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "Hi" }] }, {});
    await adapter.listModels(provider, {}, 3000);
    expect(seen).toHaveLength(2);
    expect(JSON.stringify(seen)).not.toMatch(/another-/);
  });

  it.each([
    ["is set to another project", "another-quota-project"],
    ["is set to the same project", "quota-project-of-file"],
    ["is not set", undefined],
  ])("sends the quota project of the credentials file when the variable %s", async (_case, variable) => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", serviceAccountFile(home, { quota_project_id: "quota-project-of-file" }));
    vi.stubEnv("GOOGLE_CLOUD_QUOTA_PROJECT", variable);
    replies.push(json(200, reply([{ text: "Hello." }])));
    await adapter.turn({ provider, model: MODEL, messages: [hello] }, {});
    expect(seen.map((request) => request.headers["x-goog-user-project"])).toEqual(["quota-project-of-file"]);
  });

  it("sends no quota project when only the variable names one", async () => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", serviceAccountFile(home, {}));
    vi.stubEnv("GOOGLE_CLOUD_QUOTA_PROJECT", "another-quota-project");
    replies.push(json(200, reply([{ text: "Hello." }])));
    await adapter.turn({ provider, model: MODEL, messages: [hello] }, {});
    expect(seen.map((request) => request.headers["x-goog-user-project"])).toEqual([undefined]);
  });

  it("does not wait for a sign-in that takes its time when it is stopped", async () => {
    isSignInSlow = true;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = performance.now();
    await expect(adapter.turn({ provider, model: MODEL, messages: [hello], signal: stop.signal }, {})).rejects.toThrow(/: stopped$/);
    expect(performance.now() - started).toBeLessThan(2000);
    server.closeAllConnections();
  });

  it("does not take a model name that is refused for a missing sign-in", async () => {
    await expect(adapter.turn({ provider, model: "gemini..test", messages: [hello] }, {})).rejects.toThrow(/^gcp\/gemini\.\.test: Google's client did not accept this request, so nothing was sent; check the name of the model$/);
    expect(seen).toEqual([]);
    replies.push(json(404, { error: { code: 404, status: "NOT_FOUND", message: TOKEN } }));
    await expect(adapter.turn({ provider, model: MODEL, messages: [hello] }, {})).rejects.toThrow(/^gcp\/gemini-test: HTTP 404 NOT_FOUND$/);
  });

  it("does not follow a redirect, so that neither the sign-in nor a message goes elsewhere", async () => {
    replies.push(elsewhere);
    await expect(adapter.chat({ provider, model: MODEL, messages: [{ role: "user", content: "Hi" }] }, {})).rejects.toThrow(/^gcp\/gemini-test: /);
    expect(seen.map((request) => request.url)).not.toContain("/elsewhere");
  });

  it("streams text, tool calls and usage", async () => {
    replies.push((res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const part of [{ text: "Hel" }, { text: "lo" }]) res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] } }] })}\r\n\r\n`);
      res.end(`data: ${JSON.stringify(reply([{ functionCall: { name: "read_file", args: { path: "a" } } }]))}\r\n\r\n`);
    });
    const heard: string[] = [];
    const tools = [{ name: "read_file", description: "Read", parameters: { type: "object", properties: {} } }];
    const turn = await adapter.turn({ provider, model: MODEL, messages: [hello], tools, onText: (text) => heard.push(text) }, {});
    expect(seen[0]!.url).toBe(`${MODEL_PATH}:streamGenerateContent?alt=sse`);
    expect(heard).toEqual(["Hel", "lo"]);
    expect(turn).toMatchObject({ content: "Hello", toolCalls: [{ name: "read_file", arguments: '{"path":"a"}' }], usage: { inputTokens: 10, outputTokens: 5 } });
    replies.push(json(200, reply([{ text: "done" }])));
    await adapter.turn({ provider, model: MODEL, tools, messages: [hello, { role: "assistant", content: turn.content, toolCalls: turn.toolCalls }, { role: "tool", toolCallId: turn.toolCalls[0]!.id, content: "text" }] }, {});
    expect(seen[1]!.body.contents[2].parts[0].functionResponse).toMatchObject({ name: "read_file", response: { result: "text" } });
  });

  it("says how to sign in when there is no sign-in, sending nothing", async () => {
    vi.stubEnv("METADATA_SERVER_DETECTION", "none");
    const words = /^gcp.*: no usable Google Cloud sign-in was found; sign in with gcloud auth application-default login/;
    await expect(adapter.turn({ provider, model: MODEL, messages: [hello] }, {})).rejects.toThrow(words);
    await expect(adapter.listModels({ ...provider, include: [MODEL] }, {}, 3000)).rejects.toThrow(words);
    expect(seen).toEqual([]);
  });

  it("says what to check when the sign-in is refused, without the service's words", async () => {
    replies.push(json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: TOKEN } }));
    const error = await adapter.turn({ provider, model: MODEL, messages: [hello] }, {}).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/^gcp\/gemini-test: HTTP 403 PERMISSION_DENIED: the sign-in was refused or may not use this model/);
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("lists Google's chat models by their plain names", async () => {
    replies.push(json(200, { publisherModels: ["gemini-test", "gemini-embedding-001", "gemini-test-image", "imagen-4"].map((id) => ({ name: `publishers/google/models/${id}` })) }));
    expect(await adapter.listModels(provider, {}, 3000)).toEqual(["gemini-test"]);
    expect(seen[0]!.url).toMatch(/^\/v1beta1\/publishers\/google\/models/);
  });

  it("takes the names in include as they are, Claude's too, once there is a sign-in", async () => {
    expect(await adapter.listModels({ ...provider, include: [MODEL, "claude-test"] }, {}, 3000)).toEqual([MODEL, "claude-test"]);
    expect(seen).toEqual([]);
  });
});
