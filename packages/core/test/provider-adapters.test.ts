import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAdapter, registerAdapter, type AdapterCredentials, type ProviderAdapter } from "../src/adapters.js";
import { ANTHROPIC_DEFAULT_URL, normalizeConfig, type ProviderConfig } from "../src/config.js";
import { chat, chatTurn, listModels, type ChatRequest, type TurnRequest } from "../src/llm.js";
import { discoverProviders } from "../src/providers.js";

const KEY_ENV = "ANNEX_TEST_ADAPTER_KEY";
const KEY_VALUE = "sk-test-adapter-value";

const anthropic: ProviderConfig = { id: "claude", kind: "anthropic", baseUrl: ANTHROPIC_DEFAULT_URL, apiKeyEnv: KEY_ENV };

function fakeAdapter() {
  const seen: { call: string; apiKey: string | undefined }[] = [];
  const record = (call: string, credentials: AdapterCredentials) => seen.push({ call, apiKey: credentials.apiKey });
  const adapter: ProviderAdapter = {
    chat: async (_req: ChatRequest, credentials) => {
      record("chat", credentials);
      return "from the adapter";
    },
    turn: async (_req: TurnRequest, credentials) => {
      record("turn", credentials);
      return { content: "turn from the adapter", toolCalls: [{ id: "t1", name: "read_file", arguments: "{}" }] };
    },
    listModels: async (_provider, credentials) => {
      record("listModels", credentials);
      return ["claude-test"];
    },
  };
  return { adapter, seen };
}

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("provider kinds in the config", () => {
  it("fills the Anthropic address when an anthropic provider leaves it out", () => {
    const config = normalizeConfig({ providers: [{ id: "claude", kind: "anthropic" }] });
    expect(config.providers[0]).toMatchObject({ id: "claude", kind: "anthropic", baseUrl: ANTHROPIC_DEFAULT_URL });
  });

  it("still needs a baseUrl for an OpenAI-compatible provider", () => {
    expect(() => normalizeConfig({ providers: [{ id: "local" }] })).toThrow(/needs an id and a baseUrl/);
    expect(() => normalizeConfig({ providers: [{ id: "local", kind: "openai" }] })).toThrow(/needs an id and a baseUrl/);
  });

  it("refuses an unknown kind", () => {
    expect(() => normalizeConfig({ providers: [{ id: "x", kind: "bedrock", baseUrl: "https://x.test" }] })).toThrow(/kind must be openai or anthropic/);
  });

  it("refuses an anthropic address ending in /v1, since the SDK adds it", () => {
    expect(() => normalizeConfig({ providers: [{ id: "claude", kind: "anthropic", baseUrl: "https://api.anthropic.com/v1" }] })).toThrow(/without \/v1/);
  });
});

describe("requests to an adapter provider", () => {
  it("go to the adapter with the key core read, for chat, turns and model lists", async () => {
    vi.stubEnv(KEY_ENV, KEY_VALUE);
    const { adapter, seen } = fakeAdapter();
    unregister = registerAdapter("anthropic", adapter);
    expect(await chat({ provider: anthropic, model: "claude-test", messages: [{ role: "user", content: "hi" }] })).toBe("from the adapter");
    const turn = await chatTurn({ provider: anthropic, model: "claude-test", messages: [{ role: "user", content: "hi" }] });
    expect(turn.toolCalls.map((c) => c.name)).toEqual(["read_file"]);
    expect(await listModels(anthropic)).toEqual(["claude-test"]);
    expect(seen).toEqual([
      { call: "chat", apiKey: KEY_VALUE },
      { call: "turn", apiKey: KEY_VALUE },
      { call: "listModels", apiKey: KEY_VALUE },
    ]);
  });

  it("stop before the adapter when a named key is missing, and say where it was looked for", async () => {
    vi.stubEnv(KEY_ENV, "");
    const { adapter, seen } = fakeAdapter();
    unregister = registerAdapter("anthropic", adapter);
    await expect(chat({ provider: anthropic, model: "claude-test", messages: [] })).rejects.toThrow(new RegExp(`claude: no API key in \\$${KEY_ENV}`));
    await expect(listModels(anthropic)).rejects.toThrow(/no API key/);
    expect(seen).toEqual([]);
  });

  it("pass no key when none is named, so the SDK's own sign-in is used", async () => {
    const { adapter, seen } = fakeAdapter();
    unregister = registerAdapter("anthropic", adapter);
    await chat({ provider: { id: "claude", kind: "anthropic", baseUrl: ANTHROPIC_DEFAULT_URL }, model: "claude-test", messages: [] });
    expect(seen).toEqual([{ call: "chat", apiKey: undefined }]);
  });

  it("leave OpenAI-compatible providers on the built-in client", async () => {
    const { adapter, seen } = fakeAdapter();
    unregister = registerAdapter("anthropic", adapter);
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(JSON.stringify({ choices: [{ message: { content: "from fetch" } }] }), { headers: { "content-type": "application/json" } });
    });
    const reply = await chat({ provider: { id: "local", baseUrl: "http://127.0.0.1:9/v1" }, model: "m", messages: [] });
    expect(reply).toBe("from fetch");
    expect(fetched).toEqual(["http://127.0.0.1:9/v1/chat/completions"]);
    expect(seen).toEqual([]);
  });
});

