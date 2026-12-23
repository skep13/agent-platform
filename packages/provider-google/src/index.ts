import { createHash } from "node:crypto";
import { ApiError, GoogleGenAI, type Content, type GenerateContentConfig, type GenerateContentResponse, type Model, type Part } from "@google/genai";

export interface ProviderInfo {
  id: string;
  kind?: string;
  baseUrl: string;
  region?: string;
  project?: string;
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
  googleThoughtSignature?: string;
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

const GENERATE_ACTION = "generateContent";
const CHAT_MAX_TOKENS = 2048;
const TURN_MAX_TOKENS = 4096;
const CHAT_TEMPERATURE = 0.3;
const TURN_TEMPERATURE = 0.2;
const RETRY_ATTEMPTS = 3;
const CALL_ID_HASH_LENGTH = 16;
const REQUEST_TIMEOUT_MS = 300_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const API_VERSION = "v1beta";
const VERTEX_API_VERSION = "v1beta1";
const VERTEX_MODEL_PREFIX = /^publishers\/google\/models\//;
const VERTEX_CHAT_MODEL = /^gemini-(?!.*(?:embedding|image|tts|live|audio))/;
const VERTEX_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const QUOTA_PROJECT_HEADER = "x-goog-user-project";
const VERTEX_SIGN_IN = "sign in with gcloud auth application-default login, or name a credentials file in GOOGLE_APPLICATION_CREDENTIALS";
const REFUSED_SIGN_IN_STATUSES = [401, 403];
const JSON_INSTRUCTION = "Reply with one JSON object and nothing else.";
const SYSTEM_SEPARATOR = "\n\n";
const STATUS_WORD = /^[A-Z][A-Z_]{0,63}$/;
const ERROR_NAME = /^[A-Za-z]{1,64}$/;
const TIMEOUT_CODE = /TIMEOUT|^ETIMEDOUT$/;
const CONNECTION_CODE = /^(UND_ERR_[A-Z_]+|E[A-Z]+)$/;
const MAX_CAUSE_DEPTH = 5;
const QUIETED_CONSOLE_METHODS = ["debug", "info", "warn", "error", "log"] as const;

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

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function imagePart(where: string, image: ImageInput): Part {
  if (!IMAGE_TYPES.includes(image.mediaType)) throw new KnownFailure(`${where}: Google models are sent only ${IMAGE_TYPES.join(", ")} images, not ${image.mediaType}`);
  return { inlineData: { mimeType: image.mediaType, data: image.base64 } };
}

interface Call {
  where: string;
  client: GoogleGenAI;
  isVertex: boolean;
  hasReachedApi: () => boolean;
  signal: AbortSignal;
  timeoutMs: number;
  stoppedBy: () => StopReason | undefined;
  finish: (failed?: boolean) => void;
}

function describe(provider: ProviderInfo, model?: string): string {
  return model ? `${provider.id}/${model}` : provider.id;
}

function requireKey(where: string, credentials: Credentials): string {
  const apiKey = credentials.apiKey?.trim();
  if (!apiKey) throw new Error(`${where}: no Gemini API key; name one with apiKeyEnv or apiKeyFile`);
  return apiKey;
}

function clampTimeout(requestedMs: number): number {
  if (Number.isNaN(requestedMs)) return 0;
  return Math.min(Math.max(requestedMs, 0), LONGEST_TIMER_MS);
}

function fetchBoundTo(signal: AbortSignal): typeof fetch {
  return (input, init) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
}

async function quotaProjectInCredentialsFile(project: string): Promise<string | undefined> {
  const { GoogleAuth } = await import("google-auth-library");
  const auth = new GoogleAuth({ scopes: VERTEX_SCOPE, projectId: project });
  await auth.getClient();
  return (auth.jsonContent as { quota_project_id?: string } | null)?.quota_project_id;
}

async function vertexRequest(init: RequestInit | undefined, project: string): Promise<RequestInit> {
  const headers = new Headers(init?.headers);
  if (process.env.GOOGLE_CLOUD_QUOTA_PROJECT) {
    headers.delete(QUOTA_PROJECT_HEADER);
    const quotaProject = await quotaProjectInCredentialsFile(project);
    if (quotaProject) headers.set(QUOTA_PROJECT_HEADER, quotaProject);
  }
  return { ...init, headers, redirect: "manual" };
}

function withConsoleSilenced<T>(build: () => T): T {
  const saved = QUIETED_CONSOLE_METHODS.map((name) => [name, console[name]] as const);
  for (const name of QUIETED_CONSOLE_METHODS) console[name] = () => {};
  try {
    return build();
  } finally {
    for (const [name, method] of saved) console[name] = method;
  }
}

type Access = { apiKey: string } | { project: string; location: string };

function accessFor(where: string, provider: ProviderInfo, credentials: Credentials): Access {
  if (provider.kind !== "vertex") return { apiKey: requireKey(where, credentials) };
  if (!provider.project || !provider.region) throw new Error(`${where}: a Vertex AI provider needs a project and a region`);
  return { project: provider.project, location: provider.region };
}

function clientFor(provider: ProviderInfo, access: Access, send: typeof fetch): GoogleGenAI {
  const isVertex = "project" in access;
  return withConsoleSilenced(
    () =>
      new GoogleGenAI({
        ...access,
        enterprise: isVertex,
        vertexai: isVertex,
        apiVersion: isVertex ? VERTEX_API_VERSION : API_VERSION,
        httpOptions: { baseUrl: provider.baseUrl, retryOptions: { attempts: RETRY_ATTEMPTS }, fetch: send },
      }),
  );
}

function startCall(where: string, provider: ProviderInfo, access: Access, requestedTimeoutMs: number, callerSignal: AbortSignal | undefined): Call {
  const timeoutMs = clampTimeout(requestedTimeoutMs);
  const controller = new AbortController();
  const boundFetch = fetchBoundTo(controller.signal);
  const isVertex = "project" in access;
  let hasReachedApi = false;
  const client = clientFor(provider, access, async (input, init) => {
    hasReachedApi = true;
    return boundFetch(input, "project" in access ? await vertexRequest(init, access.project) : init);
  });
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
    client,
    isVertex,
    hasReachedApi: () => hasReachedApi,
    signal: controller.signal,
    timeoutMs,
    stoppedBy: () => reason,
    finish: (failed = false) => {
      clearTimeout(timer);
      if (failed) controller.abort();
      callerSignal?.removeEventListener("abort", onCallerStop);
    },
  };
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

function apiStatusWord(error: ApiError): string {
  const bodyStart = error.message.indexOf("{");
  if (bodyStart < 0) return "";
  const body = parseJsonOrUndefined(error.message.slice(bodyStart));
  const status = isPlainObject(body) && isPlainObject(body.error) ? body.error.status : undefined;
  return typeof status === "string" && STATUS_WORD.test(status) ? ` ${status}` : "";
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && isObject(current); depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") codes.push(code);
    current = (current as { cause?: unknown }).cause;
  }
  return codes;
}

