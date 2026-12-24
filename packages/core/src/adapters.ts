import { checkCloudAddress, isCloudProvider } from "./cloud-providers.js";
import type { ProviderConfig } from "./config.js";
import type { ChatRequest, Turn, TurnRequest } from "./llm.js";

export interface AdapterCredentials {
  apiKey?: string;
}

export interface ProviderAdapter {
  chat(req: ChatRequest, credentials: AdapterCredentials): Promise<string>;
  turn(req: TurnRequest, credentials: AdapterCredentials): Promise<Turn>;
  listModels(provider: ProviderConfig, credentials: AdapterCredentials, timeoutMs: number): Promise<string[]>;
}

export type AdapterKind = "google" | "anthropic" | "bedrock" | "foundry";

export type ModuleImporter = (specifier: string) => Promise<unknown>;

export const ADAPTER_PACKAGES: Record<AdapterKind, string> = {
  google: "@agent-platform/provider-google",
  anthropic: "@agent-platform/provider-anthropic",
  bedrock: "@agent-platform/provider-bedrock",
  foundry: "@agent-platform/provider-foundry",
};

const MODULE_NOT_FOUND_CODES = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);
const ADAPTER_METHODS = ["chat", "turn", "listModels"] as const;

const importModule: ModuleImporter = (specifier) => import(specifier);
const adapters = new Map<AdapterKind, Promise<ProviderAdapter>>();

function isAdapter(value: unknown): value is ProviderAdapter {
  if (typeof value !== "object" || value === null) return false;
  const methods = value as Record<string, unknown>;
  return ADAPTER_METHODS.every((name) => typeof methods[name] === "function");
}

function isModuleNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && MODULE_NOT_FOUND_CODES.has(code);
}

export async function loadAdapter(kind: AdapterKind, importer: ModuleImporter = importModule): Promise<ProviderAdapter> {
  const specifier = ADAPTER_PACKAGES[kind];
  let loaded: unknown;
  try {
    loaded = await importer(specifier);
  } catch (e) {
    if (!isModuleNotFound(e)) throw e;
    throw new Error(`The ${kind} adapter (${specifier}) is not installed with this core. In a clone of the repository, run npm ci and then npm run build.`, { cause: e });
  }
  const adapter = (loaded as { adapter?: unknown } | null)?.adapter;
  if (!isAdapter(adapter)) throw new Error(`${specifier} does not export an adapter with ${ADAPTER_METHODS.join(", ")}.`);
  return adapter;
}

export function registerAdapter(kind: AdapterKind, adapter: ProviderAdapter): () => void {
  const entry = Promise.resolve(adapter);
  adapters.set(kind, entry);
  return () => {
    if (adapters.get(kind) === entry) adapters.delete(kind);
  };
}

const CLAUDE_NAME = /claude/i;

export function adapterKindFor(provider: ProviderConfig, model?: string): AdapterKind | undefined {
  const kind = provider.kind ?? "openai";
  if (kind === "openai") return undefined;
  if (kind !== "vertex" && kind !== "foundry") return kind;
  if (model !== undefined && CLAUDE_NAME.test(model)) return "anthropic";
  return kind === "vertex" ? "google" : "foundry";
}

export function adapterFor(provider: ProviderConfig, model?: string): Promise<ProviderAdapter> | undefined {
  const kind = adapterKindFor(provider, model);
  if (kind === undefined) return undefined;
  if (isCloudProvider(provider)) checkCloudAddress(provider);
  const cached = adapters.get(kind);
  if (cached) return cached;
  const entry = loadAdapter(kind);
  adapters.set(kind, entry);
  entry.catch(() => {
    if (adapters.get(kind) === entry) adapters.delete(kind);
  });
  return entry;
}
