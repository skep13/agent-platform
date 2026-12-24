import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderAdapter } from "../../core/src/adapters.js";
import type { ProviderInfo } from "../src/index.js";

const TOKEN = "fake-google-access-token";
const ENTRA_TOKEN = "fake-entra-token-for-tests";
const KEY = "fake-foundry-key-for-tests";
const MODEL = "claude-test";

interface Seen {
  url: string;
  headers: Record<string, unknown>;
  body: any;
}

const seen: Seen[] = [];
const replies: ((res: ServerResponse) => void)[] = [];
let server: Server;
let vertex: ProviderInfo;
let foundry: ProviderInfo;
let folder: string;
let adapter: ProviderAdapter;
let isSignInSlow = false;

const json = (status: number, body: unknown) => (res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json", "Metadata-Flavor": "Google" });
  res.end(JSON.stringify(body));
};

const message = (content: unknown[], stop_reason = "end_turn") => ({ id: "m", type: "message", role: "assistant", model: MODEL, content, stop_reason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });

const streamed = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const events = [
    { type: "message_start", message: { ...message([]), stop_reason: null } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ];
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
};

const elsewhere = (res: ServerResponse) => {
  res.writeHead(307, { location: "/elsewhere" });
  res.end();
};

const ask = (provider: ProviderInfo) => ({ provider: provider as never, model: MODEL, messages: [{ role: "user" as const, content: "Hi" }] });

