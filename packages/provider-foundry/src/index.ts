import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError, OpenAIError, type ClientOptions } from "openai";

type Completion = OpenAI.Chat.Completions.ChatCompletion;
type CompletionRequest = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;
type MessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export interface ProviderInfo {
  id: string;
  baseUrl: string;
  include?: string[];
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
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const MAX_RETRIES = 2;
const API_PATH = "/openai/v1";
const ENTRA_SCOPE = "https://ai.azure.com/.default";
const HEADERS_VARIABLE = "OPENAI_CUSTOM_HEADERS";
const JSON_INSTRUCTION = "Reply with one JSON object and nothing else.";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const ERROR_WORD = /^[A-Za-z_]{1,64}$/;
const REFUSED_SIGN_IN_STATUSES = [401, 403];
const SIGN_IN = "sign in with az login, or name a key with apiKeyEnv or apiKeyFile";
const SILENT_LOGGER = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

type StopReason = "timeout" | "stopped";

class KnownFailure extends Error {
  constructor(text: string) {
    super(text);
    this.name = "KnownFailure";
  }
}

class SignInFailed extends Error {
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

interface Call {
  where: string;
  signal: AbortSignal;
  timeoutMs: number;
  stoppedBy: () => StopReason | undefined;
  finish: () => void;
}

function startCall(where: string, requestedTimeoutMs: number, callerSignal: AbortSignal | undefined): Call {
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
  return {
    where,
    signal: controller.signal,
    timeoutMs,
    stoppedBy: () => reason,
    finish: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerStop);
    },
  };
}

interface Connection {
  client: OpenAI;
  options: { signal: AbortSignal; timeout: number; headers: Record<string, string> };
}

