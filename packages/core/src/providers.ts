import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { ANTHROPIC_DEFAULT_URL, GOOGLE_DEFAULT_URL, type ProviderConfig, type ProviderKind } from "./config.js";

/** Servers people commonly run themselves. */
const LOCAL_SERVERS: { id: string; baseUrl: string; label: string }[] = [
  { id: "ollama", baseUrl: "http://127.0.0.1:11434/v1", label: "Ollama" },
  { id: "llamacpp", baseUrl: "http://127.0.0.1:8080/v1", label: "llama.cpp server" },
  { id: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1", label: "LM Studio" },
  { id: "vllm", baseUrl: "http://127.0.0.1:8000/v1", label: "vLLM" },
];

/** Services people pay for or sign up to. `keys` is the page where their key is made. */
export const SERVICES: { id: string; kind?: ProviderKind; baseUrl: string; env: string; label: string; keys: string }[] = [
  { id: "openai", baseUrl: "https://api.openai.com/v1", env: "OPENAI_API_KEY", label: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  { id: "anthropic", kind: "anthropic", baseUrl: ANTHROPIC_DEFAULT_URL, env: "ANTHROPIC_API_KEY", label: "Anthropic", keys: "https://console.anthropic.com/settings/keys" },
  { id: "openrouter", baseUrl: "https://openrouter.ai/api/v1", env: "OPENROUTER_API_KEY", label: "OpenRouter", keys: "https://openrouter.ai/keys" },
  { id: "gemini", kind: "google", baseUrl: GOOGLE_DEFAULT_URL, env: "GEMINI_API_KEY", label: "Google Gemini", keys: "https://aistudio.google.com/apikey" },
];

const WORKERS_ID = "subscription";

export interface Discovered {
  provider: ProviderConfig;
  label: string;
  /** "running": a local server answered. "key": an API key is set in the environment. */
  how: "running" | "key";
  models: string[];
}

export type Probe = (baseUrl: string) => Promise<string[] | null>;

/** Asks a server for its model names. Null when nothing answers. */
export const probeModels: Probe = async (baseUrl) => {
  try {
    const res = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id);
  } catch {
    return null;
  }
};

/** Finds local model servers that are running and hosted services whose key is in the environment. */
export async function discoverProviders(env: Record<string, string | undefined>, probe: Probe = probeModels): Promise<Discovered[]> {
  const found: Discovered[] = [];
  await Promise.all(
    LOCAL_SERVERS.map(async (s) => {
      const models = await probe(s.baseUrl);
      if (models) found.push({ provider: { id: s.id, baseUrl: s.baseUrl }, label: s.label, how: "running", models });
    }),
  );
  for (const h of SERVICES) {
    if (!env[h.env]) continue;
    const provider: ProviderConfig = { id: h.id, ...(h.kind ? { kind: h.kind } : {}), baseUrl: h.baseUrl, apiKeyEnv: h.env };
    found.push({ provider, label: h.label, how: "key", models: [] });
  }
  return found.sort((a, b) => a.provider.id.localeCompare(b.provider.id));
}

/** The providers the person connected themselves, kept in ~/.annex/providers.json with keys in ~/.annex/keys. */
export class ProviderBook {
  constructor(private dir = join(homedir(), ".annex")) {}

  private get file(): string {
    return join(this.dir, "providers.json");
  }

  list(): ProviderConfig[] {
    return readKept<{ providers: ProviderConfig[] }>(this.file, { providers: [] }, (saved) => isRecord(saved) && Array.isArray((saved as { providers?: unknown }).providers)).providers;
  }

  private save(providers: ProviderConfig[]): void {
    writeKept(this.file, JSON.stringify({ providers }, null, 2));
  }

  /** Adds or replaces a provider. A key given here is written to its own 0600 file, never into providers.json. */
  add(input: { id: string; kind?: ProviderKind; baseUrl: string; apiKey?: string; apiKeyEnv?: string; data?: ProviderConfig["data"] }): ProviderConfig {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(input.id)) throw new Error("The name may use letters, digits, - and _ (up to 32).");
    if (input.id === WORKERS_ID) throw new Error(`"${WORKERS_ID}" is the name of the coding workers. Pick another name.`);
    let baseUrl: string;
    try {
      const u = new URL(input.baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
      baseUrl = input.baseUrl.replace(/\/+$/, "");
    } catch {
      throw new Error(`"${input.baseUrl}" is not an address. Use something like https://api.example.com/v1`);
    }
    const provider: ProviderConfig = { id: input.id, ...(input.kind ? { kind: input.kind } : {}), baseUrl, ...(input.data ? { data: input.data } : {}) };
    if (input.apiKeyEnv) provider.apiKeyEnv = input.apiKeyEnv;
    if (input.apiKey) {
      const keys = join(this.dir, "keys");
      mkdirSync(keys, { recursive: true, mode: 0o700 });
      const file = join(keys, input.id);
      writeFileSync(file, `${input.apiKey.trim()}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
      provider.apiKeyFile = file;
    }
    this.save([...this.list().filter((p) => p.id !== input.id), provider]);
    return provider;
  }

  remove(id: string): boolean {
    const all = this.list();
    if (!all.some((p) => p.id === id)) return false;
    this.save(all.filter((p) => p.id !== id));
    rmSync(join(this.dir, "keys", id), { force: true });
    return true;
  }
}