describe("loading an adapter package", () => {
  it("names the package and the fix when it is not installed", async () => {
    const missing = async () => {
      throw Object.assign(new Error("Cannot find package '@agent-platform/provider-anthropic'"), { code: "ERR_MODULE_NOT_FOUND" });
    };
    await expect(loadAdapter("anthropic", missing)).rejects.toThrow(/@agent-platform\/provider-anthropic.*npm run build/s);
  });

  it("refuses a package that does not export an adapter", async () => {
    await expect(loadAdapter("anthropic", async () => ({ adapter: { chat: () => "" } }))).rejects.toThrow(/does not export an adapter/);
  });

  it("passes on other load errors unchanged", async () => {
    const broken = async () => {
      throw new SyntaxError("Unexpected token");
    };
    await expect(loadAdapter("anthropic", broken)).rejects.toThrow(/Unexpected token/);
  });
});

describe("discovery", () => {
  it("offers an Anthropic key through the anthropic adapter, not the compatibility endpoint", async () => {
    const found = await discoverProviders({ ANTHROPIC_API_KEY: "sk-ant-x" }, async () => null);
    expect(found.map((f) => f.provider)).toEqual([{ id: "anthropic", kind: "anthropic", baseUrl: ANTHROPIC_DEFAULT_URL, apiKeyEnv: "ANTHROPIC_API_KEY" }]);
  });
});

it("configures and dispatches Google chat, turns and lists with the configured key", async () => {
  const config = normalizeConfig({ providers: [{ id: "gemini", kind: "google", apiKeyEnv: KEY_ENV }] });
  const provider = config.providers[0]!;
  expect(provider.baseUrl).toBe("https://generativelanguage.googleapis.com");
  vi.stubEnv(KEY_ENV, KEY_VALUE);
  const { adapter, seen } = fakeAdapter();
  unregister = registerAdapter("google", adapter);
  expect(await chat({ provider, model: "gemini-test", messages: [] })).toBe("from the adapter");
  expect((await chatTurn({ provider, model: "gemini-test", messages: [] })).content).toBe("turn from the adapter");
  expect(await listModels(provider)).toEqual(["claude-test"]);
  expect(seen.map((call) => call.apiKey)).toEqual([KEY_VALUE, KEY_VALUE, KEY_VALUE]);
});

it("discovers GEMINI_API_KEY through the Google SDK package", async () => {
  const found = await discoverProviders({ GEMINI_API_KEY: "fake-gemini" }, async () => null);
  expect(found[0]!.provider).toEqual({ id: "gemini", kind: "google", baseUrl: "https://generativelanguage.googleapis.com", apiKeyEnv: "GEMINI_API_KEY" });
  const imported: string[] = [];
  const { adapter } = fakeAdapter();
  await loadAdapter("google", async (name) => { imported.push(name); return { adapter }; });
  expect(imported).toEqual(["@agent-platform/provider-google"]);
});
