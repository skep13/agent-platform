import { isAbsolute, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";
import { parseInvocation } from "./args.js";
import { Client } from "./client.js";
import { UsageError } from "./errors.js";
import { readTextFileIfPresent, resolveToken } from "./token.js";
import type { ChatEvent } from "./types.js";

const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_SESSIONS = 64;
const MAX_IN_FLIGHT = 128;
const PERMISSION_TIMEOUT_MS = 60_000;
const CANCEL_SETTLE_MS = 10_000;
type ObjectValue = Record<string, unknown>;
type RpcId = string | number;
type CoreEvent = ChatEvent | { type: "step_start"; call: string };
interface Turn {
  stream: AbortController;
  cancel: AbortController;
  sent: Promise<unknown>;
  stopFailed: boolean;
  settle?: ReturnType<typeof setTimeout>;
}
interface Session {
  id: string;
  seen: number;
  turn?: Turn;
}
export interface AcpOptions {
  repo?: string;
  signal?: AbortSignal;
  err?: (text: string) => void;
  cancelSettleMs?: number;
}

class ProtocolError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

function object(value: unknown): value is ObjectValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never { throw new ProtocolError(-32602, message); }

function promptText(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) invalid("A nonempty prompt is required");
  const text = value.map(block => {
    if (!object(block)) invalid("Invalid content block");
    if (block.type === "text" && typeof block.text === "string") return block.text;
    if (block.type === "resource_link" && typeof block.uri === "string" && typeof block.name === "string") {
      return `${block.name}: ${block.uri}`;
    }
    return invalid("Only text and resource_link content are supported");
  }).join("\n");
  if (!text.trim()) invalid("The prompt must not be blank");
  return text;
}