function plainName(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return ERROR_NAME.test(name) ? name : "unknown error";
}

function signInAdvice(call: Call, status: number): string {
  if (!call.isVertex || !REFUSED_SIGN_IN_STATUSES.includes(status)) return "";
  return `: the sign-in was refused or may not use this model; ${VERTEX_SIGN_IN}, and check the project, its Vertex AI API and the roles it gives you`;
}

function failureText(call: Call, error: unknown): string {
  if (error instanceof KnownFailure) return error.message;
  if (error instanceof ApiError && Number.isInteger(error.status)) return `${call.where}: HTTP ${error.status}${apiStatusWord(error)}${signInAdvice(call, error.status)}`;
  if (error instanceof SignInFailed) return `${call.where}: no usable Google Cloud sign-in was found; ${VERTEX_SIGN_IN}`;
  if (call.isVertex && !call.hasReachedApi()) return `${call.where}: Google's client did not accept this request, so nothing was sent; check the name of the model`;
  const codes = errorCodes(error);
  if (codes.some((code) => TIMEOUT_CODE.test(code))) return `${call.where}: the connection timed out`;
  if (codes.some((code) => CONNECTION_CODE.test(code))) return `${call.where}: the connection to the API failed`;
  return `${call.where}: failed (${plainName(error)})`;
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
  let failed = false;
  try {
    const work = run();
    ignoreLateFailure(work);
    return await Promise.race([work, untilStopped(call.signal)]);
  } catch (e) {
    failed = true;
    const reason = call.stoppedBy();
    if (reason === "timeout") throw new Error(`${call.where}: no reply within ${call.timeoutMs} ms`);
    if (reason === "stopped") throw new Error(`${call.where}: stopped`);
    throw new Error(failureText(call, e));
  } finally {
    call.finish(failed);
  }
}

