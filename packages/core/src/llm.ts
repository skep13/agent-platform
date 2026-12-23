import { readFileSync } from "node:fs";
import { adapterFor, type AdapterCredentials } from "./adapters.js";
import type { ProviderConfig } from "./config.js";
import type { DataLevel } from "./data-policy.js";

export const CHAT_MAX_TOKENS = 2048;
export const TURN_MAX_TOKENS = 4096;

export interface ImageInput {
  mediaType: string;
  base64: string;
}

export interface LevelledNotes {
  text: string;
  level: DataLevel;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: ImageInput[];
  notes?: LevelledNotes;
}

function chatContentWire(m: ChatMessage): string | Record<string, unknown>[] {
  if (!m.images?.length) return m.content;
  const images = m.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }));
  return [...images, { type: "text", text: m.content }];
}

function chatWire(m: ChatMessage): Record<string, unknown> {
  return { role: m.role, content: chatContentWire(m) };
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

function reportedUsage(raw: { prompt_tokens?: number; completion_tokens?: number; cost?: number } | undefined): Usage | undefined {
  if (!raw) return undefined;
  return { inputTokens: raw.prompt_tokens, outputTokens: raw.completion_tokens, cost: raw.cost };
}

function mergedUsage(earlier: Usage | undefined, later: Usage | undefined): Usage | undefined {
  if (!later) return earlier;
  const merged: Usage = { ...earlier };
  for (const key of ["inputTokens", "outputTokens", "cost"] as const) {
    if (typeof later[key] === "number") merged[key] = later[key];
  }
  return Object.values(merged).some((value) => value !== undefined) ? merged : earlier;
}

export interface ChatRequest {
  onUsage?: (usage: Usage) => void;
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

function readApiKey(provider: ProviderConfig): string | undefined {
  let key = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  if (!key && provider.apiKeyFile) {
    try {
      key = readFileSync(provider.apiKeyFile, "utf8").trim();
    } catch {
      key = undefined;
    }
  }
  return key?.trim() || undefined;
}

function headers(provider: ProviderConfig): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const key = readApiKey(provider);
  if (key) h.authorization = `Bearer ${key}`;
  return h;
}

function adapterCredentials(provider: ProviderConfig): AdapterCredentials {
  const apiKey = readApiKey(provider);
  if (apiKey) return { apiKey };
  if (provider.apiKeyEnv) throw new Error(`${provider.id}: no API key in $${provider.apiKeyEnv}`);
  if (provider.apiKeyFile) throw new Error(`${provider.id}: no API key in ${provider.apiKeyFile}`);
  return {};
}

/** The model server answered with an error status. */
export class ModelHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ModelHttpError";
  }
}

