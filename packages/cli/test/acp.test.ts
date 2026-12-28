import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../src/client.js";
import { runAcp, serveAcp } from "../src/acp.js";
import { parseInvocation } from "../src/args.js";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const CHILD_TEST_TIMEOUT_MS = 30_000;
const OUTSIDE_APPROVAL = { type: "approval", id: "approval-1", command: "uname -s", reason: "Outside the allowlist.", tier: "outside", everyTime: false };
const PUBLISH_APPROVAL = { type: "approval", id: "approval-1", command: "git fetch", reason: "Can reach the network.", tier: "publish", everyTime: true };

interface Message {
  id?: number | string | null;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
}

describe("ACP bridge", () => {
  let input: PassThrough;
  let output: PassThrough;
  let running: Promise<void>;
  let messages: Message[];
  let requests: { path: string; body: any; auth?: string }[];
  let emit: (event: unknown) => void;
  let sequence: number;
  let mode: "normal" | "permission" | "wait" | "close" | "stop-fails" | "slow-stop" | "silent-stop" | "finished";
  let approval: Record<string, unknown>;
  let answerStatus: number;
  let answered: Set<string>;
  let busy: () => boolean;
  let occupyCore: () => void;
  let restartCore: () => void;
  let appAnswers: (id: string, decision: string, delayMs?: number) => void;
  let appStops: () => void;
  let url: string;
  let stderr: string[];
  let nextId: number;
  let closeServer: () => Promise<void>;
  let send: (method: string, params: unknown) => number;
  let wait: (predicate: (m: Message) => boolean) => Promise<Message>;
  let sessionId: string;

  beforeEach(async () => {
    messages = [];
    requests = [];
    sequence = 0;
    nextId = 0;
    mode = "normal";
    approval = { type: "approval", id: "approval-1", command: "build", reason: "Run build?" };
    answerStatus = 200;
    answered = new Set();
    stderr = [];
    const backlog: { seq: number; event: unknown }[] = [];
    let stream: ServerResponse | undefined;
    let coreBusy = false;
    emit = event => {
      const entry = { seq: ++sequence, event };
      backlog.push(entry);
      stream?.write(`id: ${entry.seq}\nevent: chat\ndata: ${JSON.stringify(event)}\n\n`);
      const type = (event as { type: string }).type;
      if (type === "done" || type === "error") coreBusy = false;
    };
    busy = () => coreBusy;
    occupyCore = () => { coreBusy = true; };
    restartCore = () => { sequence = 0; backlog.length = 0; coreBusy = false; };
    const finishAnswer = (id: string, decision: string) => {
      emit({ type: "approval_answer", id, decision });
      emit({ type: "text", delta: "Done outside." });
      emit({ type: "done", summary: "Done outside.", stopReason: "end_turn" });
    };
    appAnswers = (id, decision, delayMs) => {
      answered.add(id);
      if (delayMs === undefined) finishAnswer(id, decision);
      else setTimeout(() => finishAnswer(id, decision), delayMs);
    };
    appStops = () => {
      emit({ type: "approval_answer", id: "approval-1", decision: "deny" });
      emit({ type: "error", message: "Stopped." });
    };
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : undefined;
      const path = req.url!;
      requests.push({ path, body, auth: req.headers.authorization });
      if (path.endsWith("/events")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        stream = res;
        for (const e of backlog.filter(e => e.seq > Number(req.headers["last-event-id"] ?? 0))) {
          res.write(`id: ${e.seq}\nevent: chat\ndata: ${JSON.stringify(e.event)}\n\n`);
        }
        res.write(": ready\n\n");
        if (mode === "close") res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      if (path === "/api/repos") res.end(JSON.stringify({ repos: [{ name: "project", path: "/srv/project" }] }));
      else if (req.method === "GET" && path === "/api/chats/chat-1") res.end(JSON.stringify({ chat: { id: "chat-1" }, messages: [], since: sequence }));
      else if (path === "/api/chats") res.end(JSON.stringify({ id: "chat-1", repo: "/srv/project" }));
      else if (path.endsWith("/messages")) {
        if (coreBusy) { res.statusCode = 409; res.end(JSON.stringify({ error: "The agent is still working on the last message." })); return; }
        coreBusy = true;
        emit({ type: "user", text: body.text.trim(), attached: [] });
        if (mode === "permission") emit(approval);
        if (mode === "normal") {
          emit({ type: "thinking", delta: "hm" });
          emit({ type: "text", delta: "hello" });
          emit({ type: "step_start", call: "read_file" });
          emit({ type: "step", call: "read_file", ok: true, output: "contents" });
          emit({ type: "changes", files: ["a.txt"] });
          emit({ type: "done", summary: "hello", stopReason: "end_turn" });
        }
        res.end("{}");
      } else if (path.endsWith("/approvals/approval-1")) {
        if (answerStatus !== 200) { res.statusCode = answerStatus; res.end(JSON.stringify({ error: "core detail text" })); return; }
        if (answered.has("approval-1")) { res.statusCode = 404; res.end(JSON.stringify({ error: "That question was already answered." })); return; }
        answered.add("approval-1");
        emit({ type: "approval_answer", id: "approval-1", decision: body.decision });
        emit({ type: "done", summary: "answered", stopReason: "end_turn" });
        res.end("{}");
      } else if (path.endsWith("/stop")) {
        if (mode === "stop-fails") { res.statusCode = 403; res.end("{}"); return; }
        if (mode === "finished") { res.statusCode = 409; res.end(JSON.stringify({ error: "Nothing is running." })); return; }
        if (mode === "slow-stop") setTimeout(() => emit({ type: "error", message: "Stopped." }), 50);
        else if (mode !== "silent-stop") emit({ type: "error", message: "Stopped." });
        res.end("{}");
      } else if (path.endsWith("/diff")) res.end(JSON.stringify({ files: ["a.txt"], patch: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new" }));
      else { res.statusCode = 404; res.end("{}"); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    closeServer = () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    input = new PassThrough();
    output = new PassThrough();
    let buffer = "";
    output.on("data", chunk => {
      buffer += chunk.toString();
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        messages.push(JSON.parse(buffer.slice(0, newline)));
        buffer = buffer.slice(newline + 1);
      }
    });
    running = serveAcp(new Client(url, fetch, "fake-test-token"), input, output, { cancelSettleMs: 200, err: text => stderr.push(text) });
    send = (method, params) => { const id = ++nextId; input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); return id; };
    wait = async predicate => {
      for (let i = 0; i < 400; i++) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`Missing message: ${JSON.stringify(messages)}`);
    };
    const id = send("initialize", { protocolVersion: 1 });
    await wait(m => m.id === id);
    const created = send("session/new", { cwd: "/srv/project", mcpServers: [] });
    sessionId = (await wait(m => m.id === created)).result.sessionId;
  });

  afterEach(async () => {
    input.end();
    await running;
    await closeServer();
  });

  it("parses the acp command and repository option", () => {
    expect(parseInvocation(["acp", "--repo", "project"], {}).command).toEqual({ name: "acp", repo: "project" });
  });

  it("advertises only implemented capabilities", () => {
    expect(messages[0]!.result).toMatchObject({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } } });
    expect(requests.find(r => r.path === "/api/chats")!.body).toEqual({ repo: "/srv/project", mode: "build" });
    expect(requests.every(r => r.auth === "Bearer fake-test-token")).toBe(true);
  });

  it("streams text, tool results and patch text and continues without replay", async () => {
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "first" }] });
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    const updates = messages.filter(m => m.method === "session/update").map(m => m.params.update);
    expect(updates).toContainEqual({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } });
    expect(updates).toContainEqual({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
    expect(updates).toContainEqual(expect.objectContaining({ sessionUpdate: "tool_call_update", status: "completed", content: [{ type: "content", content: { type: "text", text: "contents" } }] }));
    expect(JSON.stringify(updates)).toContain("+++ b/a.txt");
    const second = send("session/prompt", { sessionId, prompt: [{ type: "resource_link", uri: "file:///srv/project/a.txt", name: "a.txt" }, { type: "text", text: "again" }] });
    await wait(m => m.id === second);
    expect(messages.filter(m => m.params?.update?.content?.text === "hello")).toHaveLength(2);
    expect(requests.filter(r => r.path.endsWith("/messages"))[1]!.body.text).toContain("file:///srv/project/a.txt");
  });

  it.each(["once", "always", "deny", "unknown", "cancelled"])("maps permission outcome %s safely", async answer => {
    mode = "permission";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "build" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    expect(permission.params.options.map((o: any) => o.kind)).toEqual(["allow_once", "allow_always", "reject_once"]);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, result: { outcome: answer === "cancelled" ? { outcome: "cancelled" } : { outcome: "selected", optionId: answer } } })}\n`);
    await wait(m => m.id === id);
    expect(requests.find(r => r.path.endsWith("/approvals/approval-1"))!.body).toEqual({ decision: ["once", "always"].includes(answer) ? answer : "deny" });
  });

  it.each(["wait", "permission"] as const)("cancels a %s turn without waiting for permission", async state => {
    mode = state;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    if (state === "permission") await wait(m => m.method === "session/request_permission");
    else await new Promise(resolve => setTimeout(resolve, 30));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "cancelled" });
    expect(requests.some(r => r.path.endsWith("/stop"))).toBe(true);
  });

  it("rejects malformed JSON-RPC and recovers", async () => {
    input.write("{bad\n[]\nnull\n");
    await wait(m => m.error?.code === -32700);
    await wait(m => m.error?.code === -32600);
    const id = send("unknown", {});
    expect((await wait(m => m.id === id)).error?.code).toBe(-32601);
    const bad = send("session/prompt", { sessionId, prompt: [{ type: "image", data: "x" }] });
    expect((await wait(m => m.id === bad)).error?.code).toBe(-32602);
  });

  it("rejects incomplete and mixed JSON-RPC envelopes", async () => {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 999 })}\n`);
    expect((await wait(m => m.id === 999)).error?.code).toBe(-32600);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1000, method: "initialize", params: { protocolVersion: 1 }, result: {} })}\n`);
    expect((await wait(m => m.id === 1000)).error?.code).toBe(-32600);
  });

  it("refuses folders outside the server allowlist and unsupported MCP", async () => {
    for (const params of [{ cwd: "/private", mcpServers: [] }, { cwd: "/srv/project", mcpServers: [{ name: "untrusted" }] }]) {
      const id = send("session/new", params);
      expect((await wait(m => m.id === id)).error?.code).toBe(-32602);
    }
    expect(requests.filter(r => r.path === "/api/chats")).toHaveLength(1);
  });

  it("reports a truncated core stream instead of success", async () => {
    mode = "close";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    expect((await wait(m => m.id === id)).error?.code).toBe(-32603);
  });

  it("rejects overlapping prompts", async () => {
    mode = "wait";
    send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "overlap" }] });
    expect((await wait(m => m.id === id)).error?.code).toBe(-32600);
  });

  it("negotiates v1 for newer clients and rejects invalid session and content parameters", async () => {
    const initialized = send("initialize", { protocolVersion: 2 });
    expect((await wait(m => m.id === initialized)).result.protocolVersion).toBe(1);
    for (const [method, params] of [
      ["session/new", { cwd: "relative", mcpServers: [] }],
      ["session/prompt", { sessionId: "unknown", prompt: [{ type: "text", text: "hello" }] }],
      ["session/prompt", { sessionId, prompt: [] }],
      ["session/prompt", { sessionId, prompt: [{ type: "text", text: "   " }] }],
    ] as const) {
      const id = send(method, params);
      expect((await wait(m => m.id === id)).error?.code).toBe(-32602);
    }
  });

  it("denies a failed permission response", async () => {
    mode = "permission";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "build" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, error: { code: -32603, message: "Client error" } })}\n`);
    await wait(m => m.id === id);
    expect(requests.find(r => r.path.endsWith("/approvals/approval-1"))!.body).toEqual({ decision: "deny" });
  });

  it("reports failure when the core refuses cancellation", async () => {
    mode = "stop-fails";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    expect((await wait(m => m.id === id)).error?.code).toBe(-32603);
  });

  it("stops an active core turn on EOF", async () => {
    mode = "wait";
    send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    input.end();
    await running;
    expect(requests.some(r => r.path.endsWith("/stop"))).toBe(true);
  });

  it("bounds unterminated input", async () => {
    input.write("x".repeat(1024 * 1024 + 1));
    expect((await wait(m => m.error?.code === -32600)).error?.message).toContain("1 MiB");
    await running;
  });

  it("does not report a core time limit as a successful turn", async () => {
    mode = "wait";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    emit({ type: "done", summary: "partial", stopReason: "out_of_time" });
    expect((await wait(m => m.id === id)).error?.code).toBe(-32603);
  });

  it("does not replay a late stop event into the next prompt", async () => {
    mode = "wait";
    const first = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    await wait(m => m.id === first);
    emit({ type: "error", message: "Stopped." });
    mode = "normal";
    const second = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "continue" }] });
    expect((await wait(m => m.id === second)).result).toEqual({ stopReason: "end_turn" });
  });

  it("waits for the core to settle a cancelled turn before the next prompt", async () => {
    mode = "slow-stop";
    const first = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    expect((await wait(m => m.id === first)).result).toEqual({ stopReason: "cancelled" });
    mode = "normal";
    const second = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "continue" }] });
    expect((await wait(m => m.id === second)).result).toEqual({ stopReason: "end_turn" });
  });

  it("completes a cancel when the core never reports the stopped turn", async () => {
    mode = "silent-stop";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "cancelled" });
  });

  const updatesFor = (toolCallId: string) => messages.filter(m => m.method === "session/update" && m.params.update.toolCallId === toolCallId).map(m => m.params.update);

  it("leaves a publish-tier approval to the owner in the Annex app instead of asking the client", async () => {
    mode = "permission";
    approval = PUBLISH_APPROVAL;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "publish" }] });
    const waiting = await wait(m => m.params?.update?.toolCallId === "approval-1");
    expect(waiting.params.update).toMatchObject({ sessionUpdate: "tool_call", status: "pending", title: "git fetch" });
    expect(JSON.stringify(waiting.params.update.content)).toContain("Annex app");
    appAnswers("approval-1", "once");
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    expect(messages.some(m => m.method === "session/request_permission")).toBe(false);
    expect(requests.some(r => r.path.includes("/approvals/"))).toBe(false);
    expect(updatesFor("approval-1")).toContainEqual(expect.objectContaining({ sessionUpdate: "tool_call_update", status: "completed" }));
    expect(messages.some(m => m.params?.update?.content?.text === "Done outside.")).toBe(true);
  });

  it("never offers allow always where the core asks every time", async () => {
    mode = "permission";
    approval = { type: "approval", id: "approval-1", command: "schedule nightly", reason: "A job that runs by itself.", everyTime: true };
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "schedule" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    expect(permission.params.options.map((o: any) => o.kind)).toEqual(["allow_once", "reject_once"]);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, result: { outcome: { outcome: "selected", optionId: "once" } } })}\n`);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
  });

  it("keeps the turn going when a named token may not answer and the owner answers in the app", async () => {
    mode = "permission";
    approval = { type: "approval", id: "approval-1", command: "git push", reason: "Publishes." };
    answerStatus = 403;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "push" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, result: { outcome: { outcome: "selected", optionId: "once" } } })}\n`);
    await wait(m => m.params?.update?.sessionUpdate === "tool_call_update" && m.params.update.toolCallId === "approval-1" && JSON.stringify(m.params.update.content ?? "").includes("Annex app"));
    appAnswers("approval-1", "once");
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    expect(requests.some(r => r.path.endsWith("/stop"))).toBe(false);
  });

  it("keeps reading core events while a permission request is open and closes it when the app answers", async () => {
    mode = "permission";
    approval = OUTSIDE_APPROVAL;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "outside" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    expect(permission.params.options.map((o: any) => o.kind)).toEqual(["allow_once", "allow_always", "reject_once"]);
    appAnswers("approval-1", "once");
    await wait(m => m.method === "$/cancel_request" && m.params.requestId === permission.id);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    expect(messages.some(m => m.params?.update?.content?.text === "Done outside.")).toBe(true);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, result: { outcome: { outcome: "selected", optionId: "once" } } })}\n`);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests.some(r => r.path.includes("/approvals/"))).toBe(false);
    expect(stderr).toEqual([]);
  });

  it("treats an answer the core already has as answered, not as a turn failure", async () => {
    mode = "permission";
    approval = OUTSIDE_APPROVAL;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "outside" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    appAnswers("approval-1", "deny", 100);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: permission.id, result: { outcome: { outcome: "selected", optionId: "once" } } })}\n`);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    expect(requests.some(r => r.path.endsWith("/approvals/approval-1"))).toBe(true);
    expect(requests.some(r => r.path.endsWith("/stop"))).toBe(false);
    expect(stderr).toEqual([]);
  });

  it("ends the turn as cancelled when the owner presses Stop in the app during a permission request", async () => {
    mode = "permission";
    approval = OUTSIDE_APPROVAL;
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "outside" }] });
    const permission = await wait(m => m.method === "session/request_permission");
    appStops();
    await wait(m => m.method === "$/cancel_request" && m.params.requestId === permission.id);
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "cancelled" });
    expect(stderr).toEqual([]);
  });

  it("follows a chat whose event numbers restart after a core restart", async () => {
    const first = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "first" }] });
    expect((await wait(m => m.id === first)).result).toEqual({ stopReason: "end_turn" });
    restartCore();
    const second = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "after restart" }] });
    expect((await wait(m => m.id === second)).result).toEqual({ stopReason: "end_turn" });
  });

  it("returns cancelled for a cancel that lands after the core finished but before done arrives", async () => {
    mode = "wait";
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait" }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    mode = "finished";
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })}\n`);
    await new Promise(resolve => setTimeout(resolve, 30));
    emit({ type: "done", summary: "finished", stopReason: "end_turn" });
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "cancelled" });
  });

  it("reports a too long prompt with a fixed message and does not send it", async () => {
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "x".repeat(30_000) }] });
    expect((await wait(m => m.id === id)).error).toEqual({ code: -32602, message: "prompt too long (limit 20,000 characters)" });
    expect(requests.some(r => r.path.endsWith("/messages"))).toBe(false);
    expect(stderr).toEqual([]);
  });

  it("names the core refusal without echoing the server text", async () => {
    occupyCore();
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "busy" }] });
    const failure = (await wait(m => m.id === id)).error!;
    expect(failure.message).toContain("409");
    expect(failure.message).not.toContain("still working");
    expect(stderr).toEqual([]);
  });

  it("warns before sending a token over plain http to another machine", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(chunk => (written.push(String(chunk)), true));
    const empty = new PassThrough();
    empty.end();
    try {
      expect(await runAcp(["acp"], { ANNEX_SERVER: "http://192.0.2.1:4400", ANNEX_TOKEN: "abc" }, empty, new PassThrough())).toBe(0);
    } finally { spy.mockRestore(); }
    expect(written.join("")).toContain("over plain http");
    expect(written.join("")).not.toContain("abc");
  });

  describe("as a child process", () => {
    let child: ChildProcessWithoutNullStreams | undefined;
    afterEach(() => { child?.kill("SIGKILL"); child = undefined; });

    const startTurn = async () => {
      mode = "wait";
      child = spawn(process.execPath, ["--import", "tsx", MAIN, "acp"], { cwd: PACKAGE_DIR, env: { ...process.env, ANNEX_SERVER: url, ANNEX_TOKEN: "fake-test-token" }, stdio: ["pipe", "pipe", "pipe"] });
      const lines: Message[] = [];
      let pending = "";
      child.stdout.on("data", chunk => {
        pending += chunk;
        let newline: number;
        while ((newline = pending.indexOf("\n")) !== -1) { lines.push(JSON.parse(pending.slice(0, newline))); pending = pending.slice(newline + 1); }
      });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child!.on("exit", (code, signal) => resolve({ code, signal })));
      const write = (message: object) => child!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      const reply = async (id: number) => {
        for (let i = 0; i < 2000 && !lines.some(m => m.id === id); i++) await new Promise(resolve => setTimeout(resolve, 5));
        return lines.find(m => m.id === id)!;
      };
      write({ id: 1, method: "initialize", params: { protocolVersion: 1 } });
      await reply(1);
      write({ id: 2, method: "session/new", params: { cwd: "/srv/project", mcpServers: [] } });
      const created = (await reply(2)).result.sessionId;
      write({ id: 3, method: "session/prompt", params: { sessionId: created, prompt: [{ type: "text", text: "wait" }] } });
      await wait(() => busy());
      return { exited, write };
    };

    it.skipIf(process.platform === "win32").each(["SIGTERM", "SIGHUP"] as const)("stops the core turn on %s", async signal => {
      const { exited } = await startTurn();
      child!.kill(signal);
      expect((await exited).signal).toBeNull();
      expect(requests.some(r => r.path.endsWith("/stop"))).toBe(true);
      expect(busy()).toBe(false);
    }, CHILD_TEST_TIMEOUT_MS);

    it("stops the core turn when its stdout closes", async () => {
      const { exited, write } = await startTurn();
      child!.stdout.destroy();
      write({ id: 4, method: "unknown", params: {} });
      expect((await exited).signal).toBeNull();
      expect(requests.some(r => r.path.endsWith("/stop"))).toBe(true);
      expect(busy()).toBe(false);
    }, CHILD_TEST_TIMEOUT_MS);
  });
});
