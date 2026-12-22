import Anthropic, { APIConnectionError, APIConnectionTimeoutError, APIError, CredentialsError } from "@anthropic-ai/sdk";

export interface ProviderInfo {
  id: string;
  baseUrl: string;
}

export interface Credentials {
  apiKey?: string;
}

export interface ImageInput {
  mediaType: string;
  base64: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: ImageInput[];
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ChatRequest {
  onUsage?: (usage: Usage) => void;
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
  onUsage?: (usage: Usage) => void;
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
  usage?: Usage;
  content: string;
  toolCalls: ToolCall[];
}

const CHAT_MAX_TOKENS = 2048;
const TURN_MAX_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 300_000;
const MAX_RETRIES = 2;
const CACHE_WHOLE_REQUEST: Anthropic.CacheControlEphemeral = { type: "ephemeral" };
const JSON_INSTRUCTION = "Reply with one JSON object and nothing else.";
const SYSTEM_SEPARATOR = "\n\n";

class RefusalError extends Error {
  constructor(where: string) {
    super(`${where}: the model refused this request (stop reason "refusal").`);
    this.name = "RefusalError";
  }
}

const SILENT_LOGGER = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const API_ERROR_TYPE = /^[a-z_]{1,64}$/;
const LONGEST_TIMER_MS = 2 ** 31 - 1;

type StopReason = "timeout" | "stopped";

interface RequestOptions {
  signal: AbortSignal;
  timeout: number;
  headers?: Record<string, string | null>;
}

interface Call {
  where: string;
  client: Anthropic;
  options: RequestOptions;
  timeoutMs: number;
  stoppedBy: () => StopReason | undefined;
  finish: () => void;
}

function fetchBoundTo(signal: AbortSignal): typeof fetch {
  return (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
}

function clientFor(provider: ProviderInfo, credentials: Credentials, timeoutMs: number, signal: AbortSignal): Anthropic {
  return new Anthropic({
    baseURL: provider.baseUrl,
    timeout: timeoutMs,
    maxRetries: MAX_RETRIES,
    logLevel: "off",
    logger: SILENT_LOGGER,
    fetch: fetchBoundTo(signal),
    ...(credentials.apiKey ? { apiKey: credentials.apiKey } : {}),
  });
}

function pinnedCredentialHeaders(credentials: Credentials): Record<string, string | null> | undefined {
  if (!credentials.apiKey) return undefined;
  return { Authorization: `Bearer ${credentials.apiKey}`, "X-Api-Key": null };
}

function startCall(where: string, provider: ProviderInfo, credentials: Credentials, requestedTimeoutMs: number, callerSignal: AbortSignal | undefined): Call {
  const timeoutMs = Math.min(Math.max(requestedTimeoutMs, 0), LONGEST_TIMER_MS);
  const controller = new AbortController();
  let reason: StopReason | undefined;
  const stopWith = (why: StopReason) => {
    if (reason) return;
    reason = why;
    controller.abort();
  };
  const onCallerStop = () => stopWith("stopped");
  const timer = setTimeout(() => stopWith("timeout"), timeoutMs);
  if (callerSignal?.aborted) stopWith("stopped");
  else callerSignal?.addEventListener("abort", onCallerStop, { once: true });
  const headers = pinnedCredentialHeaders(credentials);
  return {
    where,
    client: clientFor(provider, credentials, timeoutMs, controller.signal),
    options: { signal: controller.signal, timeout: timeoutMs, ...(headers ? { headers } : {}) },
    timeoutMs,
    stoppedBy: () => reason,
    finish: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerStop);
    },
  };
}

function describe(provider: ProviderInfo, model: string): string {
  return `${provider.id}/${model}`;
}

function apiErrorType(error: APIError): string {
  return typeof error.type === "string" && API_ERROR_TYPE.test(error.type) ? ` ${error.type}` : "";
}

function failureText(call: Call, error: unknown): string {
  if (error instanceof APIError && error.status !== undefined) return `${call.where}: HTTP ${error.status}${apiErrorType(error)}`;
  if (error instanceof APIConnectionTimeoutError) return `${call.where}: the connection timed out`;
  if (error instanceof APIConnectionError) return `${call.where}: could not connect to the API`;
  if (error instanceof CredentialsError) return `${call.where}: no Anthropic credentials found; name a key with apiKeyEnv or apiKeyFile, or sign in with ant auth login`;
  return `${call.where}: failed (${error instanceof Error ? error.name : "unknown error"})`;
}

