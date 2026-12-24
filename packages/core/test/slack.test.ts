import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SlackConnector } from "../src/slack.js";

class FakeSlack {
  server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    const method = req.url!.slice(1);
    this.calls.push({ method, body, authorization: req.headers.authorization, at: Date.now() });
    if (this.rateLimit === method) {
      this.rateLimit = "";
      res.writeHead(429, { "Retry-After": "1" }).end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(this.failure ? { ok: false, error: this.failure } : method === "apps.connections.open" ? { ok: true, url: this.url.replace("http:", "ws:") } : method === "conversations.open" ? { ok: true, channel: { id: "DOWNER" } } : { ok: true, ts: "1.0" }));
  });
  sockets: Duplex[] = [];
  calls: { method: string; body: any; authorization?: string; at: number }[] = [];
  acks: string[] = [];
  url = "";
  rateLimit = "";
  failure = "";
  rejectUpgrade = false;

  async start() {
    this.server.on("upgrade", (req, socket) => {
      if (this.rejectUpgrade) { socket.destroy(); return; }
      const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      this.sockets.push(socket);
      let buffered = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        while (buffered.length >= 6) {
          const short = buffered[1]! & 127;
          const offset = short === 126 ? 4 : 2;
          const length = short === 126 ? buffered.readUInt16BE(2) : short;
          if (buffered.length < offset + 4 + length) return;
          const opcode = buffered[0]! & 15;
          const mask = buffered.subarray(offset, offset + 4);
          const data = Buffer.from(buffered.subarray(offset + 4, offset + 4 + length));
          for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i % 4]!;
          buffered = buffered.subarray(offset + 4 + length);
          if (opcode === 8) { socket.end(Buffer.from([0x88, 0])); continue; }
          if (opcode === 1) this.acks.push(JSON.parse(data.toString()).envelope_id);
        }
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
  }

  emit(payload: unknown, type = "events_api") {
    const id = randomUUID();
    this.raw({ envelope_id: id, type, payload });
    return id;
  }

  raw(value: unknown) {
    const data = Buffer.from(JSON.stringify(value));
    const header = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
    const socket = this.sockets.at(-1)!;
    if (socket.destroyed || socket.writableEnded) return;
    socket.write(Buffer.concat([header, data]));
  }

  message(overrides: Record<string, unknown> = {}, team = "TOWNER", eventId: string = randomUUID()) {
    return this.emit({ team_id: team, event_id: eventId, event: { type: "message", user: "UOWNER", channel: "DOWNER", channel_type: "im", text: "hello", ...overrides } });
  }

  action(value: string, user = "UOWNER", channel = "DOWNER", team = "TOWNER", actionId = "connector_allow") {
    return this.emit({ type: "block_actions", team: { id: team }, user: { id: user }, channel: { id: channel }, actions: [{ type: "button", action_id: actionId, value }] }, "interactive");
  }

  async close() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

let fake: FakeSlack;
let slack: SlackConnector;
let controller: AbortController;
const receive = vi.fn(async () => "answer");
const settings = { enabled: true, teamId: "TOWNER", ownerIds: ["UOWNER"], channelId: null, appTokenEnv: "TEST_SLACK_APP", botTokenEnv: "TEST_SLACK_BOT" };
const options = () => ({ apiUrl: fake.url, reconnectMs: 20, env: { TEST_SLACK_APP: "xapp-fake-app-secret", TEST_SLACK_BOT: "xoxb-fake-bot-secret" } });

beforeEach(async () => {
  receive.mockClear();
  fake = new FakeSlack();
  await fake.start();
  controller = new AbortController();
  const { SlackConnector } = await import("../src/slack.js");
  slack = new SlackConnector(settings, receive, options());
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
});

afterEach(async () => {
  controller?.abort();
  slack?.stop();
  await fake?.close();
});

it("skips a socket that already ended when the fake sends", async () => {
  const socket = fake.sockets.at(-1)!;
  const errors: Error[] = [];
  socket.on("error", (e) => errors.push(e));
  socket.end();
  fake.raw({ type: "hello" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(errors).toEqual([]);
});

it("acks every envelope and filters nonowners, bots, workspaces and channels", async () => {
  const ids = [fake.message({ user: "UOTHER" }), fake.message({ bot_id: "BOTHER" }), fake.message({}, "TOTHER"), fake.message({ channel: "COTHER", channel_type: "channel" }), fake.message({ subtype: "message_changed" }), fake.emit({}, "unknown")];
  await vi.waitFor(() => expect(fake.acks).toEqual(expect.arrayContaining(ids)));
  expect(receive).not.toHaveBeenCalled();
  fake.message();
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith({ connector: "slack", user: "UOWNER", channel: "DOWNER", text: "hello" }));
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.text === "answer")).toBe(true));
});

