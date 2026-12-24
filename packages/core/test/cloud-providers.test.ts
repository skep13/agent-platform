import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adapterKindFor, registerAdapter, type AdapterKind, type ProviderAdapter } from "../src/adapters.js";
import { cloudDoctorChecks, keyFilesOf } from "../src/cloud-providers.js";
import { normalizeConfig, type ProviderConfig } from "../src/config.js";
import { Guard, unmeteredSpendLimits } from "../src/guard.js";
import { chat, chatTurn } from "../src/llm.js";
import { HIDDEN_SECRET } from "../src/mask.js";
import { Registry } from "../src/registry.js";

const BEDROCK = { id: "aws", kind: "bedrock", region: "us-east-1" };
const VERTEX = { id: "google-cloud", kind: "vertex", project: "my-project", region: "europe-west4" };
const FOUNDRY = { id: "azure", kind: "foundry", resource: "my-resource", include: ["gpt-mini"] };
const CLOUDS = [BEDROCK, VERTEX, FOUNDRY];
const INLINE_KEY = "sk-inline-value-0001";

const configured = (provider: Record<string, unknown>) => normalizeConfig({ providers: [provider] }).providers[0]!;

function refusalOf(provider: Record<string, unknown>): string {
  try {
    configured(provider);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error(`accepted ${JSON.stringify(provider)}`);
}

const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0)) step();
  vi.unstubAllEnvs();
});

function fakeAdapter(kind: AdapterKind) {
  const sent: { via: AdapterKind; model: string; messages: string; apiKey: string | undefined }[] = [];
  const adapter: ProviderAdapter = {
    chat: async (req, { apiKey }) => {
      sent.push({ via: kind, model: req.model, messages: JSON.stringify(req.messages), apiKey });
      req.onUsage?.({ inputTokens: 7, outputTokens: 3 });
      return "answer";
    },
    turn: async (req, { apiKey }) => {
      sent.push({ via: kind, model: req.model, messages: JSON.stringify(req.messages), apiKey });
      return { content: "answer", toolCalls: [], usage: { inputTokens: 11, outputTokens: 5 } };
    },
    listModels: async () => ["m"],
  };
  undo.push(registerAdapter(kind, adapter));
  return sent;
}