function retryAfter(res: Response): number | undefined {
  const seconds = Number(res.headers.get("retry-after") || Number.NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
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
  const adapter = adapterFor(req.provider);
  if (adapter) {
    const credentials = adapterCredentials(req.provider);
    return (await adapter).chat(req, credentials);
  }
  const res = await fetch(`${req.provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: headers(req.provider),
    body: JSON.stringify({
      model: req.model,
      messages: req.messages.map(chatWire),
      temperature: req.temperature ?? 0.3,
      max_tokens: req.maxTokens ?? CHAT_MAX_TOKENS,
      stream: false,
      ...(req.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: withTimeout(req.signal, req.timeoutMs ?? 300_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ModelHttpError(`${req.provider.id}/${req.model}: HTTP ${res.status} ${body.slice(0, 200)}`, res.status, retryAfter(res));
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  };
  const usage = reportedUsage(data.usage);
  if (usage) req.onUsage?.(usage);
  const content = data.choices?.[0]?.message?.content ?? "";
  return stripThinking(content);
};

/** Lists the model ids a provider serves. */
export async function listModels(provider: ProviderConfig, timeoutMs = 5000): Promise<string[]> {
  const adapter = adapterFor(provider);
  if (adapter) {
    const credentials = adapterCredentials(provider);
    return (await adapter).listModels(provider, credentials, timeoutMs);
  }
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
  onUsage?: (usage: Usage) => void;
  provider: ProviderConfig;
  model: string;
  messages: AgentMessage[];
  /** Left out when the model can't take tools; the agent then asks for JSON actions in text. */
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** When set, the reply is streamed and each piece of visible text goes here as it arrives. */
  onText?: (delta: string) => void;
}

export interface Turn {
  usage?: Usage;
  /** The reply hit the token limit, so its end is missing. */
  cut?: boolean;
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
  return chatWire(m);
}

/**
 * Hides <think>…</think> blocks from streamed text, even when a tag is split across chunks.
 * Reasoning models put them before the answer; the full reply is cleaned again at the end.
 */
export class ThinkFilter {
  private pending = "";
  private inThink = false;

  push(chunk: string): string {
    this.pending += chunk;
    let out = "";
    for (;;) {
      const tag = this.inThink ? "</think>" : "<think>";
      const at = this.pending.indexOf(tag);
      if (at !== -1) {
        if (!this.inThink) out += this.pending.slice(0, at);
        this.pending = this.pending.slice(at + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      // Hold back a tail that might be the start of a tag.
      let keep = 0;
      for (let n = Math.min(tag.length - 1, this.pending.length); n > 0; n--) {
        if (tag.startsWith(this.pending.slice(-n))) {
          keep = n;
          break;
        }
      }
      if (!this.inThink) out += this.pending.slice(0, this.pending.length - keep);
      this.pending = this.pending.slice(this.pending.length - keep);
      return out;
    }
  }

  /** What is left when the stream ends. */
  flush(): string {
    const rest = this.inThink ? "" : this.pending;
    this.pending = "";
    return rest;
  }
}

/** Reads the data lines of a server-sent event stream. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buffer.startsWith("data:")) yield buffer.slice(5).trim();
}

interface StreamDelta {
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  choices?: { finish_reason?: string | null; delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
}

async function readStream(res: Response, onText: (delta: string) => void): Promise<Turn> {
  const filter = new ThinkFilter();
  let content = "";
  let sawData = false;
  let finished = false;
  let cut = false;
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  let usage: Usage | undefined;
  for await (const data of sseData(res.body!)) {
    if (data === "[DONE]") {
      finished = true;
      break;
    }
    sawData = true;
    let parsed: StreamDelta;
    try {
      parsed = JSON.parse(data) as StreamDelta;
    } catch {
      continue;
    }
    usage = mergedUsage(usage, reportedUsage(parsed.usage));
    if (parsed.choices?.[0]?.finish_reason === "length") cut = true;
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) continue;
    if (delta.content) {
      content += delta.content;
      const visible = filter.push(delta.content);
      if (visible) onText(visible);
    }
    for (const c of delta.tool_calls ?? []) {
      const slot = calls.get(c.index ?? 0) ?? { id: "", name: "", arguments: "" };
      if (c.id) slot.id = c.id;
      if (c.function?.name) slot.name += c.function.name;
      if (c.function?.arguments) slot.arguments += c.function.arguments;
      calls.set(c.index ?? 0, slot);
    }
  }
  if (!sawData && !finished) throw new Error("The model's reply ended before it said anything. The server may have dropped the connection.");
  const tail = filter.flush();
  if (tail) onText(tail);
  const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, arguments: c.arguments || "{}" }));
  return { content: stripThinking(content), toolCalls, ...(usage ? { usage } : {}), ...(cut ? { cut } : {}) };
}

/** One chat completion with tools, over the OpenAI-compatible API. Streams when `onText` is set. */
export const chatTurn: TurnFn = async (req) => {
  const adapter = adapterFor(req.provider);
  if (adapter) {
    const credentials = adapterCredentials(req.provider);
    return (await adapter).turn(req, credentials);
  }
  const res = await fetch(`${req.provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: headers(req.provider),
    body: JSON.stringify({
      model: req.model,
      messages: req.messages.map(toWire),
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? TURN_MAX_TOKENS,
      stream: req.onText !== undefined,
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
    throw new ModelHttpError(`${req.provider.id}/${req.model}: HTTP ${res.status} ${body.slice(0, 200)}`, res.status, retryAfter(res));
  }
  if (req.onText && /text\/event-stream/i.test(res.headers.get("content-type") ?? "")) return readStream(res, req.onText);
  if (req.onText && res.body && !/json/i.test(res.headers.get("content-type") ?? "")) return readStream(res, req.onText);
  const data = (await res.json()) as {
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    choices?: { finish_reason?: string | null; message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[];
  };
  const message = data.choices?.[0]?.message;
  const toolCalls = (message?.tool_calls ?? []).map((c, i) => ({
    id: c.id || `call_${i}`,
    name: c.function?.name ?? "",
    arguments: typeof c.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}),
  }));
  return { content: stripThinking(message?.content ?? ""), toolCalls, usage: reportedUsage(data.usage), ...(data.choices?.[0]?.finish_reason === "length" ? { cut: true } : {}) };
};