it("accepts a configured channel and deduplicates event retries", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  slack = new SlackConnector({ ...settings, channelId: "CALLOWED" }, receive, options());
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
  fake.message({ channel: "CALLOWED", channel_type: "channel" }, "TOWNER", "same-event");
  const retry = fake.message({ channel: "CALLOWED", channel_type: "channel" }, "TOWNER", "same-event");
  await vi.waitFor(() => expect(fake.acks).toContain(retry));
  expect(receive).toHaveBeenCalledTimes(1);
});

it("uses separate app and bot tokens", async () => {
  fake.message();
  await vi.waitFor(() => expect(fake.calls.some((c) => c.method === "chat.postMessage")).toBe(true));
  expect(fake.calls.find((c) => c.method === "apps.connections.open")!.authorization).toBe("Bearer xapp-fake-app-secret");
  expect(fake.calls.find((c) => c.method === "chat.postMessage")!.authorization).toBe("Bearer xoxb-fake-bot-secret");
});

it("accepts an approval only once from an owner in its channel and workspace", async () => {
  const answer = slack.confirm("Run a command?", controller.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  const value = fake.calls.find((c) => c.body.blocks)!.body.blocks[1].elements[0].value;
  fake.action(value, "UOTHER");
  fake.action(value, "UOWNER", "DOTHER");
  fake.action(value, "UOWNER", "DOWNER", "TOTHER");
  const ack = fake.action(value, "UOWNER", "DOWNER", "TOWNER", "unknown");
  let settled = false;
  void answer.then(() => { settled = true; });
  await vi.waitFor(() => expect(fake.acks).toContain(ack));
  expect(settled).toBe(false);
  fake.action(value);
  fake.action(value, "UOWNER", "DOWNER", "TOWNER", "connector_deny");
  expect(await answer).toEqual({ yes: true, who: "UOWNER" });
  expect(slack.status().pendingApprovals).toBe(0);
});

it("denies approvals on abort and timeout", async () => {
  const abort = new AbortController();
  const answer = slack.confirm("Cancel?", abort.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  abort.abort();
  expect(await answer).toEqual({ yes: false, who: "" });
  expect(await slack.confirm("Timeout?", controller.signal, 20)).toEqual({ yes: false, who: "" });
});

it("reconnects after disconnect envelopes and socket closure", async () => {
  fake.raw({ type: "disconnect", reason: "refresh_requested" });
  await vi.waitFor(() => expect(fake.sockets.length).toBe(2));
  fake.sockets.at(-1)!.destroy();
  await vi.waitFor(() => expect(fake.sockets.length).toBe(3));
});

it("honors Retry-After on rate limits", async () => {
  fake.rateLimit = "chat.postMessage";
  await slack.send("DOWNER", "rate limited");
  const posts = fake.calls.filter((c) => c.method === "chat.postMessage");
  expect(posts).toHaveLength(2);
  expect(posts[1]!.at - posts[0]!.at).toBeGreaterThanOrEqual(950);
});

it("keeps API error bodies and tokens out of errors, status and logs", async () => {
  const log = vi.spyOn(console, "error");
  fake.failure = "xapp-fake-app-secret xoxb-fake-bot-secret";
  await expect(slack.send("DOWNER", "hello")).rejects.toThrow(/^Slack API request failed$/);
  const visible = JSON.stringify([slack.status(), log.mock.calls]);
  expect(visible).not.toContain("xapp-fake-app-secret");
  expect(visible).not.toContain("xoxb-fake-bot-secret");
  log.mockRestore();
});

it("stops reconnecting and denies pending approvals on stop", async () => {
  const answer = slack.confirm("Stop?", controller.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  slack.stop();
  expect(await answer).toEqual({ yes: false, who: "" });
  expect(slack.status().state).toBe("stopped");
  const count = fake.sockets.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(fake.sockets).toHaveLength(count);
});

it("sends the entire approval question in plain text blocks and refuses oversized questions", async () => {
  const question = "x".repeat(6500);
  const abort = new AbortController();
  const answer = slack.confirm(question, abort.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  const blocks = fake.calls.find((c) => c.body.blocks)!.body.blocks;
  expect(blocks.filter((b: any) => b.type === "section").map((b: any) => b.text.text).join("")).toBe(question);
  abort.abort();
  await answer;
  expect(await slack.confirm("x".repeat(16001), controller.signal)).toEqual({ yes: false, who: "" });
});


it("backs off repeated failed Socket Mode connections", async () => {
  fake.rejectUpgrade = true;
  fake.sockets[0]!.destroy();
  await vi.waitFor(() => expect(fake.calls.filter((c) => c.method === "apps.connections.open").length).toBeGreaterThanOrEqual(4));
  const attempts = fake.calls.filter((c) => c.method === "apps.connections.open");
  expect(attempts[2]!.at - attempts[1]!.at).toBeGreaterThanOrEqual(35);
  expect(attempts[3]!.at - attempts[2]!.at).toBeGreaterThanOrEqual(70);
});

it("cancels a rate-limit wait on shutdown", async () => {
  fake.rateLimit = "chat.postMessage";
  const sending = slack.send("DOWNER", "cancelled");
  const rejected = expect(sending).rejects.toThrow(/^Slack API request failed$/);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.method === "chat.postMessage")).toBe(true));
  slack.stop();
  await rejected;
  expect(fake.calls.filter((c) => c.method === "chat.postMessage")).toHaveLength(1);
});

it("reports missing token variables without making API calls", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  const previousCalls = fake.calls.length;
  slack = new SlackConnector(settings, receive, { apiUrl: fake.url, reconnectMs: 1000, env: {} });
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("error"));
  expect(fake.calls).toHaveLength(previousCalls);
  expect(slack.status().error).toBe("Slack token environment variable is missing");
});