function startCallOrExplain(where: string, provider: ProviderInfo, access: Access, timeoutMs: number, callerSignal: AbortSignal | undefined): Call {
  try {
    return startCall(where, provider, access, timeoutMs, callerSignal);
  } catch (e) {
    throw new Error(`${where}: failed (${plainName(e)})`);
  }
}

async function runCall<T>(where: string, provider: ProviderInfo, credentials: Credentials, timeoutMs: number, callerSignal: AbortSignal | undefined, run: (call: Call) => Promise<T>): Promise<T> {
  const call = startCallOrExplain(where, provider, accessFor(where, provider, credentials), timeoutMs, callerSignal);
  return explainFailures(call, async () => {
    call.signal.throwIfAborted();
    try {
      return await run(call);
    } catch (e) {
      const mayLackSignIn = call.isVertex && !call.hasReachedApi() && !(e instanceof KnownFailure);
      if (mayLackSignIn) await checkVertexSignIn();
      throw e;
    }
  });
}

function toolArguments(raw: string): Record<string, unknown> {
  const parsed = parseJsonOrUndefined(raw);
  return isPlainObject(parsed) ? parsed : { arguments: raw };
}

function isFunctionResponseContent(content: Content | undefined): content is Content & { parts: Part[] } {
  return content?.role === "user" && !!content.parts?.every((part) => part.functionResponse);
}

function toContents(where: string, messages: AgentMessage[]): Content[] {
  const contents: Content[] = [];
  const pending = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      const name = pending.get(message.toolCallId);
      if (!name) throw new KnownFailure(`${where}: a tool result has no matching function call`);
      pending.delete(message.toolCallId);
      const part: Part = { functionResponse: { id: message.toolCallId, name, response: { result: message.content } } };
      const previous = contents.at(-1);
      if (isFunctionResponseContent(previous)) previous.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
      continue;
    }
    const images: Part[] = message.role === "user" && "images" in message ? (message.images ?? []).map((image) => imagePart(where, image)) : [];
    const parts: Part[] = [...images, ...(message.content ? [{ text: message.content }] : [])];
    if ("toolCalls" in message) {
      for (const call of message.toolCalls) {
        if (!call.id || !call.name || pending.has(call.id)) throw new KnownFailure(`${where}: tool calls need unique ids and names`);
        pending.set(call.id, call.name);
        parts.push({ functionCall: { id: call.id, name: call.name, args: toolArguments(call.arguments) }, ...(call.googleThoughtSignature ? { thoughtSignature: call.googleThoughtSignature } : {}) });
      }
    }
    if (parts.length) contents.push({ role: message.role === "assistant" ? "model" : "user", parts });
  }
  if (pending.size) throw new KnownFailure(`${where}: tool calls are missing their results`);
  return contents;
}

function systemText(messages: AgentMessage[], json: boolean): string | undefined {
  const parts = messages.filter((m): m is ChatMessage => m.role === "system").map((m) => m.content);
  if (json) parts.push(JSON_INSTRUCTION);
  const text = parts.filter((p) => p.trim()).join(SYSTEM_SEPARATOR);
  return text || undefined;
}

function toFunctionDeclarations(tools: ToolSpec[]): GenerateContentConfig["tools"] {
  return [{ functionDeclarations: tools.map((tool) => ({ name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters })) }];
}

interface GenerationSettings {
  maxTokens: number;
  temperature: number;
  json: boolean;
  tools?: ToolSpec[];
}

function generationConfig(req: ChatRequest | TurnRequest, signal: AbortSignal, settings: GenerationSettings): GenerateContentConfig {
  const systemInstruction = systemText(req.messages, settings.json);
  return {
    abortSignal: signal,
    automaticContinuation: false,
    temperature: req.temperature ?? settings.temperature,
    maxOutputTokens: req.maxTokens ?? settings.maxTokens,
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(settings.json ? { responseMimeType: "application/json" } : {}),
    ...(settings.tools?.length ? { tools: toFunctionDeclarations(settings.tools) } : {}),
  };
}

