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

// ---- Tool calling (used by the agent harness) -------------------------------------------

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** The arguments as the model wrote them: a JSON string, not yet checked. */
  arguments: string;
}

export type AgentMessage =
  | ChatMessage
  | { role: "assistant"; content: string | null; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface TurnRequest {
  provider: ProviderConfig;
  model: string;
  messages: AgentMessage[];
  /** Left out when the model can't take tools; the agent then asks for JSON actions in text. */
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Turn {
  content: string;
  toolCalls: ToolCall[];
}

/** One model turn that may ask for tools. Swapped for a fake in tests. */
export type TurnFn = (req: TurnRequest) => Promise<Turn>;

/** The provider or model refused the `tools` field. The agent falls back to JSON actions. */
export class ToolsUnsupportedError extends Error {
  constructor(detail: string) {
    super(`This model does not accept tool calls: ${detail}`);
    this.name = "ToolsUnsupportedError";
  }
}

function toWire(m: AgentMessage): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant" && "toolCalls" in m) {
    return {
      role: "assistant",
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    };
  }
  return { role: m.role, content: m.content };
}

/** One non-streaming chat completion with tools, over the OpenAI-compatible API. */
export const chatTurn: TurnFn = async (req) => {
  const res = await fetch(`${req.provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: headers(req.provider),
    body: JSON.stringify({
      model: req.model,
      messages: req.messages.map(toWire),
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 4096,
      stream: false,
      ...(req.tools?.length
        ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
        : {}),
    }),
    signal: withTimeout(req.signal, req.timeoutMs ?? 300_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (req.tools?.length && (res.status === 400 || res.status === 422 || res.status === 501) && /tool|function/i.test(body)) {
      throw new ToolsUnsupportedError(body.slice(0, 160));
    }
    throw new Error(`${req.provider.id}/${req.model}: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[];
  };
  const message = data.choices?.[0]?.message;
  const toolCalls = (message?.tool_calls ?? []).map((c, i) => ({
    id: c.id || `call_${i}`,
    name: c.function?.name ?? "",
    arguments: typeof c.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}),
  }));
  return { content: stripThinking(message?.content ?? ""), toolCalls };
};
