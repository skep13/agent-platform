import { createHash, type Hash } from "node:crypto";
import type { BedrockClient, FoundationModelSummary, InferenceProfileSummary } from "@aws-sdk/client-bedrock";
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type BedrockRuntimeClientConfig,
  type ContentBlock,
  type ConverseCommandInput,
  type ConverseStreamOutput,
  type ImageFormat,
  type Message,
  type TokenUsage,
  type Tool,
} from "@aws-sdk/client-bedrock-runtime";
import { CONFIG_USE_FIPS_ENDPOINT, ENV_USE_FIPS_ENDPOINT, getProfileName, loadSharedConfigFiles } from "@smithy/core/config";

export interface ProviderInfo {
  id: string;
  baseUrl: string;
  region?: string;
  profile?: string;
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

type KeptBlock = { text: string } | { reasoning: string; signature?: string } | { redacted: string } | { toolCallId: string };

interface KeptReply {
  model: string;
  after: string;
  blocks: KeptBlock[];
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  bedrockReasoning?: KeptReply;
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
const MAX_ATTEMPTS = 3;
const MAX_CAUSE_DEPTH = 5;
const FIRST_ERROR_STATUS = 400;
const JSON_INSTRUCTION = "Reply with one JSON object and nothing else.";
const SYSTEM_SEPARATOR = "\n\n";
const EMPTY_TOOL_RESULT = "(no output)";
const CACHE_POINT: ContentBlock = { cachePoint: { type: "default" } };
const CLAUDE_NAME = /claude/i;
const ERROR_NAME = /^[A-Za-z]{1,64}$/;
const REASON_WORD = /^[a-z_]{1,64}$/;
const TIMEOUT_CODE = /TIMEOUT|^ETIMEDOUT$/;
const CONNECTION_CODE = /^E[A-Z_0-9]+$/;
const MISSING_SIGN_IN = /^(?:CredentialsProviderError|TokenProviderError)$/;
const SIGN_IN = "sign in with aws login, aws sso login or aws configure, or name a profile, or a Bedrock key with apiKeyEnv or apiKeyFile";
const REFUSED_SIGN_IN_STATUSES = [401, 403];
const FINISHED_REASONS = ["end_turn", "tool_use", "stop_sequence", "max_tokens"];
const REFUSED_REASONS = ["content_filtered", "guardrail_intervened", "refusal"];
const RUNTIME_HOST_PREFIX = "//bedrock-runtime.";
const CONTROL_HOST_PREFIX = "//bedrock.";
const IMAGE_FORMATS: Record<string, ImageFormat> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp" };
const USER_AGENT: [string, string?][] = [["aws-sdk-js"]];
const TRACE_HEADERS_TAG = "TRACE_CONTEXT_PROPAGATION";
const SILENT_LOGGER = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

const STATUS_OF_STREAM_ERROR: Record<string, number> = {
  ThrottlingException: 429,
  ServiceUnavailableException: 503,
  InternalServerException: 500,
  ModelStreamErrorException: 502,
  ModelTimeoutException: 408,
  ValidationException: 400,
};

type StopReason = "timeout" | "stopped";

class KnownFailure extends Error {
  constructor(text: string) {
    super(text);
    this.name = "KnownFailure";
  }
}

interface Call {
  where: string;
  signal: AbortSignal;
  timeoutMs: number;
  stoppedBy: () => StopReason | undefined;
  onFinish: (cleanUp: () => void) => void;
  finish: () => void;
}

function startCall(where: string, requestedTimeoutMs: number, callerSignal: AbortSignal | undefined): Call {
  const timeoutMs = Math.min(Math.max(requestedTimeoutMs, 0), LONGEST_TIMER_MS);
  const controller = new AbortController();
  const cleanUps: (() => void)[] = [];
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
    onFinish: (cleanUp) => cleanUps.push(cleanUp),
    finish: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerStop);
      for (const cleanUp of cleanUps) cleanUp();
    },
  };
}

const isTrueInAnyCase = (value: string | undefined): boolean => value?.trim().toLowerCase() === "true";

