import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "../src/client.js";
import { serveAcp } from "../src/acp.js";
import { parseInvocation } from "../src/args.js";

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
  let mode: "normal" | "permission" | "wait" | "close" | "stop-fails" | "slow-stop" | "silent-stop";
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
      else if (path === "/api/chats") res.end(JSON.stringify({ id: "chat-1", repo: "/srv/project" }));
      else if (path.endsWith("/messages")) {
        if (coreBusy) { res.statusCode = 409; res.end(JSON.stringify({ error: "The agent is still working on the last message." })); return; }
        coreBusy = true;
        emit({ type: "user", text: body.text.trim(), attached: [] });
        if (mode === "permission") emit({ type: "approval", id: "approval-1", command: "build", reason: "Run build?" });
        if (mode === "normal") {
          emit({ type: "text", delta: "hello" });
          emit({ type: "step_start", call: "read_file" });
          emit({ type: "step", call: "read_file", ok: true, output: "contents" });
          emit({ type: "changes", files: ["a.txt"] });
          emit({ type: "done", summary: "hello", stopReason: "end_turn" });
        }
        res.end("{}");
      } else if (path.endsWith("/approvals/approval-1")) {
        emit({ type: "done", summary: "answered", stopReason: "end_turn" });
        res.end("{}");
      } else if (path.endsWith("/stop")) {
        if (mode === "stop-fails") { res.statusCode = 403; res.end("{}"); return; }
        if (mode === "slow-stop") setTimeout(() => emit({ type: "error", message: "Stopped." }), 50);
        else if (mode !== "silent-stop") emit({ type: "error", message: "Stopped." });
        res.end("{}");
      } else if (path.endsWith("/diff")) res.end(JSON.stringify({ files: ["a.txt"], patch: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new" }));
      else { res.statusCode = 404; res.end("{}"); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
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
    running = serveAcp(new Client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, fetch, "fake-test-token"), input, output, { cancelSettleMs: 200 });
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
    expect(requests.find(r => r.path === "/api/chats")!.body).toEqual({ repo: "project", mode: "build" });
    expect(requests.every(r => r.auth === "Bearer fake-test-token")).toBe(true);
  });

  it("streams text, tool results and patch text and continues without replay", async () => {
    const id = send("session/prompt", { sessionId, prompt: [{ type: "text", text: "first" }] });
    expect((await wait(m => m.id === id)).result).toEqual({ stopReason: "end_turn" });
    const updates = messages.filter(m => m.method === "session/update").map(m => m.params.update);
    expect(updates).toContainEqual({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } });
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
});