it("escapes Slack control characters so posted text cannot mention people or channels", async () => {
  await slack.send("DOWNER", "<!channel> a & b <@UOTHER>");
  const post = fake.calls.find((c) => c.method === "chat.postMessage")!;
  expect(post.body.text).toBe("&lt;!channel&gt; a &amp; b &lt;@UOTHER&gt;");
});

it("replaces approval buttons with the outcome once the request settles", async () => {
  const answer = slack.confirm("Run it?", controller.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  fake.action(fake.calls.find((c) => c.body.blocks)!.body.blocks[1].elements[0].value);
  expect(await answer).toEqual({ yes: true, who: "UOWNER" });
  await vi.waitFor(() => expect(fake.calls.some((c) => c.method === "chat.update")).toBe(true));
  const allowed = fake.calls.find((c) => c.method === "chat.update")!;
  expect(allowed.body).toMatchObject({ channel: "DOWNER", ts: "1.0" });
  expect(allowed.authorization).toBe("Bearer xoxb-fake-bot-secret");
  expect(allowed.body.blocks.some((b: any) => b.type === "actions")).toBe(false);
  expect(JSON.stringify(allowed.body.blocks)).toContain("Run it?");
  expect(JSON.stringify(allowed.body.blocks)).toContain("Allowed once by UOWNER");
  expect(await slack.confirm("Expire?", controller.signal, 500)).toEqual({ yes: false, who: "" });
  await vi.waitFor(() => expect(fake.calls.filter((c) => c.method === "chat.update")).toHaveLength(2));
  expect(JSON.stringify(fake.calls.filter((c) => c.method === "chat.update")[1]!.body.blocks)).toContain("Closed without a Slack answer");
});

it("acks and accepts button answers while an owner chat is still running", async () => {
  let finish: (answer: string) => void = () => undefined;
  receive.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
  const message = fake.message();
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  expect(fake.acks).toContain(message);
  const answer = slack.confirm("Allow while busy?", controller.signal);
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.blocks)).toBe(true));
  const value = fake.calls.find((c) => c.body.blocks)!.body.blocks[1].elements[0].value;
  fake.action(value);
  expect(await answer).toEqual({ yes: true, who: "UOWNER" });
  finish("finished chat");
  await vi.waitFor(() => expect(fake.calls.some((c) => c.body.text === "finished chat")).toBe(true));
});