function fetchBoundTo(signal: AbortSignal): typeof fetch {
  return (input, init) => fetch(input, { ...init, redirect: "manual", signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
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

async function connect(call: Call, provider: ProviderInfo, credentials: Credentials): Promise<Connection> {
  const token = credentials.apiKey ?? (await readEntraToken());
  call.signal.throwIfAborted();
  const settings: ClientOptions = {
    apiKey: token,
    adminAPIKey: null,
    organization: null,
    project: null,
    baseURL: `${provider.baseUrl}${API_PATH}`,
    timeout: call.timeoutMs,
    maxRetries: MAX_RETRIES,
    logLevel: "off",
    logger: SILENT_LOGGER,
    fetch: fetchBoundTo(call.signal),
  };
  const client = withoutVariable(HEADERS_VARIABLE, () => new OpenAI(settings));
  return { client, options: { signal: call.signal, timeout: call.timeoutMs, headers: { Authorization: `Bearer ${token}` } } };
}

function errorWord(error: APIError): string {
  const word = [error.code, error.type].find((value) => typeof value === "string" && ERROR_WORD.test(value));
  return word ? ` ${word}` : "";
}

function signInAdvice(status: number): string {
  return REFUSED_SIGN_IN_STATUSES.includes(status) ? `: the sign-in was refused or may not use this deployment; ${SIGN_IN}, and check the role it has on the resource` : "";
}

function failureText(call: Call, error: unknown): string {
  if (error instanceof KnownFailure) return error.message;
  if (error instanceof SignInFailed) return `${call.where}: no usable Microsoft Entra sign-in was found; ${SIGN_IN}`;
  if (error instanceof APIError && error.status !== undefined) return `${call.where}: HTTP ${error.status}${errorWord(error)}${signInAdvice(error.status)}`;
  if (error instanceof APIConnectionTimeoutError) return `${call.where}: the connection timed out`;
  if (error instanceof APIConnectionError) return `${call.where}: could not connect to the API`;
  return `${call.where}: failed (${error instanceof Error && ERROR_WORD.test(error.name) ? error.name : "unknown error"})`;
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

async function runCall<T>(where: string, timeoutMs: number, callerSignal: AbortSignal | undefined, run: (call: Call) => Promise<T>): Promise<T> {
  const call = startCall(where, timeoutMs, callerSignal);
  const runUnlessStopped = async () => {
    call.signal.throwIfAborted();
    return run(call);
  };
  try {
    const work = runUnlessStopped();
    ignoreLateFailure(work);
    return await Promise.race([work, untilStopped(call.signal)]);
  } catch (e) {
    const reason = call.stoppedBy();
    if (reason === "timeout") throw new Error(`${where}: no reply within ${call.timeoutMs} ms`);
    if (reason === "stopped") throw new Error(`${where}: stopped`);
    throw new Error(failureText(call, e));
  } finally {
    call.finish();
  }
}

function imagePart(where: string, image: ImageInput): OpenAI.Chat.Completions.ChatCompletionContentPart {
  if (!IMAGE_TYPES.includes(image.mediaType)) throw new KnownFailure(`${where}: Foundry models are sent only ${IMAGE_TYPES.join(", ")} images, not ${image.mediaType}`);
  return { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } };
}

function toMessage(where: string, message: AgentMessage): MessageParam {
  if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  if ("toolCalls" in message) {
    const calls = message.toolCalls.map((call) => ({ id: call.id, type: "function" as const, function: { name: call.name, arguments: call.arguments } }));
    return { role: "assistant", content: message.content, tool_calls: calls };
  }
  if (message.role !== "user" || !message.images?.length) return { role: message.role, content: message.content };
  const text = message.content ? [{ type: "text" as const, text: message.content }] : [];
  return { role: "user", content: [...message.images.map((image) => imagePart(where, image)), ...text] };
}

function toTool(tool: ToolSpec): OpenAI.Chat.Completions.ChatCompletionTool {
  return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

function requestFor(where: string, req: ChatRequest | TurnRequest, maxTokens: number, json: boolean, tools: ToolSpec[]): CompletionRequest {
  const instruction: MessageParam[] = json ? [{ role: "system", content: JSON_INSTRUCTION }] : [];
  return {
    model: req.model,
    messages: [...instruction, ...req.messages.map((message) => toMessage(where, message))],
    max_completion_tokens: req.maxTokens ?? maxTokens,
    ...(json ? { response_format: { type: "json_object" } } : {}),
    ...(tools.length ? { tools: tools.map(toTool) } : {}),
  };
}

function usageFrom(reported: OpenAI.CompletionUsage | null | undefined): Usage | undefined {
  if (typeof reported?.prompt_tokens !== "number" || typeof reported.completion_tokens !== "number") return undefined;
  const cacheReadTokens = reported.prompt_tokens_details?.cached_tokens;
  return { inputTokens: reported.prompt_tokens, outputTokens: reported.completion_tokens, ...(cacheReadTokens ? { cacheReadTokens } : {}) };
}

async function streamCompletion(where: string, { client, options }: Connection, request: CompletionRequest, onText: (delta: string) => void, onUsage: (usage: Usage | undefined) => void): Promise<Completion> {
  const stream = client.chat.completions.stream({ ...request, stream: true, stream_options: { include_usage: true } }, options);
  stream.on("content", (delta) => onText(delta));
  stream.on("chunk", (chunk) => onUsage(usageFrom(chunk.usage)));
  let hasFinished = false;
  stream.on("chunk", (chunk) => (hasFinished ||= chunk.choices.some((choice) => choice.finish_reason)));
  try {
    return await stream.finalChatCompletion();
  } catch (e) {
    if (e instanceof OpenAIError && !(e instanceof APIError) && !hasFinished) throw new KnownFailure(`${where}: the reply ended before a finish reason`);
    throw e;
  }
}

function readTurn(where: string, completion: Completion): Turn {
  const choice = completion.choices[0];
  if (!choice) throw new KnownFailure(`${where}: the model sent a reply with no choices`);
  if (choice.finish_reason === "content_filter" || choice.message.refusal) throw new KnownFailure(`${where}: the model refused this request (${choice.finish_reason === "content_filter" ? "content filter" : "refusal"})`);
  const toolCalls = (choice.message.tool_calls ?? []).flatMap((call) => (call.type === "function" ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }] : []));
  if (choice.finish_reason === "length" && toolCalls.length) throw new KnownFailure(`${where}: the reply reached max_completion_tokens while writing a tool call, so the call is incomplete and was not passed on`);
  const usage = usageFrom(completion.usage);
  return { content: choice.message.content ?? "", toolCalls, ...(usage ? { usage } : {}) };
}

async function complete(req: ChatRequest | TurnRequest, credentials: Credentials, defaults: { maxTokens: number; json: boolean; tools: ToolSpec[] }, onText?: (delta: string) => void): Promise<Turn> {
  const where = `${req.provider.id}/${req.model}`;
  return runCall(where, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal, async (call) => {
    const request = requestFor(where, req, defaults.maxTokens, defaults.json, defaults.tools);
    const connection = await connect(call, req.provider, credentials);
    const reportUsage = (usage: Usage | undefined) => {
      if (usage && !call.signal.aborted) req.onUsage?.(usage);
    };
    const reportText = (delta: string) => {
      if (!call.signal.aborted) onText?.(delta);
    };
    const completion = onText ? await streamCompletion(where, connection, request, reportText, reportUsage) : await connection.client.chat.completions.create(request, connection.options);
    if (!onText) reportUsage(usageFrom(completion.usage));
    return readTurn(where, completion);
  });
}

export const adapter = {
  async chat(req: ChatRequest, credentials: Credentials): Promise<string> {
    return (await complete(req, credentials, { maxTokens: CHAT_MAX_TOKENS, json: req.json === true, tools: [] })).content;
  },

  async turn(req: TurnRequest, credentials: Credentials): Promise<Turn> {
    return complete(req, credentials, { maxTokens: TURN_MAX_TOKENS, json: false, tools: req.tools ?? [] }, req.onText);
  },

  async listModels(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Promise<string[]> {
    return runCall(provider.id, timeoutMs, undefined, async () => {
      if (!provider.include?.length) throw new KnownFailure(`${provider.id}: name the deployments in include, since Foundry does not list them to a model client`);
      if (!credentials.apiKey) await readEntraToken();
      return provider.include;
    });
  },
};