function plainReason(reason: string): string {
  return STATUS_WORD.test(reason) ? reason : "an unrecognized reason";
}

interface Chunk {
  parts: Part[];
  finishReason: string | undefined;
  continuationToken: string | undefined;
}

function readChunk(where: string, response: GenerateContentResponse): Chunk | undefined {
  const blocked = response.promptFeedback?.blockReason;
  if (blocked && blocked !== "BLOCKED_REASON_UNSPECIFIED") throw new KnownFailure(`${where}: Gemini blocked the prompt (${plainReason(blocked)})`);
  const candidate = response.candidates?.[0];
  if (!candidate) return undefined;
  const reason = candidate.finishReason === "FINISH_REASON_UNSPECIFIED" ? undefined : candidate.finishReason;
  if (reason && reason !== "STOP" && reason !== "MAX_TOKENS") throw new KnownFailure(`${where}: Gemini stopped the reply (${plainReason(reason)})`);
  return { parts: candidate.content?.parts ?? [], finishReason: reason, continuationToken: candidate.continuationToken };
}

function missingFinishReason(where: string): string {
  return `${where}: the Gemini reply ended before a finish reason`;
}

function visibleText(part: Part): string {
  return !part.thought && part.text ? part.text : "";
}

function generatedIdSeed(messages: AgentMessage[]): string {
  return createHash("sha256").update(JSON.stringify(messages)).digest("hex").slice(0, CALL_ID_HASH_LENGTH);
}

function usedCallIds(where: string, messages: AgentMessage[], calls: Part[]): Set<string> {
  const used = new Set(messages.flatMap((message) => ("toolCalls" in message ? message.toolCalls.map((call) => call.id) : [])));
  for (const part of calls) {
    const id = part.functionCall?.id;
    if (!id) continue;
    if (used.has(id)) throw new KnownFailure(`${where}: Gemini repeated a function call id`);
    used.add(id);
  }
  return used;
}

function toTurn(where: string, parts: Part[], messages: AgentMessage[], hitTokenLimit: boolean): Turn {
  const content = parts.map(visibleText).join("");
  const calls = parts.filter((part) => part.functionCall);
  if (hitTokenLimit && calls.length) throw new KnownFailure(`${where}: the reply reached MAX_TOKENS while writing a function call, so the call is incomplete and was not passed on`);
  const used = usedCallIds(where, messages, calls);
  const seed = generatedIdSeed(messages);
  const toolCalls = calls.map((part, index) => {
    const call = part.functionCall!;
    if (!call.name) throw new KnownFailure(`${where}: Gemini sent a function call with no name`);
    let id = call.id;
    if (!id) {
      id = `google_${seed}_${index}`;
      while (used.has(id)) id += "_";
      used.add(id);
    }
    return { id, name: call.name, arguments: JSON.stringify(call.args ?? {}), ...(part.thoughtSignature ? { googleThoughtSignature: part.thoughtSignature } : {}) };
  });
  if (!content.trim() && !toolCalls.length) throw new KnownFailure(`${where}: Gemini sent an empty reply`);
  return { content, toolCalls };
}

function sumOfKnown(...counts: (number | undefined)[]): number | undefined {
  const known = counts.filter((count) => count !== undefined);
  return known.length ? known.reduce((sum, count) => sum + count, 0) : undefined;
}

function usageOf(response: GenerateContentResponse): Usage | undefined {
  const reported = response.usageMetadata;
  const inputTokens = sumOfKnown(reported?.promptTokenCount, reported?.toolUsePromptTokenCount);
  if (inputTokens === undefined) return undefined;
  const outputTokens = sumOfKnown(reported?.candidatesTokenCount, reported?.thoughtsTokenCount) ?? (reported?.totalTokenCount === undefined ? undefined : reported.totalTokenCount - inputTokens);
  const cacheReadTokens = reported?.cachedContentTokenCount;
  return { inputTokens, ...(outputTokens === undefined ? {} : { outputTokens }), ...(cacheReadTokens ? { cacheReadTokens } : {}) };
}