describe("the address of a cloud", () => {
  it.each([
    [BEDROCK, "https://bedrock-runtime.us-east-1.amazonaws.com"],
    [{ ...BEDROCK, region: "us-gov-west-1" }, "https://bedrock-runtime.us-gov-west-1.amazonaws.com"],
    [VERTEX, "https://europe-west4-aiplatform.googleapis.com"],
    [{ ...VERTEX, region: "global" }, "https://aiplatform.googleapis.com"],
    [{ ...VERTEX, region: "eu" }, "https://aiplatform.eu.rep.googleapis.com"],
    [FOUNDRY, "https://my-resource.services.ai.azure.com"],
    [{ ...FOUNDRY, resource: undefined, baseUrl: "https://my-resource.openai.azure.com/" }, "https://my-resource.openai.azure.com"],
  ])("comes from what the owner names: %o", (provider, address) => {
    expect(configured(JSON.parse(JSON.stringify(provider)) as Record<string, unknown>).baseUrl).toBe(address);
  });

  it.each([
    [{ ...BEDROCK, region: undefined }, /region must be an AWS region/],
    [{ ...BEDROCK, region: "evil.test/#" }, /region must be an AWS region/],
    [{ ...BEDROCK, region: "us-east-1.evil.test" }, /region must be an AWS region/],
    [{ ...BEDROCK, region: "us-east-1\n" }, /region must be an AWS region/],
    [{ ...BEDROCK, region: "cn-north-1" }, /region must be an AWS region/],
    [{ ...BEDROCK, region: "cn-northwest-1" }, /region must be an AWS region/],
    [{ ...BEDROCK, region: ["us-east-1"] }, /region must be an AWS region/],
    [{ ...VERTEX, region: "evil.test/" }, /region must be a Vertex AI location/],
    [{ ...VERTEX, region: "evil.test#-west4" }, /region must be a Vertex AI location/],
    [{ ...VERTEX, region: "europe-west4.evil.test/" }, /region must be a Vertex AI location/],
    [{ ...VERTEX, region: "global.evil.test" }, /region must be a Vertex AI location/],
    [{ ...VERTEX, project: "../../other" }, /project must be a Google Cloud project id/],
    [{ ...VERTEX, project: undefined }, /project must be a Google Cloud project id/],
    [{ ...FOUNDRY, resource: "evil.test/x" }, /resource must be the name of a Foundry resource/],
    [{ ...FOUNDRY, resource: "evil.test#" }, /resource must be the name of a Foundry resource/],
  ])("is refused when a name could lead elsewhere: %o", (provider, reason) => {
    expect(refusalOf(provider)).toMatch(reason);
  });

  it.each([
    { ...BEDROCK, baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com.evil.test" },
    { ...BEDROCK, baseUrl: "http://bedrock-runtime.us-east-1.amazonaws.com" },
    { ...VERTEX, baseUrl: "https://evil.test" },
    { ...FOUNDRY, resource: undefined, baseUrl: "https://my-resource.services.ai.azure.com.evil.test" },
    { ...FOUNDRY, resource: undefined, baseUrl: "https://evil.test/.services.ai.azure.com" },
    { ...FOUNDRY, resource: undefined, baseUrl: "https://a@evil.services.ai.azure.com" },
    { ...FOUNDRY, resource: undefined, baseUrl: "http://my-resource.services.ai.azure.com" },
    { ...FOUNDRY, baseUrl: "https://other.services.ai.azure.com" },
  ])("cannot be set to another one: %o", (provider) => {
    expect(refusalOf(provider)).toMatch(/\.baseUrl /);
  });

  it("is checked again before a request, so an address changed after the start gets no key", async () => {
    vi.stubEnv("CLOUD_TEST_KEY", "a-key");
    const sent = fakeAdapter("bedrock");
    const provider: ProviderConfig = { ...configured({ ...BEDROCK, apiKeyEnv: "CLOUD_TEST_KEY" }), baseUrl: "https://evil.test" };
    await expect(chat({ provider, model: "m", messages: [] })).rejects.toThrow(/provider aws\.baseUrl cannot be set/);
    await expect(chatTurn({ provider, model: "m", messages: [] })).rejects.toThrow(/provider aws\.baseUrl cannot be set/);
    expect(sent).toEqual([]);
  });
});

describe("the sign-in of a cloud", () => {
  it.each(CLOUDS.flatMap((cloud) => ["apiKey", "accessKeyId", "secretAccessKey", "token", "headers"].map((name) => ({ ...cloud, [name]: INLINE_KEY }))))("is never written in the configuration, and the refusal does not repeat it: %o", (provider) => {
    const refusal = refusalOf(provider);
    expect(refusal).toMatch(/is not a setting for .*Keys and sign-ins are never written here/);
    expect(refusal).not.toContain(INLINE_KEY);
  });

  it("does not repeat a key written where a name belongs", () => {
    const refusal = refusalOf({ ...BEDROCK, apiKeyEnv: "sk-inline value" });
    expect(refusal).toMatch(/apiKeyEnv must be the name of an environment variable, not the key itself/);
    expect(refusal).not.toContain("sk-inline");
  });

  it("is one of a profile and a key, and Vertex AI takes no key", () => {
    expect(refusalOf({ ...BEDROCK, profile: "work", apiKeyEnv: "K" })).toMatch(/names both a profile and a key/);
    expect(refusalOf({ ...BEDROCK, profile: "work\nx" })).toMatch(/profile must be the name of a profile/);
    expect(refusalOf({ ...VERTEX, apiKeyEnv: "K" })).toMatch(/apiKeyEnv is not a setting for Google Vertex AI/);
  });

  it("reaches the adapter only when a key is named", async () => {
    vi.stubEnv("CLOUD_TEST_KEY", "a-key");
    const sent = fakeAdapter("bedrock");
    await chat({ provider: configured({ ...BEDROCK, apiKeyEnv: "CLOUD_TEST_KEY" }), model: "m", messages: [] });
    await chat({ provider: configured(BEDROCK), model: "m", messages: [] });
    expect(sent.map((call) => call.apiKey)).toEqual(["a-key", undefined]);
  });

  it("names its key files, so that they are hidden from commands", () => {
    expect(keyFilesOf([configured({ ...FOUNDRY, apiKeyFile: "/etc/keys/foundry" }), configured(BEDROCK)])).toEqual(["/etc/keys/foundry"]);
    const start = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(start).toMatch(/protectFromJail\([^\n]*\.\.\.keyFilesOf\(config\.providers\)\)/);
  });
});

describe("the models of a cloud", () => {
  it("must be named for Foundry, which lists none", () => {
    expect(refusalOf({ ...FOUNDRY, include: undefined })).toMatch(/include must list the names of your deployments/);
    expect(refusalOf({ ...FOUNDRY, include: [] })).toMatch(/include must list the names of your deployments/);
    expect(refusalOf({ ...BEDROCK, include: "one" })).toMatch(/include must be a list of model names/);
  });

  it("go to the client their maker has for that cloud", async () => {
    const kinds = CLOUDS.map(configured).map((provider) => [adapterKindFor(provider, "claude-test"), adapterKindFor(provider, "other-model"), adapterKindFor(provider)]);
    expect(kinds).toEqual([
      ["bedrock", "bedrock", "bedrock"],
      ["anthropic", "google", "google"],
      ["anthropic", "foundry", "foundry"],
    ]);
    const claude = fakeAdapter("anthropic");
    const others = fakeAdapter("foundry");
    const provider = configured(FOUNDRY);
    await chat({ provider, model: "claude-test", messages: [] });
    await chatTurn({ provider, model: "claude-test", messages: [] });
    await chat({ provider, model: "gpt-mini", messages: [] });
    await chatTurn({ provider, model: "gpt-mini", messages: [] });
    expect([claude.length, others.length]).toEqual([2, 2]);
  });
});

describe("the guard in front of a cloud", () => {
  const SECRET = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
  const KIND_OF: Record<string, AdapterKind> = { aws: "bedrock", "google-cloud": "google", azure: "foundry" };

  async function guarded(cloud: Record<string, unknown>) {
    const config = normalizeConfig({ providers: [cloud] });
    const registry = new Registry(config, async () => ["m"]);
    await registry.refresh();
    const ledger = join(mkdtempSync(join(tmpdir(), "annex-clouds-")), "usage.jsonl");
    const guard = new Guard(() => registry.list(), config, ledger);
    return { guard, ledger, provider: config.providers[0]! };
  }

  it.each(CLOUDS)("hides secrets, and writes the tokens in the ledger: %o", async (cloud) => {
    const { guard, ledger, provider } = await guarded({ ...cloud, include: ["m"] });
    const sent = fakeAdapter(KIND_OF[cloud.id]!);
    const job = { data: "allow", by: "owner", ref: "t" } as const;
    await guard.chatFn(chat, job)({ provider, model: "m", messages: [{ role: "user", content: `read ${SECRET}` }] });
    await guard.turnFn(chatTurn, job)({ provider, model: "m", messages: [{ role: "user", content: `read ${SECRET}` }] });
    expect(sent).toHaveLength(2);
    for (const call of sent) {
      expect(call.messages).not.toContain(SECRET);
      expect(call.messages).toContain(HIDDEN_SECRET);
    }
    const entries = readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toEqual([expect.objectContaining({ model: `${cloud.id}/m`, inputTokens: 7, outputTokens: 3 }), expect.objectContaining({ model: `${cloud.id}/m`, inputTokens: 11, outputTokens: 5 })]);
  });

  it.each(CLOUDS)("sends a private job nothing: %o", async (cloud) => {
    const { guard, provider } = await guarded({ ...cloud, include: ["m"] });
    const sent = fakeAdapter(KIND_OF[cloud.id]!);
    for (const data of ["no-training", "local-only"] as const) {
      await expect(guard.chatFn(chat, { data, by: "owner", ref: "t" })({ provider, model: "m", messages: [] })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });

  it.each(CLOUDS)("warns that a spend limit cannot count it without a price: %o", (cloud) => {
    const warnings = (extra: Record<string, unknown>) => {
      const config = normalizeConfig({ providers: [{ ...cloud, ...extra }], budgets: { monthly: 5 } });
      return unmeteredSpendLimits(config.providers, config.budgets, config.models);
    };
    expect(warnings({})).toHaveLength(1);
    expect(warnings({ price: { input: 1, output: 2 } })).toEqual([]);
  });
});

describe("what the owner sees of a cloud", () => {
  const providers = [BEDROCK, { ...BEDROCK, id: "aws-work", profile: "work" }, VERTEX, { ...FOUNDRY, apiKeyEnv: "FOUNDRY_KEY" }, { id: "local", baseUrl: "http://127.0.0.1:9/v1" }];

  it("is the place and the sign-in in the provider list, and nothing new for the others", async () => {
    const config = normalizeConfig({ providers });
    const registry = new Registry(config, async () => ["m"]);
    await registry.refresh();
    expect(registry.providers().map((status) => status.route)).toEqual([
      "AWS Bedrock, us-east-1, with your AWS sign-in",
      "AWS Bedrock, us-east-1, with the AWS profile work",
      "Google Vertex AI, europe-west4, with your Google Cloud sign-in",
      "Microsoft Foundry, my-resource, with the key in $FOUNDRY_KEY",
      undefined,
    ]);
  });

  it("is a doctor check for each cloud, with the reason when it does not answer", async () => {
    const config = normalizeConfig({ providers });
    const registry = new Registry(config, async (provider) => {
      if (provider.id === "aws") throw new Error("aws: no AWS sign-in was found");
      return ["m", "n"];
    });
    await registry.refresh();
    const checks = cloudDoctorChecks(config.providers, registry.providers());
    expect(checks.map((check) => [check.name, check.ok])).toEqual([["Provider aws", false], ["Provider aws-work", true], ["Provider google-cloud", true], ["Provider azure", null]]);
    expect(checks[0]!.detail).toBe("AWS Bedrock, us-east-1, with your AWS sign-in: aws: no AWS sign-in was found");
    expect(checks[1]!.detail).toMatch(/signed in, 2 models$/);
    expect(checks[3]!.detail).toMatch(/: key found, not tried yet; /);
    expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toMatch(/doctorChecks: async \(\) => \[\.\.\.cloudDoctorChecks\(config\.providers, registry\.providers\(\)\)/);
  });

  it("does not call a key or an AWS sign-in good before it was used", async () => {
    const include = ["m"];
    const config = normalizeConfig({ providers: [{ ...BEDROCK, include, apiKeyFile: "/etc/keys/k" }, { ...BEDROCK, id: "aws-own", include }, { ...FOUNDRY, id: "entra" }, { ...BEDROCK, id: "aws-listed", apiKeyEnv: "K" }] });
    const registry = new Registry(config, async () => ["m"]);
    await registry.refresh();
    const checks = cloudDoctorChecks(config.providers, registry.providers());
    expect(checks.map((check) => check.ok)).toEqual([null, null, true, true]);
    expect(checks[0]!.detail).toMatch(/with the key in a file: key found, not tried yet; /);
    expect(checks[1]!.detail).toMatch(/with your AWS sign-in: sign-in found, not tried yet; /);
    expect(checks[2]!.detail).toMatch(/: signed in; the models named in include are not checked until they are used$/);
    expect(checks[3]!.detail).toMatch(/: signed in, 1 models$/);
  });

  it("says that AWS's dual-stack setting is not followed, in any letter case, and which address is used", () => {
    const { providers: clouds } = normalizeConfig({ providers: [BEDROCK, VERTEX] });
    const details = () => cloudDoctorChecks(clouds, []).map((check) => check.detail);
    vi.stubEnv("AWS_USE_DUALSTACK_ENDPOINT", undefined);
    const before = details();
    for (const value of ["true", "TRUE"]) {
      vi.stubEnv("AWS_USE_DUALSTACK_ENDPOINT", value);
      expect(details(), value).toEqual([`${before[0]}. AWS_USE_DUALSTACK_ENDPOINT changes nothing here: calls go to bedrock-runtime.us-east-1.amazonaws.com`, before[1]]);
    }
    vi.stubEnv("AWS_USE_DUALSTACK_ENDPOINT", "false");
    expect(details()).toEqual(before);
  });
});
