import Anthropic, { APIError } from "@anthropic-ai/sdk";

export interface ProviderInfo {
  id: string;
  baseUrl: string;
}

export interface Credentials {
  apiKey?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  provider: ProviderInfo;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  json?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type AgentMessage =
  | ChatMessage
  | { role: "assistant"; content: string | null; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface TurnRequest {
  provider: ProviderInfo;
  model: string;
  messages: AgentMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
}

export interface Turn {
  content: string;
  toolCalls: ToolCall[];
}

const CHAT_MAX_TOKENS = 2048;
const TURN_MAX_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 300_000;
const MAX_RETRIES = 2;
const ERROR_DETAIL_LENGTH = 200;
const CACHE_WHOLE_REQUEST: Anthropic.CacheControlEphemeral = { type: "ephemeral" };
const JSON_INSTRUCTION = "Reply with one JSON object and nothing else.";
const SYSTEM_SEPARATOR = "\n\n";

class RefusalError extends Error {
  constructor(where: string) {
    super(`${where}: the model refused this request (stop reason "refusal").`);
    this.name = "RefusalError";
  }
}

function clientFor(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Anthropic {
  return new Anthropic({
    baseURL: provider.baseUrl,
    timeout: timeoutMs,
    maxRetries: MAX_RETRIES,
    ...(credentials.apiKey ? { apiKey: credentials.apiKey } : {}),
  });
}

function describe(provider: ProviderInfo, model: string): string {
  return `${provider.id}/${model}`;
}

async function explainFailures<T>(where: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof APIError && e.status !== undefined) {
      throw new Error(`${where}: HTTP ${e.status} ${e.message.slice(0, ERROR_DETAIL_LENGTH)}`, { cause: e });
    }
    throw e;
  }
}

function systemText(messages: AgentMessage[], json: boolean): string | undefined {
  const parts = messages.filter((m): m is ChatMessage => m.role === "system").map((m) => m.content);
  if (json) parts.push(JSON_INSTRUCTION);
  const text = parts.filter((p) => p.trim()).join(SYSTEM_SEPARATOR);
  return text || undefined;
}

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolInput(rawArguments: string): Record<string, unknown> {
  const parsed = parseJsonOrUndefined(rawArguments);
  return isPlainObject(parsed) ? parsed : { arguments: rawArguments };
}

function isToolResultMessage(message: Anthropic.MessageParam | undefined): message is Anthropic.MessageParam & { content: Anthropic.ContentBlockParam[] } {
  return message?.role === "user" && Array.isArray(message.content) && message.content.every((block) => block.type === "tool_result");
}

function toAnthropicMessages(messages: AgentMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      const result: Anthropic.ToolResultBlockParam = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content };
      const previous = out.at(-1);
      if (isToolResultMessage(previous)) previous.content.push(result);
      else out.push({ role: "user", content: [result] });
      continue;
    }
    if ("toolCalls" in m) {
      const text: Anthropic.ContentBlockParam[] = m.content ? [{ type: "text", text: m.content }] : [];
      const calls: Anthropic.ContentBlockParam[] = m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: toolInput(c.arguments) }));
      out.push({ role: "assistant", content: [...text, ...calls] });
      continue;
    }
    if (m.content) out.push({ role: m.role, content: m.content });
  }
  return out;
}

function toAnthropicTools(tools: ToolSpec[]): Anthropic.Tool[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema }));
}

function readTurn(where: string, message: Anthropic.Message): Turn {
  if (message.stop_reason === "refusal") throw new RefusalError(where);
  const content = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
  const toolCalls = message.content
    .filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use")
    .map((block) => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }));
  return { content, toolCalls };
}

export const adapter = {
  async chat(req: ChatRequest, credentials: Credentials): Promise<string> {
    const where = describe(req.provider, req.model);
    const timeoutMs = req.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const client = clientFor(req.provider, credentials, timeoutMs);
    const system = systemText(req.messages, req.json === true);
    const message = await explainFailures(where, () =>
      client.messages.create(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? CHAT_MAX_TOKENS,
          messages: toAnthropicMessages(req.messages),
          cache_control: CACHE_WHOLE_REQUEST,
          ...(system ? { system } : {}),
        },
        { signal: req.signal, timeout: timeoutMs },
      ),
    );
    return readTurn(where, message).content;
  },

  async turn(req: TurnRequest, credentials: Credentials): Promise<Turn> {
    const where = describe(req.provider, req.model);
    const timeoutMs = req.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const client = clientFor(req.provider, credentials, timeoutMs);
    const system = systemText(req.messages, false);
    const params = {
      model: req.model,
      max_tokens: req.maxTokens ?? TURN_MAX_TOKENS,
      messages: toAnthropicMessages(req.messages),
      cache_control: CACHE_WHOLE_REQUEST,
      ...(system ? { system } : {}),
      ...(req.tools?.length ? { tools: toAnthropicTools(req.tools) } : {}),
    };
    const options = { signal: req.signal, timeout: timeoutMs };
    const onText = req.onText;
    const message = await explainFailures(where, () => {
      if (!onText) return client.messages.create(params, options);
      const stream = client.messages.stream(params, options);
      stream.on("text", (delta) => onText(delta));
      return stream.finalMessage();
    });
    return readTurn(where, message);
  },

  async listModels(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Promise<string[]> {
    const client = clientFor(provider, credentials, timeoutMs);
    return explainFailures(provider.id, async () => {
      const ids: string[] = [];
      for await (const model of client.models.list()) ids.push(model.id);
      return ids;
    });
  },
};
