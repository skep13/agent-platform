import { adapterFor } from "./adapters.js";
import type { ProviderConfig } from "./config.js";
import { headers } from "./llm.js";

/** How much a model holds as its server reports it, asked in the background when a chat uses the model. A model's name says little: the same Qwen may be loaded with 8k or 128k. */
const known = new Map<string, number>();
const asked = new Map<string, number>();

const ASK_AGAIN_MS = 10 * 60_000;
const ASK_AGAIN_UNKNOWN_MS = 60_000;
const MODELS_LIMIT_MS = 5_000;
/** The page for one model may wait until that model is loaded. */
const PROPS_LIMIT_MS = 120_000;
/** Room for the reply, and for text that takes more tokens than the estimate says. */
const PART_TO_USE = 0.85;
const LEAST = 4_096;

const keyOf = (provider: Pick<ProviderConfig, "id" | "baseUrl">, model: string): string => `${provider.id} ${provider.baseUrl} ${model}`;

export function knownContext(provider: Pick<ProviderConfig, "id" | "baseUrl"> | undefined, model: string): number | undefined {
  const size = provider && known.get(keyOf(provider, model));
  return size === undefined ? undefined : Math.floor(size * PART_TO_USE);
}

const size = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= LEAST ? v : undefined);

/** What it was loaded with counts before what it could be loaded with. `n_ctx_train` is the second, so it is left out. */
export function contextIn(entry: unknown): number | undefined {
  const m = (entry ?? {}) as Record<string, unknown>;
  const meta = (m.meta ?? {}) as Record<string, unknown>;
  return size(meta.n_ctx) ?? size(m.loaded_context_length) ?? size(m.max_model_len) ?? size(m.context_length) ?? size(m.context_window);
}

export async function learnContext(provider: ProviderConfig, model: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<void> {
  if (adapterFor(provider, model)) return;
  const key = keyOf(provider, model);
  if (now - (asked.get(key) ?? -Infinity) < (known.has(key) ? ASK_AGAIN_MS : ASK_AGAIN_UNKNOWN_MS)) return;
  asked.set(key, now);
  const get = async (url: string, limitMs: number): Promise<unknown> => {
    const res = await fetchFn(url, { headers: headers(provider), signal: AbortSignal.timeout(limitMs) });
    return res.ok ? res.json() : undefined;
  };
  const listed = (await get(`${provider.baseUrl}/models`, MODELS_LIMIT_MS).catch(() => undefined)) as { data?: { id?: unknown }[] } | undefined;
  const entry = Array.isArray(listed?.data) ? listed.data.find((m) => m?.id === model) : undefined;
  let found = contextIn(entry);
  if (found === undefined && entry) {
    // llama.cpp, also behind llama-swap, says it on a page of its own.
    const props = (await get(`${provider.baseUrl.replace(/\/v1\/?$/, "")}/props?model=${encodeURIComponent(model)}`, PROPS_LIMIT_MS).catch(() => undefined)) as { default_generation_settings?: { n_ctx?: unknown } } | undefined;
    found = size(props?.default_generation_settings?.n_ctx);
  }
  if (found !== undefined) known.set(key, found);
}
