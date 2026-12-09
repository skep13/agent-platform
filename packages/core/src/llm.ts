import type { ProviderConfig } from "./config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  provider: ProviderConfig;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Ask for a JSON object (OpenAI response_format). Small models need this to stay on format. */
  json?: boolean;
}

/** Anything that can answer a chat request. Swapped for a fake in tests. */
export type ChatFn = (req: ChatRequest) => Promise<string>;

function headers(provider: ProviderConfig): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const key = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  if (key) h.authorization = `Bearer ${key.trim()}`;
  return h;
}

/** Removes <think>…</think> blocks that reasoning models put before the answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^[\s\S]*<\/think>/, "").trim();
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** One non-streaming chat completion over the OpenAI-compatible API. */
export const chat: ChatFn = async (req) => {
  const res = await fetch(`${req.provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: headers(req.provider),
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.3,
      max_tokens: req.maxTokens ?? 2048,
      stream: false,
      ...(req.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: withTimeout(req.signal, req.timeoutMs ?? 300_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${req.provider.id}/${req.model}: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  return stripThinking(content);
};

/** Lists the model ids a provider serves. */
export async function listModels(provider: ProviderConfig, timeoutMs = 5000): Promise<string[]> {
  const res = await fetch(`${provider.baseUrl}/models`, {
    headers: headers(provider),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { data?: { id: string }[] };
  return (data.data ?? []).map((m) => m.id);
}