function variablesReadBy(entry: string): string[] {
  const source = readFileSync(createRequire(import.meta.url).resolve(entry), "utf8");
  return [...source.matchAll(/readEnv\)?\(["']([A-Z_]+)["']\)/g)].map((match) => match[1]!);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith("/computeMetadata/") && isSignInSlow) return;
    if (req.url?.startsWith("/computeMetadata/")) return json(200, { access_token: TOKEN, expires_in: 3600, token_type: "Bearer" })(res);
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      seen.push({ url: req.url ?? "", headers: req.headers, body: text ? JSON.parse(text) : null });
      (replies.shift() ?? json(400, { type: "error", error: { type: "none_queued" } }))(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vertex = { id: "gcp", kind: "vertex", baseUrl, project: "my-project", region: "global" };
  foundry = { id: "azure", kind: "foundry", baseUrl };
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(async () => {
  isSignInSlow = false;
  seen.length = 0;
  replies.length = 0;
  folder = mkdtempSync(join(tmpdir(), "annex-platforms-"));
  for (const name of Object.keys(process.env).filter((key) => /^(GOOGLE|GCLOUD|GCE|CLOUDSDK|AZURE|ANTHROPIC)_/.test(key))) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", folder);
  vi.stubEnv("APPDATA", folder);
  vi.stubEnv("GCE_METADATA_HOST", vertex.baseUrl.replace("http://", ""));
  vi.stubEnv("METADATA_SERVER_DETECTION", "assume-present");
  vi.stubEnv("AZURE_TOKEN_CREDENTIALS", "AzureCliCredential");
  vi.stubEnv("ANTHROPIC_API_KEY", "another-key");
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "Authorization: Bearer another-key\nX-Api-Key: another-key");
  vi.stubEnv("ANTHROPIC_VERTEX_BASE_URL", "http://127.0.0.1:9");
  vi.stubEnv("ANTHROPIC_VERTEX_PROJECT_ID", "another-project");
  vi.stubEnv("CLOUD_ML_REGION", "us-east5");
  vi.stubEnv("ANTHROPIC_FOUNDRY_BASE_URL", "http://127.0.0.1:9");
  vi.stubEnv("ANTHROPIC_FOUNDRY_RESOURCE", "another-resource");
  vi.stubEnv("ANTHROPIC_FOUNDRY_API_KEY", "another-key");
  vi.resetModules();
  adapter = (await import("../src/index.js")).adapter as ProviderAdapter;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const SIGNED_WITHOUT_A_REQUEST = { universe_domain: "cloud.invalid" };

function serviceAccountFile(folder: string, extra: Record<string, string>): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const file = join(folder, "credentials.json");
  writeFileSync(file, JSON.stringify({ type: "service_account", project_id: "my-project", client_email: "robot@cloud.invalid", private_key: privateKey, ...SIGNED_WITHOUT_A_REQUEST, ...extra }));
  return file;
}

describe("Claude on Vertex AI", () => {
  it("signs in with the machine's Google Cloud identity and calls the named project and region, whatever the environment says", async () => {
    replies.push(json(200, message([{ type: "text", text: "Hello." }])), streamed);
    expect(await adapter.chat(ask(vertex), {})).toBe("Hello.");
    const heard: string[] = [];
    const turn = await adapter.turn({ ...ask(vertex), onText: (text) => heard.push(text) }, {});
    const path = `/v1/projects/my-project/locations/global/publishers/anthropic/models/${MODEL}`;
    expect(seen.map((request) => request.url)).toEqual([`${path}:rawPredict`, `${path}:streamRawPredict`]);
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.body).toMatchObject({ anthropic_version: expect.any(String), cache_control: { type: "ephemeral" } });
    expect(JSON.stringify(seen)).not.toMatch(/another-/);
    expect(heard).toEqual(["Hello"]);
    expect(turn).toMatchObject({ content: "Hello", usage: { inputTokens: 10, outputTokens: 7 } });
  });

  it.each([
    ["is set to another project", "another-quota-project"],
    ["is set to the same project", "quota-project-of-file"],
    ["is not set", undefined],
  ])("sends the quota project of the credentials file when the variable %s", async (_case, variable) => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", serviceAccountFile(folder, { quota_project_id: "quota-project-of-file" }));
    vi.stubEnv("GOOGLE_CLOUD_QUOTA_PROJECT", variable);
    replies.push(json(200, message([{ type: "text", text: "Hello." }])));
    await adapter.chat(ask(vertex), {});
    expect(seen.map((request) => request.headers["x-goog-user-project"])).toEqual(["quota-project-of-file"]);
  });

  it("sends no quota project when only the variable names one", async () => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", serviceAccountFile(folder, {}));
    vi.stubEnv("GOOGLE_CLOUD_QUOTA_PROJECT", "another-quota-project");
    replies.push(json(200, message([{ type: "text", text: "Hello." }])));
    await adapter.chat(ask(vertex), {});
    expect(seen.map((request) => request.headers["x-goog-user-project"])).toEqual([undefined]);
  });

  it("says how to sign in when there is no sign-in, and what to check when it is refused", async () => {
    replies.push(json(403, { error: { code: 403, message: TOKEN } }));
    await expect(adapter.chat(ask(vertex), {})).rejects.toThrow(/^gcp\/claude-test: HTTP 403: the sign-in was refused or may not use this model; sign in with gcloud/);
    vi.stubEnv("METADATA_SERVER_DETECTION", "none");
    await expect(adapter.chat(ask(vertex), {})).rejects.toThrow(/^gcp\/claude-test: no usable cloud sign-in was found; sign in with gcloud/);
    expect(seen).toHaveLength(1);
  });
});

describe("the environment", () => {
  it("adds no header, address or key to either client, and stays as it was", async () => {
    const names = ["@anthropic-ai/sdk/client", "@anthropic-ai/vertex-sdk/client", "@anthropic-ai/foundry-sdk/client"].flatMap(variablesReadBy);
    expect(names).toEqual(expect.arrayContaining(["ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_VERTEX_PROJECT_ID"]));
    for (const name of names) vi.stubEnv(name, name.endsWith("_URL") ? "http://127.0.0.1:9/another-address" : `another-${name}`);
    for (const name of ["GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "ANTHROPIC_ORG_ID"]) vi.stubEnv(name, `another-${name}`);
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "X-Gateway-Secret: another-secret\nanthropic-version: another-version");
    for (const [provider, credentials] of [[vertex, {}], [foundry, { apiKey: KEY }]] as const) {
      replies.push(json(200, message([{ type: "text", text: "Hello." }])), streamed);
      await adapter.chat(ask(provider), credentials);
      await adapter.turn({ ...ask(provider), onText: () => {} }, credentials);
    }
    expect(seen).toHaveLength(4);
    expect(JSON.stringify(seen)).not.toMatch(/another-|gateway/i);
    expect(process.env.ANTHROPIC_CUSTOM_HEADERS).toContain("another-secret");
  });
});

describe("stopping", () => {
  it("does not wait for a sign-in that takes its time", async () => {
    isSignInSlow = true;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = performance.now();
    await expect(adapter.chat({ ...ask(vertex), signal: stop.signal }, {})).rejects.toThrow(/: stopped$/);
    expect(performance.now() - started).toBeLessThan(2000);
    server.closeAllConnections();
  });
});

describe("a redirect", () => {
  it("is not followed, so that neither a key nor a message goes elsewhere", async () => {
    replies.push(elsewhere, elsewhere);
    await expect(adapter.chat(ask(foundry), { apiKey: KEY })).rejects.toThrow(/^azure\/claude-test: HTTP 307/);
    await expect(adapter.chat(ask(vertex), {})).rejects.toThrow(/^gcp\/claude-test: HTTP 307/);
    expect(seen.map((request) => request.url)).not.toContain("/elsewhere");
  });
});

describe("Claude on Foundry", () => {
  it("sends a named key to the resource's address, and nothing from the environment", async () => {
    replies.push(json(200, message([{ type: "text", text: "Hello." }])));
    expect(await adapter.chat(ask(foundry), { apiKey: KEY })).toBe("Hello.");
    expect(seen[0]).toMatchObject({ url: "/anthropic/v1/messages", headers: { "x-api-key": KEY }, body: { model: MODEL } });
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(JSON.stringify(seen)).not.toMatch(/another-/);
  });

  it.skipIf(process.platform === "win32")("uses the Entra sign-in of the Azure CLI, or says how to sign in", async () => {
    const standIn = (script: string) => {
      writeFileSync(join(folder, "az"), `#!/bin/sh\n${script}\n`);
      chmodSync(join(folder, "az"), 0o755);
    };
    vi.stubEnv("PATH", `${folder}:/usr/bin:/bin`);
    standIn("exit 1");
    await expect(adapter.chat(ask(foundry), {})).rejects.toThrow(/^azure\/claude-test: no usable cloud sign-in was found; sign in with az login/);
    expect(seen).toEqual([]);
    standIn(`echo '{"accessToken":"${ENTRA_TOKEN}","expires_on":${Math.floor(Date.now() / 1000) + 3600}}'`);
    replies.push(json(200, message([{ type: "text", text: "Hello." }])));
    expect(await adapter.chat(ask(foundry), {})).toBe("Hello.");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${ENTRA_TOKEN}`);
    expect(seen[0]!.headers["x-api-key"]).toBeUndefined();
  });
});