async function whereFipsIsAsked(provider: ProviderInfo): Promise<string | undefined> {
  const variable = process.env[ENV_USE_FIPS_ENDPOINT];
  if (isTrueInAnyCase(variable)) return `${ENV_USE_FIPS_ENDPOINT} is true in the environment`;
  if (variable === "false") return undefined;
  const profile = getProfileName({ profile: provider.profile });
  const { configFile, credentialsFile } = await loadSharedConfigFiles({ ignoreCache: true });
  const settings = { ...credentialsFile[profile], ...configFile[profile] };
  return isTrueInAnyCase(settings[CONFIG_USE_FIPS_ENDPOINT]) ? `${CONFIG_USE_FIPS_ENDPOINT} is true in the AWS profile "${profile}"` : undefined;
}

async function refuseWhenFipsIsAsked(where: string, provider: ProviderInfo): Promise<void> {
  const found = await whereFipsIsAsked(provider);
  if (found) throw new KnownFailure(`${where}: ${found}, but this kind of provider cannot use AWS's FIPS addresses, so nothing was sent; if you must use FIPS, remove this provider, and if not, turn that setting off`);
}

type SignIn = Pick<BedrockRuntimeClientConfig, "token" | "profile" | "authSchemePreference">;

function signInWith(provider: ProviderInfo, credentials: Credentials): SignIn {
  if (credentials.apiKey) return { token: { token: credentials.apiKey }, authSchemePreference: ["httpBearerAuth"] };
  return provider.profile ? { profile: provider.profile, authSchemePreference: ["sigv4"] } : {};
}

function clientSettings(provider: ProviderInfo, credentials: Credentials, endpoint: string) {
  if (!provider.region) throw new KnownFailure(`${provider.id}: a Bedrock provider needs a region`);
  return {
    region: provider.region,
    endpoint,
    useDualstackEndpoint: false,
    userAgentAppId: "",
    defaultUserAgentProvider: async () => USER_AGENT,
    maxAttempts: MAX_ATTEMPTS,
    logger: SILENT_LOGGER,
    ...signInWith(provider, credentials),
  };
}

function runtimeClient(call: Call, provider: ProviderInfo, credentials: Credentials): BedrockRuntimeClient {
  const client = new BedrockRuntimeClient(clientSettings(provider, credentials, provider.baseUrl));
  client.middlewareStack.removeByTag(TRACE_HEADERS_TAG);
  call.onFinish(() => client.destroy());
  return client;
}