export async function serveAcp(client: Client, input: Readable, output: Writable, options: AcpOptions = {}): Promise<void> {
  const cancelSettleMs = options.cancelSettleMs ?? CANCEL_SETTLE_MS;
  const sessions = new Map<string, Session>();
  const pending = new Map<string, (value: unknown) => void>();
  const operations = new Set<Promise<void>>();
  const activeIds = new Set<RpcId>();
  let initialized = false;
  let creatingSessions = 0;
  let nextId = 0;
  let writes = Promise.resolve();
  let closed = false;
  const send = (message: ObjectValue): Promise<void> => {
    if (closed) return Promise.resolve();
    const line = `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
    writes = writes.then(() => new Promise<void>((resolve, reject) => {
      output.write(line, error => error ? reject(error) : resolve());
    }));
    return writes;
  };
  const error = (id: RpcId | null, code: number, message: string) => send({ id, error: { code, message } });
  const update = (session: Session, value: ObjectValue) => send({ method: "session/update", params: { sessionId: session.id, update: value } });
  const text = (session: Session, value: string) => update(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
  const content = (value: string) => [{ type: "content", content: { type: "text", text: value } }];
  const getSession = (params: ObjectValue) => {
    const session = typeof params.sessionId === "string" ? sessions.get(params.sessionId) : undefined;
    if (!session) invalid("Unknown sessionId for this connection");
    return session;
  };
  const stop = async (session: Session) => {
    const turn = session.turn;
    if (!turn || turn.cancel.signal.aborted) return;
    turn.cancel.abort();
    try {
      await turn.sent;
      await client.chatAction(session.id, "stop");
    } catch (failure) {
      turn.stopFailed = true;
      turn.stream.abort();
      throw failure;
    }
    if (session.turn === turn) turn.settle = setTimeout(() => turn.stream.abort(), cancelSettleMs);
  };
  const halt = async (session: Session) => {
    const turn = session.turn;
    try { await stop(session); } finally { turn?.stream.abort(); }
  };
  const permission = async (session: Session, event: Extract<ChatEvent, { type: "approval" }>, signal: AbortSignal) => {
    const id = `permission-${++nextId}`;
    const result = new Promise<unknown>(resolve => pending.set(id, resolve));
    const cancel = () => pending.get(id)?.(undefined);
    const timer = setTimeout(cancel, PERMISSION_TIMEOUT_MS);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const toolCall = { toolCallId: event.id, title: event.command, status: "pending", content: content(event.reason) };
      await update(session, { sessionUpdate: "tool_call", ...toolCall });
      await send({ id, method: "session/request_permission", params: { sessionId: session.id, toolCall, options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "always", name: "Always allow this program", kind: "allow_always" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ] } });
      if (signal.aborted) cancel();
      const answer = await result;
      if (signal.aborted) return;
      const outcome = object(answer) && object(answer.outcome) ? answer.outcome : undefined;
      const selected = outcome?.outcome === "selected" ? outcome.optionId : undefined;
      const decision = selected === "once" || selected === "always" ? selected : "deny";
      await client.chatAnswer(session.id, event.id, decision);
      await update(session, { sessionUpdate: "tool_call_update", toolCallId: event.id, status: decision === "deny" ? "failed" : "completed" });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      pending.delete(id);
    }
  };
  const prompt = async (session: Session, value: unknown): Promise<ObjectValue> => {
    const request = promptText(value);
    if (session.turn) throw new ProtocolError(-32600, "A prompt is already running for this session");
    const turn: Turn = { stream: new AbortController(), cancel: new AbortController(), sent: client.chatSend(session.id, request), stopFailed: false };
    session.turn = turn;
    const cancelled = () => turn.cancel.signal.aborted && !turn.stopFailed;
    const echoed = request.trim();
    let started = false;
    let streamed = false;
    let toolId: string | undefined;
    try {
      await turn.sent;
      for await (const { seq, event } of client.chatEvents(session.id, session.seen, turn.stream.signal)) {
        if (seq <= session.seen) continue;
        session.seen = seq;
        const e = event as CoreEvent;
        if (!started) { started = e.type === "user" && e.text === echoed; continue; }
        if (cancelled() && (e.type === "done" || e.type === "error")) return { stopReason: "cancelled" };
        if (turn.cancel.signal.aborted) continue;
        if (e.type === "text") { streamed = true; await text(session, e.delta); }
        else if (e.type === "step_start") {
          toolId = `tool-${++nextId}`;
          await update(session, { sessionUpdate: "tool_call", toolCallId: toolId, title: e.call, status: "in_progress" });
        } else if (e.type === "step") {
          if (!toolId) {
            toolId = `tool-${++nextId}`;
            await update(session, { sessionUpdate: "tool_call", toolCallId: toolId, title: e.call, status: "in_progress" });
          }
          await update(session, { sessionUpdate: "tool_call_update", toolCallId: toolId, status: e.ok ? "completed" : "failed", content: content(e.output) });
          toolId = undefined;
        } else if (e.type === "approval") await permission(session, e, AbortSignal.any([turn.cancel.signal, turn.stream.signal]));
        else if (e.type === "changes" && e.files.length) {
          const diff = await client.chatAction<{ patch: string }>(session.id, "diff", undefined, "GET");
          await update(session, { sessionUpdate: "tool_call", toolCallId: `diff-${++nextId}`, title: "Repository changes", kind: "edit", status: "completed", content: content(`\`\`\`diff\n${diff.patch}\n\`\`\``) });
        } else if (e.type === "error") throw new ProtocolError(-32603, "The core reported a turn failure");
        else if (e.type === "done") {
          if (e.stopReason === "out_of_time") throw new ProtocolError(-32603, "The core turn reached its time limit");
          if (!streamed && e.summary) await text(session, e.summary);
          return { stopReason: e.stopReason === "stopped" ? "cancelled" : e.stopReason === "max_turns" ? "max_turn_requests" : "end_turn" };
        }
      }
      if (cancelled()) return { stopReason: "cancelled" };
      throw new ProtocolError(-32603, "The core stream closed before the turn completed");
    } catch (failure) {
      if (cancelled()) return { stopReason: "cancelled" };
      await stop(session).catch(() => options.err?.("ACP: could not stop the core turn after a stream failure"));
      throw failure;
    } finally {
      clearTimeout(turn.settle);
      turn.stream.abort();
      session.turn = undefined;
    }
  };
  const request = async (method: string, params: ObjectValue): Promise<ObjectValue> => {
    if (method === "initialize") {
      if (!Number.isInteger(params.protocolVersion) || Number(params.protocolVersion) < 0) invalid("protocolVersion must be a nonnegative integer");
      initialized = true;
      return { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, mcpCapabilities: { http: false, sse: false } }, authMethods: [] };
    }
    if (!initialized) throw new ProtocolError(-32600, "Initialize the connection first");
    if (method === "session/new") {
      if (typeof params.cwd !== "string" || !(isAbsolute(params.cwd) || win32.isAbsolute(params.cwd))) invalid("cwd must be an absolute path");
      if (!Array.isArray(params.mcpServers) || params.mcpServers.length) invalid("mcpServers must be empty; client MCP servers are unsupported");
      if (params.additionalDirectories !== undefined && (!Array.isArray(params.additionalDirectories) || params.additionalDirectories.length)) invalid("Additional directories are unsupported");
      if (params.systemPrompt != null) invalid("Custom system prompts are unsupported");
      if (sessions.size + creatingSessions >= MAX_SESSIONS) throw new ProtocolError(-32600, "Session limit reached; reconnect to create more");
      creatingSessions++;
      try {
        const repos = await client.repos();
        const repo = options.repo ? repos.find(r => r.name === options.repo) : repos.find(r => r.path === params.cwd);
        if (!repo) invalid("Choose a repository listed by annex repos; use --repo for a remote server");
        const chat = await client.createChat({ repo: repo.name, mode: "build" });
        sessions.set(chat.id, { id: chat.id, seen: 0 });
        return { sessionId: chat.id };
      } finally { creatingSessions--; }
    }
    if (method === "session/prompt") return prompt(getSession(params), params.prompt);
    throw new ProtocolError(-32601, "Method not found");
  };
  const dispatch = async (value: unknown) => {
    if (!object(value) || value.jsonrpc !== "2.0") return error(null, -32600, "Invalid JSON-RPC request");
    const id = value.id;
    const validId = typeof id === "string" || (typeof id === "number" && Number.isSafeInteger(id));
    if (value.method === undefined && validId) {
      if (("result" in value) === ("error" in value)) {
        if (typeof id === "string") pending.get(id)?.(undefined);
        return error(id as RpcId, -32600, "Invalid JSON-RPC response");
      }
      if (typeof id === "string") pending.get(id)?.(value.error === undefined ? value.result : undefined);
      return;
    }
    if (typeof value.method !== "string" || (id !== undefined && !validId)) return error(null, -32600, "Invalid JSON-RPC request");
    if (id === undefined) {
      if (value.method === "session/cancel" && object(value.params)) await stop(getSession(value.params));
      return;
    }
    if ("result" in value || "error" in value) return error(id as RpcId, -32600, "Invalid JSON-RPC request");
    if (activeIds.has(id as RpcId)) return error(id as RpcId, -32600, "Request id is already in use");
    activeIds.add(id as RpcId);
    try {
      if (!object(value.params)) invalid("params must be an object");
      const result = await request(value.method, value.params);
      await send({ id, result });
    } catch (failure) {
      await error(id as RpcId, failure instanceof ProtocolError ? failure.code : -32603, failure instanceof ProtocolError ? failure.message : "Core request failed; check server availability and credentials");
    } finally { activeIds.delete(id as RpcId); }
  };
  const track = (operation: Promise<void>) => {
    const observed = operation.catch(() => { options.err?.("ACP: notification or transport failed"); }).finally(() => operations.delete(observed));
    operations.add(observed);
  };
  const shutdown = () => {
    for (const session of sessions.values()) track(halt(session));
    input.destroy();
  };
  options.signal?.addEventListener("abort", shutdown, { once: true });
  let buffer = "";
  input.setEncoding("utf8");
  try {
    if (options.signal?.aborted) return;
    for await (const chunk of input) {
      buffer += String(chunk);
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) throw new ProtocolError(-32600, "ACP message exceeds 1 MiB");
        if (!line.trim()) continue;
        let value: unknown;
        try { value = JSON.parse(line); }
        catch { await error(null, -32700, "Parse error"); continue; }
        if (operations.size >= MAX_IN_FLIGHT && !(object(value) && (value.method === undefined || value.method === "session/cancel"))) {
          await error(object(value) && (typeof value.id === "string" || typeof value.id === "number") ? value.id : null, -32600, "Too many requests in flight");
          continue;
        }
        track(dispatch(value));
      }
      if (Buffer.byteLength(buffer) > MAX_MESSAGE_BYTES) throw new ProtocolError(-32600, "ACP message exceeds 1 MiB");
    }
    if (buffer.trim()) await error(null, -32700, "Unterminated JSON-RPC message");
  } catch (failure) {
    if (!options.signal?.aborted) {
      await error(null, failure instanceof ProtocolError ? failure.code : -32603, failure instanceof ProtocolError ? failure.message : "ACP input failed");
    }
  } finally {
    options.signal?.removeEventListener("abort", shutdown);
    for (const session of sessions.values()) track(halt(session));
    await Promise.all(operations);
    await writes;
    closed = true;
  }
}

export async function runAcp(argv: string[], env: NodeJS.ProcessEnv, input: Readable, output: Writable, signal?: AbortSignal): Promise<number> {
  try {
    const invocation = parseInvocation(argv, env);
    if (invocation.command.name !== "acp") throw new Error("Expected acp command");
    const token = resolveToken({ flag: invocation.token, env, server: invocation.server, cwd: process.cwd(), readTextFile: readTextFileIfPresent });
    await serveAcp(new Client(invocation.server, fetch, token), input, output, { repo: invocation.command.repo, signal, err: text => process.stderr.write(`${text}\n`) });
    return 0;
  } catch (failure) {
    process.stderr.write("ACP could not start; check command options and token configuration\n");
    return failure instanceof UsageError ? 2 : 1;
  }
}