it("refuses token values without the expected prefix and never reveals them", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  const previousCalls = fake.calls.length;
  slack = new SlackConnector(settings, receive, { apiUrl: fake.url, reconnectMs: 1000, env: { TEST_SLACK_APP: "ghp_wrongkind", TEST_SLACK_BOT: "xoxb-fake-bot-secret" } });
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("error"));
  expect(fake.calls).toHaveLength(previousCalls);
  expect(slack.status().error).toBe("Environment variable TEST_SLACK_APP does not hold the expected kind of Slack token");
  expect(JSON.stringify(slack.status())).not.toContain("ghp_wrongkind");
  slack.stop();
  slack = new SlackConnector(settings, receive, { ...options(), env: { TEST_SLACK_APP: "xapp-fake-app-secret", TEST_SLACK_BOT: "ghp_wrongkind" } });
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
  await expect(slack.send("DOWNER", "hello")).rejects.toThrow(/^Environment variable TEST_SLACK_BOT does not hold the expected kind of Slack token$/);
  expect(fake.calls.some((c) => c.method === "chat.postMessage")).toBe(false);
});

it("splits long text on code point and grapheme boundaries", async () => {
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
  const text = `${"a".repeat(2998)}${family}${"\u{1F600}".repeat(2000)}`;
  await slack.send("DOWNER", text);
  const posts = fake.calls.filter((c) => c.method === "chat.postMessage").map((c) => c.body.text as string);
  expect(posts.join("")).toBe(text);
  for (const post of posts) {
    expect(post.length).toBeLessThanOrEqual(3000);
    expect(post).not.toMatch(LONE_SURROGATE);
  }
  expect(posts[0]).toBe("a".repeat(2998));
  expect(posts[1]!.startsWith(family)).toBe(true);
});

it("clips an oversized result without cutting a surrogate pair", async () => {
  await slack.send("DOWNER", "\u{1F600}".repeat(9000));
  const posts = fake.calls.filter((c) => c.method === "chat.postMessage").map((c) => c.body.text as string);
  expect(posts.some((post) => LONE_SURROGATE.test(post))).toBe(false);
  expect(posts.join("")).toContain("[Truncated, see task timeline]");
});

it("keeps a link with arriving frames connected", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  slack = new SlackConnector(settings, receive, { ...options(), livenessMs: 200 });
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
  const sockets = fake.sockets.length;
  const heartbeat = setInterval(() => fake.raw({ type: "hello" }), 40);
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(slack.status().state).toBe("connected");
    expect(fake.sockets).toHaveLength(sockets);
  } finally {
    clearInterval(heartbeat);
  }
});

it("treats a silent link as unreachable, reconnects, and denies approvals without posting", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  const { ConnectorRegistry } = await import("../src/connectors.js");
  slack = new SlackConnector(settings, receive, { ...options(), livenessMs: 150 });
  const registry = new ConnectorRegistry([slack]);
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
  expect(registry.reachable()).toBe(true);
  const sockets = fake.sockets.length;
  fake.rejectUpgrade = true;
  await vi.waitFor(() => expect(slack.status().state).not.toBe("connected"));
  expect(registry.reachable()).toBe(false);
  const posts = fake.calls.filter((c) => c.method === "chat.postMessage").length;
  expect(await slack.confirm("During staleness?", controller.signal)).toEqual({ yes: false, who: "" });
  expect(fake.calls.filter((c) => c.method === "chat.postMessage")).toHaveLength(posts);
  expect(fake.sockets).toHaveLength(sockets);
  fake.rejectUpgrade = false;
  await vi.waitFor(() => expect(fake.sockets.length).toBeGreaterThan(sockets));
  await vi.waitFor(() => expect(registry.reachable()).toBe(true));
});