async function controlClient(call: Call, provider: ProviderInfo, credentials: Credentials): Promise<BedrockClient> {
  const { BedrockClient } = await import("@aws-sdk/client-bedrock");
  const client = new BedrockClient(clientSettings(provider, credentials, provider.baseUrl.replace(RUNTIME_HOST_PREFIX, CONTROL_HOST_PREFIX)));
  client.middlewareStack.removeByTag(TRACE_HEADERS_TAG);
  call.onFinish(() => client.destroy());
  return client;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

function causesOf(error: unknown): object[] {
  const causes: object[] = [];
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && isObject(current); depth++) {
    causes.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return causes;
}

function nameOf(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "unknown error";
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
  return typeof status === "number" && status >= FIRST_ERROR_STATUS ? status : STATUS_OF_STREAM_ERROR[nameOf(error)];
}

function signInAdvice(status: number): string {
  return REFUSED_SIGN_IN_STATUSES.includes(status) ? `: the sign-in was refused, or it may not use this model in this region; ${SIGN_IN}, and check its access to the model` : "";
}

function failureText(call: Call, error: unknown): string {
  if (error instanceof KnownFailure) return error.message;
  const status = statusOf(error);
  if (status !== undefined) return `${call.where}: HTTP ${status} ${nameOf(error)}${signInAdvice(status)}`;
  const causes = causesOf(error);
  if (causes.some((cause) => MISSING_SIGN_IN.test(nameOf(cause)))) return `${call.where}: no usable AWS sign-in was found; ${SIGN_IN}`;
  const codes = causes.map((cause) => (cause as { code?: unknown }).code).filter((code): code is string => typeof code === "string");
  if (nameOf(error) === "TimeoutError" || codes.some((code) => TIMEOUT_CODE.test(code))) return `${call.where}: the connection timed out`;
  if (codes.some((code) => CONNECTION_CODE.test(code))) return `${call.where}: the connection to the API failed`;
  return `${call.where}: failed (${nameOf(error)})`;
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

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}

type JsonDocument = NonNullable<NonNullable<ContentBlock["toolUse"]>["input"]>;

function toolInput(raw: string): JsonDocument {
  const parsed = parseJsonOrUndefined(raw);
  return (isPlainObject(parsed) ? parsed : { arguments: raw }) as JsonDocument;
}

function imageBlock(where: string, image: ImageInput): ContentBlock {
  const format = IMAGE_FORMATS[image.mediaType];
  if (!format) throw new KnownFailure(`${where}: Bedrock models are sent only ${Object.keys(IMAGE_FORMATS).join(", ")} images, not ${image.mediaType}`);
  return { image: { format, source: { bytes: Buffer.from(image.base64, "base64") } } };
}

const textBlocks = (text: string | null): ContentBlock[] => (text?.trim() ? [{ text }] : []);

function toolUseBlock(call: ToolCall): ContentBlock {
  return { toolUse: { toolUseId: call.id, name: call.name, input: toolInput(call.arguments) } };
}

function keptBlock(block: KeptBlock, calls: ToolCall[]): ContentBlock {
  if ("text" in block) return { text: block.text };
  if ("redacted" in block) return { reasoningContent: { redactedContent: Buffer.from(block.redacted, "base64") } };
  if ("toolCallId" in block) return toolUseBlock(calls.find((call) => call.id === block.toolCallId)!);
  return { reasoningContent: { reasoningText: { text: block.reasoning, ...(block.signature ? { signature: block.signature } : {}) } } };
}

function replyWithReasoning(content: string | null, calls: ToolCall[], where: string, after: string): ContentBlock[] | undefined {
  const kept = calls[0]?.bedrockReasoning;
  if (!kept || kept.model !== where || kept.after !== after) return undefined;
  const text = kept.blocks.map((block) => ("text" in block ? block.text : "")).join("");
  const ids = kept.blocks.flatMap((block) => ("toolCallId" in block ? [block.toolCallId] : []));
  if (text !== (content ?? "") || ids.join() !== calls.map((call) => call.id).join()) return undefined;
  return kept.blocks.map((block) => keptBlock(block, calls));
}

function addToHash(hash: Hash, value: unknown): void {
  hash.update(`${JSON.stringify(value)}\n`);
}

function blocksOf(where: string, message: AgentMessage, sent: Hash): ContentBlock[] {
  if (message.role === "tool") return [{ toolResult: { toolUseId: message.toolCallId, content: [{ text: message.content.trim() ? message.content : EMPTY_TOOL_RESULT }] } }];
  if ("toolCalls" in message) return replyWithReasoning(message.content, message.toolCalls, where, sent.copy().digest("hex")) ?? [...textBlocks(message.content), ...message.toolCalls.map(toolUseBlock)];
  const images = message.role === "user" ? (message.images ?? []).map((image) => imageBlock(where, image)) : [];
  return [...images, ...textBlocks(message.content)];
}

function toBedrockMessages(where: string, messages: AgentMessage[], sent: Hash): Message[] {
  const out: Message[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const content = blocksOf(where, message, sent);
    if (!content.length) continue;
    const role = message.role === "assistant" ? "assistant" : "user";
    addToHash(sent, { role, content });
    const previous = out.at(-1);
    if (previous?.role === role) previous.content!.push(...content);
    else out.push({ role, content });
  }
  return out;
}

function systemText(messages: AgentMessage[], json: boolean): string {
  const parts = messages.filter((m): m is ChatMessage => m.role === "system").map((m) => m.content);
  if (json) parts.push(JSON_INSTRUCTION);
  return parts.filter((part) => part.trim()).join(SYSTEM_SEPARATOR);
}

function toBedrockTool(tool: ToolSpec): Tool {
  return { toolSpec: { name: tool.name, ...(tool.description.trim() ? { description: tool.description } : {}), inputSchema: { json: tool.parameters as JsonDocument } } };
}

interface Prompt {
  input: ConverseCommandInput;
  fingerprint: string;
}

function promptFor(where: string, req: ChatRequest | TurnRequest, defaultMaxTokens: number, json: boolean, tools: ToolSpec[]): Prompt {
  const isClaude = CLAUDE_NAME.test(req.model);
  const system = systemText(req.messages, json);
  const given = { ...(system ? { system: [{ text: system }] } : {}), ...(tools.length ? { toolConfig: { tools: tools.map(toBedrockTool) } } : {}) };
  const sent = createHash("sha256");
  addToHash(sent, given);
  const messages = toBedrockMessages(where, req.messages, sent);
  const fingerprint = sent.digest("hex");
  if (isClaude) messages.at(-1)?.content!.push(CACHE_POINT);
  const inferenceConfig = { maxTokens: req.maxTokens ?? defaultMaxTokens, ...(req.temperature === undefined || isClaude ? {} : { temperature: req.temperature }) };
  return { input: { modelId: req.model, messages, inferenceConfig, ...given }, fingerprint };
}

function usageFrom(reported: TokenUsage | undefined): Usage | undefined {
  if (typeof reported?.inputTokens !== "number" || typeof reported.outputTokens !== "number") return undefined;
  const cacheReadTokens = reported.cacheReadInputTokens ?? 0;
  const cacheWriteTokens = reported.cacheWriteInputTokens ?? 0;
  return {
    inputTokens: reported.inputTokens + cacheReadTokens + cacheWriteTokens,
    outputTokens: reported.outputTokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
  };
}

type Piece = { text: string } | { reasoning: string; signature?: string } | { redacted: string } | { call: ToolCall };

interface Reply {
  pieces: Piece[];
  stopReason: string | undefined;
  usage: Usage | undefined;
}

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

function pieceFrom(block: ContentBlock): Piece | undefined {
  if (block.text !== undefined) return { text: block.text };
  if (block.toolUse) return { call: { id: block.toolUse.toolUseId ?? "", name: block.toolUse.name ?? "", arguments: JSON.stringify(block.toolUse.input ?? {}) } };
  const reasoning = block.reasoningContent;
  if (reasoning?.reasoningText) return { reasoning: reasoning.reasoningText.text ?? "", ...(reasoning.reasoningText.signature ? { signature: reasoning.reasoningText.signature } : {}) };
  return reasoning?.redactedContent ? { redacted: toBase64(reasoning.redactedContent) } : undefined;
}

interface PartialBlock {
  text?: string;
  reasoning?: string;
  signature?: string;
  redacted?: Uint8Array[];
  tool?: { id: string; name: string; input: string };
}

function pieceFromPartial({ text, reasoning, signature, redacted, tool }: PartialBlock): Piece | undefined {
  if (tool) return { call: { id: tool.id, name: tool.name, arguments: tool.input.trim() ? tool.input : "{}" } };
  if (redacted) return { redacted: toBase64(Buffer.concat(redacted)) };
  if (reasoning !== undefined || signature !== undefined) return { reasoning: reasoning ?? "", ...(signature ? { signature } : {}) };
  return text === undefined ? undefined : { text };
}

class StreamedReply {
  private blocks = new Map<number, PartialBlock>();
  private stopReason: string | undefined;
  private usage: Usage | undefined;

  constructor(
    private onText: (delta: string) => void,
    private onUsage: (usage: Usage) => void,
  ) {}

  private blockAt(index: number | undefined): PartialBlock {
    const key = index ?? 0;
    const known = this.blocks.get(key);
    if (known) return known;
    const fresh: PartialBlock = {};
    this.blocks.set(key, fresh);
    return fresh;
  }

  add(event: ConverseStreamOutput): void {
    const started = event.contentBlockStart;
    if (started?.start?.toolUse) this.blockAt(started.contentBlockIndex).tool = { id: started.start.toolUse.toolUseId ?? "", name: started.start.toolUse.name ?? "", input: "" };
    if (event.contentBlockDelta?.delta) this.addDelta(this.blockAt(event.contentBlockDelta.contentBlockIndex), event.contentBlockDelta.delta);
    if (event.messageStop) this.stopReason = event.messageStop.stopReason;
    const usage = usageFrom(event.metadata?.usage);
    if (!usage) return;
    this.usage = usage;
    this.onUsage(usage);
  }

  private addDelta(block: PartialBlock, delta: NonNullable<NonNullable<ConverseStreamOutput["contentBlockDelta"]>["delta"]>): void {
    if (delta.text !== undefined) {
      block.text = (block.text ?? "") + delta.text;
      if (delta.text) this.onText(delta.text);
    }
    if (delta.toolUse && block.tool) block.tool.input += delta.toolUse.input ?? "";
    const reasoning = delta.reasoningContent;
    if (reasoning?.text !== undefined) block.reasoning = (block.reasoning ?? "") + reasoning.text;
    if (reasoning?.signature !== undefined) block.signature = (block.signature ?? "") + reasoning.signature;
    if (reasoning?.redactedContent) (block.redacted ??= []).push(reasoning.redactedContent);
  }

  finished(): Reply {
    const inOrder = [...this.blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => pieceFromPartial(block));
    return { pieces: inOrder.filter((piece) => piece !== undefined), stopReason: this.stopReason, usage: this.usage };
  }
}

async function converse(call: Call, client: BedrockRuntimeClient, input: ConverseCommandInput, onUsage: (usage: Usage) => void): Promise<Reply> {
  const response = await client.send(new ConverseCommand(input), { abortSignal: call.signal });
  const usage = usageFrom(response.usage);
  if (usage) onUsage(usage);
  const pieces = (response.output?.message?.content ?? []).map(pieceFrom).filter((piece) => piece !== undefined);
  return { pieces, stopReason: response.stopReason, usage };
}

async function converseStreaming(call: Call, client: BedrockRuntimeClient, input: ConverseCommandInput, onUsage: (usage: Usage) => void, onText: (delta: string) => void): Promise<Reply> {
  const response = await client.send(new ConverseStreamCommand(input), { abortSignal: call.signal });
  const reply = new StreamedReply(onText, onUsage);
  for await (const event of response.stream ?? []) {
    call.signal.throwIfAborted();
    reply.add(event);
  }
  return reply.finished();
}

function refuseUnfinished(where: string, { stopReason, pieces }: Reply): void {
  if (stopReason === undefined) throw new KnownFailure(`${where}: the reply ended before a stop reason`);
  if (REFUSED_REASONS.includes(stopReason)) throw new KnownFailure(`${where}: the model refused this request (stop reason "${stopReason}")`);
  if (stopReason === "model_context_window_exceeded") throw new KnownFailure(`${where}: the conversation is longer than the model's context window`);
  if (!FINISHED_REASONS.includes(stopReason)) throw new KnownFailure(`${where}: the reply was stopped (${REASON_WORD.test(stopReason) ? stopReason : "an unrecognized reason"})`);
  if (stopReason === "max_tokens" && pieces.some((piece) => "call" in piece)) throw new KnownFailure(`${where}: the reply reached max_tokens while writing a tool call, so the call is incomplete and was not passed on`);
}

function reasoningIn(where: string, pieces: Piece[], after: string): { bedrockReasoning?: KeptReply } {
  if (!pieces.some((piece) => "reasoning" in piece || "redacted" in piece)) return {};
  return { bedrockReasoning: { model: where, after, blocks: pieces.map((piece) => ("call" in piece ? { toolCallId: piece.call.id } : piece)) } };
}

function readTurn(where: string, reply: Reply, fingerprint: string): Turn {
  refuseUnfinished(where, reply);
  const content = reply.pieces.map((piece) => ("text" in piece ? piece.text : "")).join("");
  const calls = reply.pieces.flatMap((piece) => ("call" in piece ? [piece.call] : []));
  if (calls.some((call) => !call.id || !call.name)) throw new KnownFailure(`${where}: the model sent a tool call with no id or name`);
  const toolCalls = calls.map((call, index) => (index === 0 ? { ...call, ...reasoningIn(where, reply.pieces, fingerprint) } : call));
  return { content, toolCalls, ...(reply.usage ? { usage: reply.usage } : {}) };
}

async function converseOnce(req: ChatRequest | TurnRequest, credentials: Credentials, defaults: { maxTokens: number; json: boolean; tools: ToolSpec[] }, onText?: (delta: string) => void): Promise<Turn> {
  const where = `${req.provider.id}/${req.model}`;
  return runCall(where, req.timeoutMs ?? REQUEST_TIMEOUT_MS, req.signal, async (call) => {
    await refuseWhenFipsIsAsked(where, req.provider);
    call.signal.throwIfAborted();
    const { input, fingerprint } = promptFor(where, req, defaults.maxTokens, defaults.json, defaults.tools);
    const client = runtimeClient(call, req.provider, credentials);
    const unlessStopped = <T>(report: ((value: T) => void) | undefined) => (value: T) => {
      if (!call.signal.aborted) report?.(value);
    };
    const reply = onText ? await converseStreaming(call, client, input, unlessStopped(req.onUsage), unlessStopped(onText)) : await converse(call, client, input, unlessStopped(req.onUsage));
    return readTurn(where, reply, fingerprint);
  });
}

const FOUNDATION_MODEL_IN_ARN = /foundation-model\/(.+)$/;

const REGION_IN_ARN = /^arn:[^:]*:bedrock:([^:]*):/;
const REGION_AREA = /^[a-z]{2}(?:-gov)?(?=-)/;
const GLOBAL_PROFILE = /^global\./;

const areaOf = (region: string | undefined): string | undefined => REGION_AREA.exec(region ?? "")?.[0];

function staysInArea(profile: InferenceProfileSummary, region: string | undefined): boolean {
  const area = areaOf(region);
  if (!area || GLOBAL_PROFILE.test(profile.inferenceProfileId ?? "")) return false;
  return (profile.models ?? []).every((model) => areaOf(REGION_IN_ARN.exec(model.modelArn ?? "")?.[1]) === area);
}

const isUsable = (model: FoundationModelSummary): boolean => model.modelLifecycle?.status !== "LEGACY";

function idsToOffer(models: FoundationModelSummary[], profiles: InferenceProfileSummary[], region: string | undefined): string[] {
  const usable = new Map(models.filter(isUsable).map((model) => [model.modelId, model]));
  const onDemand = [...usable.values()].filter((model) => model.inferenceTypesSupported?.includes("ON_DEMAND")).map((model) => model.modelId);
  const reachesUsable = (profile: InferenceProfileSummary) => profile.models?.some((model) => usable.has(FOUNDATION_MODEL_IN_ARN.exec(model.modelArn ?? "")?.[1]));
  const viaProfile = profiles.filter((profile) => profile.status === "ACTIVE" && staysInArea(profile, region) && reachesUsable(profile)).map((profile) => profile.inferenceProfileId);
  return [...onDemand, ...viaProfile].filter((id) => id !== undefined);
}

async function askForModels(call: Call, provider: ProviderInfo, credentials: Credentials): Promise<string[]> {
  const { ListFoundationModelsCommand, paginateListInferenceProfiles } = await import("@aws-sdk/client-bedrock");
  const client = await controlClient(call, provider, credentials);
  const { modelSummaries = [] } = await client.send(new ListFoundationModelsCommand({ byOutputModality: "TEXT" }), { abortSignal: call.signal });
  const profiles: InferenceProfileSummary[] = [];
  for await (const page of paginateListInferenceProfiles({ client }, {}, { abortSignal: call.signal })) profiles.push(...(page.inferenceProfileSummaries ?? []));
  return idsToOffer(modelSummaries, profiles, provider.region);
}

async function checkSignIn(call: Call, provider: ProviderInfo, credentials: Credentials): Promise<void> {
  const usesBearerKey = credentials.apiKey !== undefined || (!provider.profile && !!process.env.AWS_BEARER_TOKEN_BEDROCK);
  if (!usesBearerKey) await runtimeClient(call, provider, credentials).config.credentials();
}

export const adapter = {
  async chat(req: ChatRequest, credentials: Credentials): Promise<string> {
    return (await converseOnce(req, credentials, { maxTokens: CHAT_MAX_TOKENS, json: req.json === true, tools: [] })).content;
  },

  async turn(req: TurnRequest, credentials: Credentials): Promise<Turn> {
    return converseOnce(req, credentials, { maxTokens: TURN_MAX_TOKENS, json: false, tools: req.tools ?? [] }, req.onText);
  },

  async listModels(provider: ProviderInfo, credentials: Credentials, timeoutMs: number): Promise<string[]> {
    return runCall(provider.id, timeoutMs, undefined, async (call) => {
      await refuseWhenFipsIsAsked(provider.id, provider);
      if (!provider.include?.length) return askForModels(call, provider, credentials);
      await checkSignIn(call, provider, credentials);
      return provider.include;
    });
  },
};