async function generate(call: Call, req: ChatRequest | TurnRequest, settings: GenerationSettings, onText: ((delta: string) => void) | undefined): Promise<Turn> {
  const params = { model: req.model, contents: toContents(call.where, req.messages), config: generationConfig(req, call.signal, settings) };
  let usage: Usage | undefined;
  const noteUsage = (response: GenerateContentResponse) => {
    const reported = usageOf(response);
    if (!reported) return;
    usage = { ...usage, ...reported };
    req.onUsage?.(usage);
  };
  const withUsage = (turn: Turn): Turn => ({ ...turn, ...(usage ? { usage } : {}) });
  if (!onText) {
    const response = await call.client.models.generateContent(params);
    noteUsage(response);
    const chunk = readChunk(call.where, response);
    if (!chunk) throw new KnownFailure(`${call.where}: Gemini sent a reply with no candidates`);
    if (chunk.continuationToken) throw new KnownFailure(`${call.where}: Gemini sent a reply that needs continuing, which is not supported`);
    if (!chunk.finishReason) throw new KnownFailure(missingFinishReason(call.where));
    return withUsage(toTurn(call.where, chunk.parts, req.messages, chunk.finishReason === "MAX_TOKENS"));
  }
  const stream = await call.client.models.generateContentStream(params);
  const parts: Part[] = [];
  let hitTokenLimit = false;
  let finished = false;
  for await (const response of stream) {
    call.signal.throwIfAborted();
    noteUsage(response);
    const chunk = readChunk(call.where, response);
    if (!chunk) continue;
    hitTokenLimit ||= chunk.finishReason === "MAX_TOKENS";
    finished ||= !!chunk.finishReason;
    parts.push(...chunk.parts);
    for (const text of chunk.parts.map(visibleText)) {
      if (text && !call.signal.aborted) onText(text);
    }
  }
  if (!finished) throw new KnownFailure(missingFinishReason(call.where));
  return withUsage(toTurn(call.where, parts, req.messages, hitTokenLimit));
}

function canGenerateContent(model: Model): boolean {
  return !model.supportedActions || model.supportedActions.includes(GENERATE_ACTION);
}

async function checkVertexSignIn(): Promise<void> {
  const { GoogleAuth } = await import("google-auth-library");
  try {
    await new GoogleAuth({ scopes: VERTEX_SCOPE }).getAccessToken();
  } catch {
    throw new SignInFailed();
  }
}

async function listVertexModelIds(call: Call, include: string[] | undefined): Promise<string[]> {
  if (include?.length) {
    await checkVertexSignIn();
    return include;
  }
  const ids = (await listModelIds(call)).map((id) => id.replace(VERTEX_MODEL_PREFIX, ""));
  return ids.filter((id) => VERTEX_CHAT_MODEL.test(id));
}

async function listModelIds(call: Call): Promise<string[]> {
  const ids: string[] = [];
  const pager = await call.client.models.list({ config: { abortSignal: call.signal } });
  for await (const model of pager) {
    call.signal.throwIfAborted();
    if (model.name && canGenerateContent(model)) ids.push(model.name.replace(/^models\//, ""));
  }
  return ids;
}

export const adapter = {
  async chat(req: ChatRequest, credentials: Credentials): Promise<string> {
    const settings = { maxTokens: CHAT_MAX_TOKENS, temperature: CHAT_TEMPERATURE, json: req.json === true };
    const turn = await runCall(describe(req.provider, req.model), req.provider, credentials, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal, (call) => generate(call, req, settings, undefined));
    return turn.content;
  },

  async turn(req: TurnRequest, credentials: Credentials): Promise<Turn> {
    const settings = { maxTokens: TURN_MAX_TOKENS, temperature: TURN_TEMPERATURE, json: false, ...(req.tools ? { tools: req.tools } : {}) };
    return runCall(describe(req.provider, req.model), req.provider, credentials, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal, (call) => generate(call, req, settings, req.onText));
  },

  async listModels(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Promise<string[]> {
    return runCall(describe(provider), provider, credentials, timeoutMs, undefined, (call) => (call.isVertex ? listVertexModelIds(call, provider.include) : listModelIds(call)));
  },
};