it("is unreachable on an idle link only during the real reconnect gap", async () => {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  const window = 1000;
  slack = new SlackConnector(settings, receive, { ...options(), reconnectMs: 10, livenessMs: window });
  slack.start(controller.signal);
  let greeted = 0;
  let lastHello = 0;
  let samples = 0;
  let unreachable = 0;
  let unreachableWhileHealthy = 0;
  const sampler = setInterval(() => {
    if (fake.sockets.length > greeted) {
      greeted = fake.sockets.length;
      fake.raw({ type: "hello" });
      lastHello = Date.now();
    }
    if (!lastHello) return;
    samples++;
    if (slack.status().state === "connected") return;
    unreachable++;
    const age = Date.now() - lastHello;
    if (age > 100 && age < window - 100) unreachableWhileHealthy++;
  }, 5);
  try {
    await vi.waitFor(() => expect(fake.sockets.length).toBeGreaterThanOrEqual(4), { timeout: 8000, interval: 50 });
  } finally {
    clearInterval(sampler);
  }
  expect(unreachableWhileHealthy).toBe(0);
  expect(unreachable / samples).toBeLessThan(0.1);
}, 10_000);

async function use(over: Record<string, unknown>) {
  slack.stop();
  const { SlackConnector } = await import("../src/slack.js");
  slack = new SlackConnector({ ...settings, ...over }, receive, options());
  slack.start(controller.signal);
  await vi.waitFor(() => expect(slack.status().state).toBe("connected"));
}

const asked = () => vi.waitFor(() => {
  const question = fake.calls.find((c) => c.method === "chat.postMessage" && c.body.blocks);
  expect(question).toBeDefined();
  return question!.body;
});

it("posts no secret, and leaves a question that holds one to the app", async () => {
  await slack.send("DOWNER", `it is xapp-fake-app-secret, xoxb-fake-bot-secret or ghp_${"a1".repeat(18)}`);
  expect(fake.calls.at(-1)!.body.text).toBe("it is [secret hidden], [secret hidden] or [secret hidden]");
  for (const secret of ["xoxb-fake-bot-secret", `ghp_${"a1".repeat(18)}`]) await expect(slack.confirm(`Run login ${secret}?`, controller.signal)).rejects.toThrow(/answer it in the app/);
  expect(fake.calls.at(-1)!.body).toMatchObject({ channel: "DOWNER", text: expect.stringContaining("looks like a secret") });
  expect(fake.calls.some((c) => c.body.blocks)).toBe(false);
  expect(JSON.stringify(fake.calls.map((c) => c.body))).not.toMatch(/fake-bot-secret|a1a1a1/);
  expect(slack.status().pendingApprovals).toBe(0);
});

it("lets only the first owner answer with settings from before, and says so in the log", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await use({ ownerIds: ["UOWNER", "USECOND"], channelId: "CALLOWED" });
  expect(warn.mock.calls).toEqual([[expect.stringMatching(/only UOWNER, .*approverId/)]]);
  const answer = slack.confirm("Run it?", controller.signal);
  const question = await asked();
  expect(JSON.stringify(question.blocks)).toContain("Only <@UOWNER> can answer this.");
  const value = question.blocks[1].elements[0].value;
  const ack = fake.action(value, "USECOND", "CALLOWED");
  await vi.waitFor(() => expect(fake.acks).toContain(ack));
  expect(slack.status().pendingApprovals).toBe(1);
  fake.message({ user: "USECOND" });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  fake.action(value, "UOWNER", "CALLOWED", "TOWNER", "connector_deny");
  expect(await answer).toEqual({ yes: false, who: "UOWNER" });
  warn.mockRestore();
});

it("asks the owner named in the settings, and nobody else can answer", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await use({ ownerIds: ["UOWNER", "USECOND"], approverId: "USECOND" });
  const answer = slack.confirm("Run it?", controller.signal);
  const value = (await asked()).blocks[1].elements[0].value;
  expect(fake.calls.find((c) => c.method === "conversations.open")!.body).toEqual({ users: "USECOND" });
  fake.action(value, "UOWNER", "DOWNER", "TOWNER", "connector_deny");
  fake.action(value, "USECOND");
  expect(await answer).toEqual({ yes: true, who: "USECOND" });
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