function untilStopped(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = () => reject(new Error("stopped"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

function ignoreLateFailure(work: Promise<unknown>): void {
  work.catch(() => undefined);
}

async function explainFailures<T>(call: Call, run: () => Promise<T>): Promise<T> {
  try {
    const work = run();
    ignoreLateFailure(work);
    return await Promise.race([work, untilStopped(call.options.signal)]);
  } catch (e) {
    const reason = call.stoppedBy();
    if (reason === "timeout") throw new Error(`${call.where}: no reply within ${call.timeoutMs} ms`);
    if (reason === "stopped") throw new Error(`${call.where}: stopped`);
    throw new Error(failureText(call, e));
  } finally {
    call.finish();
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

const IMAGE_TYPES: Anthropic.Base64ImageSource["media_type"][] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

function isImageType(value: string): value is Anthropic.Base64ImageSource["media_type"] {
  return IMAGE_TYPES.includes(value as Anthropic.Base64ImageSource["media_type"]);
}

function imageBlock(image: ImageInput): Anthropic.ImageBlockParam {
  if (!isImageType(image.mediaType)) throw new Error(`Anthropic models take only ${IMAGE_TYPES.join(", ")} images, not ${image.mediaType}`);
  return { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } };
}

function withImages(m: ChatMessage): Anthropic.MessageParam {
  const text: Anthropic.ContentBlockParam[] = m.content ? [{ type: "text", text: m.content }] : [];
  return { role: "user", content: [...m.images!.map(imageBlock), ...text] };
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
    if (m.role === "user" && m.images?.length) out.push(withImages(m));
    else if (m.content) out.push({ role: m.role, content: m.content });
  }
  return out;
}

function toAnthropicTools(tools: ToolSpec[]): Anthropic.Tool[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema }));
}

function usageOf(message: Anthropic.Message): Usage | undefined {
  const reported = message.usage as Partial<Anthropic.Usage> | undefined;
  if (typeof reported?.input_tokens !== "number" || typeof reported.output_tokens !== "number") return undefined;
  const cacheReadTokens = reported.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = reported.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: reported.input_tokens + cacheReadTokens + cacheWriteTokens,
    outputTokens: reported.output_tokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
  };
}

function reportUsage(message: Anthropic.Message, onUsage: ((usage: Usage) => void) | undefined): void {
  const usage = usageOf(message);
  if (usage) onUsage?.(usage);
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
  const toolCallWasCutOff = message.stop_reason === "max_tokens" && toolCalls.length > 0;
  if (toolCallWasCutOff) {
    throw new Error(`${where}: the reply reached max_tokens while writing a tool call, so the call is incomplete and was not passed on.`);
  }
  const usage = usageOf(message);
  return { content, toolCalls, ...(usage ? { usage } : {}) };
}

export const adapter = {
  async chat(req: ChatRequest, credentials: Credentials): Promise<string> {
    const where = describe(req.provider, req.model);
    const call = startCall(where, req.provider, credentials, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal);
    const system = systemText(req.messages, req.json === true);
    const message = await explainFailures(call, () =>
      call.client.messages.create(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? CHAT_MAX_TOKENS,
          messages: toAnthropicMessages(req.messages),
          cache_control: CACHE_WHOLE_REQUEST,
          ...(system ? { system } : {}),
        },
        call.options,
      ),
    );
    reportUsage(message, req.onUsage);
    return readTurn(where, message).content;
  },

  async turn(req: TurnRequest, credentials: Credentials): Promise<Turn> {
    const where = describe(req.provider, req.model);
    const call = startCall(where, req.provider, credentials, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal);
    const system = systemText(req.messages, false);
    const params = {
      model: req.model,
      max_tokens: req.maxTokens ?? TURN_MAX_TOKENS,
      messages: toAnthropicMessages(req.messages),
      cache_control: CACHE_WHOLE_REQUEST,
      ...(system ? { system } : {}),
      ...(req.tools?.length ? { tools: toAnthropicTools(req.tools) } : {}),
    };
    const onText = req.onText;
    const message = await explainFailures(call, () => {
      if (!onText) return call.client.messages.create(params, call.options);
      const stream = call.client.messages.stream(params, call.options);
      stream.on("text", (delta) => {
        if (!call.options.signal.aborted) onText(delta);
      });
      stream.on("streamEvent", (_event, soFar) => {
        if (!call.options.signal.aborted) reportUsage(soFar, req.onUsage);
      });
      return stream.finalMessage();
    });
    reportUsage(message, req.onUsage);
    return readTurn(where, message);
  },

  async listModels(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Promise<string[]> {
    const call = startCall(provider.id, provider, credentials, timeoutMs, undefined);
    return explainFailures(call, async () => {
      const ids: string[] = [];
      for await (const model of call.client.models.list({}, call.options)) ids.push(model.id);
      return ids;
    });
  },
};
