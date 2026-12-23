import type { ClientOptions } from "@anthropic-ai/sdk";
import type Anthropic from "@anthropic-ai/sdk";
import type { GoogleAuth } from "google-auth-library";
import type { Credentials, ProviderInfo } from "./index.js";

export interface Connection {
  messages: Pick<Anthropic["messages"], "create" | "stream">;
  models?: Pick<Anthropic["models"], "list">;
  headers?: Record<string, string | null>;
}

export type Transport = Pick<ClientOptions, "timeout" | "maxRetries" | "logLevel" | "logger" | "fetch">;

export const PLATFORM_SIGN_IN = {
  vertex: "sign in with gcloud auth application-default login, or name a credentials file in GOOGLE_APPLICATION_CREDENTIALS",
  foundry: "sign in with az login, or name a key with apiKeyEnv or apiKeyFile",
};

export type Platform = keyof typeof PLATFORM_SIGN_IN;

export const isPlatform = (kind: string | undefined): kind is Platform => kind !== undefined && Object.hasOwn(PLATFORM_SIGN_IN, kind);

const ENTRA_SCOPE = "https://ai.azure.com/.default";
const HEADERS_VARIABLE = "ANTHROPIC_CUSTOM_HEADERS";
const QUOTA_PROJECT_HEADER = "x-goog-user-project";
const VERTEX_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

export class SignInFailed extends Error {
  constructor() {
    super("sign-in failed");
    this.name = "SignInFailed";
  }
}

let entraToken: Promise<() => Promise<string>> | undefined;

async function entraTokenProvider(): Promise<() => Promise<string>> {
  const { DefaultAzureCredential, getBearerTokenProvider } = await import("@azure/identity");
  return getBearerTokenProvider(new DefaultAzureCredential(), ENTRA_SCOPE);
}

async function readEntraToken(): Promise<string> {
  try {
    entraToken ??= entraTokenProvider();
    return await (await entraToken)();
  } catch {
    throw new SignInFailed();
  }
}

function withoutVariable<T>(name: string, build: () => T): T {
  const saved = process.env[name];
  delete process.env[name];
  try {
    return build();
  } finally {
    if (saved !== undefined) process.env[name] = saved;
  }
}

function withQuotaProjectOfFile(auth: GoogleAuth, send: Transport["fetch"]): Transport["fetch"] {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (process.env.GOOGLE_CLOUD_QUOTA_PROJECT) {
      headers.delete(QUOTA_PROJECT_HEADER);
      const quotaProject = (auth.jsonContent as { quota_project_id?: string } | null)?.quota_project_id;
      if (quotaProject) headers.set(QUOTA_PROJECT_HEADER, quotaProject);
    }
    return (send ?? fetch)(input, { ...init, headers });
  };
}

async function connectToVertex(provider: ProviderInfo, transport: Transport): Promise<Connection> {
  const { AnthropicVertex } = await import("@anthropic-ai/vertex-sdk");
  const { GoogleAuth } = await import("google-auth-library");
  const googleAuth = new GoogleAuth({ scopes: VERTEX_SCOPE });
  const settings = { ...transport, googleAuth, fetch: withQuotaProjectOfFile(googleAuth, transport.fetch), baseURL: `${provider.baseUrl}/v1`, region: provider.region ?? null, projectId: provider.project ?? null };
  const client = withoutVariable(HEADERS_VARIABLE, () => new AnthropicVertex(settings));
  return { messages: client.messages, headers: { Authorization: null, "X-Api-Key": null } };
}

async function connectToFoundry(provider: ProviderInfo, credentials: Credentials, transport: Transport): Promise<Connection> {
  const { AnthropicFoundry } = await import("@anthropic-ai/foundry-sdk");
  const token = credentials.apiKey ?? (await readEntraToken());
  const client = withoutVariable(HEADERS_VARIABLE, () => new AnthropicFoundry({ ...transport, baseURL: `${provider.baseUrl}/anthropic`, resource: null, apiKey: token }));
  return { messages: client.messages, headers: credentials.apiKey ? { Authorization: null, "X-Api-Key": token } : { Authorization: `Bearer ${token}`, "X-Api-Key": null } };
}

export function connectToPlatform(platform: Platform, provider: ProviderInfo, credentials: Credentials, transport: Transport): Promise<Connection> {
  return platform === "vertex" ? connectToVertex(provider, transport) : connectToFoundry(provider, credentials, transport);
}
