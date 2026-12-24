import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { ConnectorRegistry } from "../src/connectors.js";
import { Registry } from "../src/registry.js";
import { createApp, type AppExtras } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";
import { MAX_SEEN_IDS } from "../src/seen-ids.js";
import { WebhookConnector, webhookFrom } from "../src/webhook.js";

const KEY = randomBytes(32);
const SECRET = `whsec_${KEY.toString("base64")}`;
const HELLO = "hello";

const signatureOf = (key: Buffer, id: string, timestamp: string, body: string) => `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;

class FakeReceiver {
  got: { id: string; at: number; body: any; raw: string; headers: Record<string, string> }[] = [];
  forged = 0;
  down = false;
  gone = false;
  redirectTo = "";
  rateLimit = "";
  url = "";
  private server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const raw = Buffer.concat(parts).toString();
    const headers = { id: String(req.headers["webhook-id"]), timestamp: String(req.headers["webhook-timestamp"]), signature: String(req.headers["webhook-signature"]) };
    if (headers.signature !== signatureOf(KEY, headers.id, headers.timestamp, raw)) this.forged++;
    if (this.down) return void res.writeHead(500).end(`saw ${SECRET}`);
    if (this.redirectTo) return void res.writeHead(307, { location: this.redirectTo }).end();
    this.got.push({ id: headers.id, at: Date.now(), body: JSON.parse(raw), raw, headers });
    if (this.gone) return void res.writeHead(410).end();
    if (this.rateLimit) {
      res.writeHead(429, { "retry-after": this.rateLimit }).end();
      this.rateLimit = "";
      return;
    }
    res.writeHead(204).end();
  });

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}/annex`;
  }

  async close() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  of(type: string) {
    return this.got.filter((g) => g.body.type === type);
  }
}

let receiver: FakeReceiver;
let webhook: WebhookConnector;
let controller: AbortController;
let clock: number;
let clockSetBackBy: number;
function setClockBack(ms: number) {
  clock -= ms;
  clockSetBackBy += ms;
}
let dataDir: string;
const receive = vi.fn(async (_message: unknown) => "answer");
const settings = () => ({ enabled: true, url: receiver.url, ownerIds: ["ann", "ben"], secretEnv: "TEST_WEBHOOK" });
const make = (env: NodeJS.ProcessEnv = { TEST_WEBHOOK: SECRET }) => new WebhookConnector(settings(), receive, dataDir, { env, reconnectMs: 20, checkEveryMs: 50, now: () => clock, uptimeMs: () => clock + clockSetBackBy });
const seenFile = () => join(dataDir, "webhook-seen.json");
function restart() {
  webhook.stop();
  webhook = make();
  webhook.start(controller.signal);
}
async function restartWithoutRepeatedChecks() {
  webhook.stop();
  webhook = new WebhookConnector(settings(), receive, dataDir, { env: { TEST_WEBHOOK: SECRET }, reconnectMs: 20 });
  webhook.start(controller.signal);
  await vi.waitFor(() => expect(webhook.status().state).toBe("connected"));
}
const texts = () => receive.mock.calls.map(([given]) => (given as { text: string }).text);
const handled = (...expected: string[]) => vi.waitFor(() => expect(texts()).toEqual(expected));
const quiet = () => new Promise((resolve) => setTimeout(resolve, 60));
const settledOf = (answer: Promise<unknown>) => Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("still open"), 60))]);

function signed(payload: unknown, over: { key?: Buffer; id?: string; at?: number } = {}) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const id = over.id ?? `msg_${randomUUID()}`;
  const timestamp = String(Math.floor((over.at ?? clock) / 1000));
  return { id, timestamp, signature: signatureOf(over.key ?? KEY, id, timestamp, body), body };
}

const message = (over: Record<string, unknown> = {}) => ({ type: "message", user: "ann", channel: "desk", text: "hello", ...over });
const send = (payload: unknown, over: Parameters<typeof signed>[1] = {}) => webhook.accept(signed(payload, over));

async function asked(text: string) {
  return vi.waitFor(() => {
    const question = receiver.of("question").find((q) => q.body.text === text);
    expect(question).toBeDefined();
    return question!;
  });
}

beforeEach(async () => {
  receive.mockReset().mockImplementation(async () => "answer");
  clock = Date.now();
  clockSetBackBy = 0;
  dataDir = mkdtempSync(join(tmpdir(), "webhook-data-"));
  receiver = new FakeReceiver();
  await receiver.start();
  controller = new AbortController();
  webhook = make();
  webhook.start(controller.signal);
  await vi.waitFor(() => expect(webhook.status().state).toBe("connected"));
});

afterEach(async () => {
  controller.abort();
  webhook.stop();
  await receiver.close();
});

it("passes on a signed message from an owner and signs what it sends back", async () => {
  expect(send(message())).toEqual({ status: 202, body: { ok: true } });
  await vi.waitFor(() => expect(receiver.of("text").map((g) => g.body)).toEqual([{ type: "text", channel: "desk", text: "answer" }]));
  expect(receive.mock.calls).toEqual([[{ connector: "webhook", channel: "desk", user: "ann", text: "hello" }]]);
  expect(receiver.forged).toBe(0);
  expect(receiver.of(HELLO).length).toBeGreaterThan(0);
});

it("refuses a wrong key, a changed body, a missing header, an old or early time and an unknown person", () => {
  expect(send(message(), { key: randomBytes(32) }).status).toBe(401);
  expect(webhook.accept({ ...signed(message()), body: JSON.stringify(message({ text: "job: other" })) }).status).toBe(401);
  expect(webhook.accept({ ...signed(message()), id: "msg_other" }).status).toBe(401);
  expect(webhook.accept({ ...signed(message()), signature: undefined }).status).toBe(401);
  expect(webhook.accept({ ...signed(message()), signature: "" }).status).toBe(401);
  expect(send(message(), { at: clock + 301_000 }).status).toBe(401);
  expect(send(message({ user: "eve" })).status).toBe(403);
  expect(send(message({ user: ["ann"] })).status).toBe(403);
  expect(receive).not.toHaveBeenCalled();
});

it("refuses a message older than five minutes, and one signed before this start", () => {
  const start = clock;
  expect(send(message(), { at: start - 2000 }).status).toBe(401);
  clock = start + 400_000;
  expect(send(message(), { at: start + 90_000 }).status).toBe(401);
  expect(send(message(), { at: start + 110_000 }).status).toBe(202);
});

it("goes on taking messages when the clock is set back after the start, and none from before it", async () => {
  clock += 20_000;
  const taken = signed(message());
  expect(webhook.accept(taken).status).toBe(202);
  setClockBack(3600_000);
  expect(send(message()).status).toBe(202);
  expect(send(message(), { at: clock - 15_000 }).status).toBe(202);
  expect(send(message(), { at: clock - 25_000 }).status).toBe(401);
  setClockBack(-3600_000);
  expect(webhook.accept(taken)).toEqual({ status: 200, body: { ok: true, repeated: true } });
});

it("takes a message once, however often it is sent again", async () => {
  const once = signed(message(), { at: clock + 200_000 });
  expect(webhook.accept(once).status).toBe(202);
  expect(webhook.accept(once)).toEqual({ status: 200, body: { ok: true, repeated: true } });
  clock += 450_000;
  expect(webhook.accept(once)).toEqual({ status: 200, body: { ok: true, repeated: true } });
  clock += 60_000;
  expect(webhook.accept(once).status).toBe(401);
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
});

it("starts one job per id, over a restart and when it is signed again later", async () => {
  const early = signed(message({ text: "job: once" }), { at: clock + 60_000 });
  expect(webhook.accept(early).status).toBe(202);
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  clock += 1000;
  restart();
  expect(webhook.accept(early)).toEqual({ status: 200, body: { ok: true, repeated: true } });
  clock += 24 * 3600_000;
  restart();
  expect(send(message({ text: "job: once" }), { id: early.id })).toEqual({ status: 200, body: { ok: true, repeated: true } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(receive).toHaveBeenCalledTimes(1);
});

it("refuses all that could have come before the start when its list of ids is damaged", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const early = signed(message(), { at: clock + 299_000 });
  expect(webhook.accept(early).status).toBe(202);
  for (const damaged of ["[[\"msg", "{}", "[[1,2]]", "[[\"msg\",9e9,{\"text\":\"x\"}]]"]) {
    writeFileSync(seenFile(), damaged);
    restart();
    expect(webhook.accept(early).status).toBe(401);
  }
  expect(warn).toHaveBeenCalledTimes(4);
  clock += 301_000;
  expect(send(message()).status).toBe(202);
  warn.mockRestore();
});

it("takes nothing it cannot note down, and takes it once that works again", async () => {
  mkdirSync(`${seenFile()}.tmp`);
  const given = signed(message());
  expect(webhook.accept(given).status).toBe(503);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(receive).not.toHaveBeenCalled();
  rmSync(`${seenFile()}.tmp`, { recursive: true });
  expect(webhook.accept(given).status).toBe(202);
});

it("does a message at the next start when the core ended right after noting it, and only once", async () => {
  const given = signed(message({ text: "job: once" }), { at: clock + 5000 });
  expect(webhook.accept(given).status).toBe(202);
  const leftByCrash = readFileSync(seenFile(), "utf8");
  await handled("job: once");
  webhook.stop();
  receive.mockClear();
  writeFileSync(seenFile(), leftByCrash);
  restart();
  await handled("job: once");
  expect(receive).toHaveBeenCalledWith({ connector: "webhook", channel: "desk", user: "ann", text: "job: once" });
  clock += 6000;
  expect(webhook.accept(given)).toEqual({ status: 200, body: { ok: true, repeated: true } });
  restart();
  await quiet();
  expect(texts()).toEqual(["job: once"]);
});

it("does the messages still waiting at a stop in order at the next start, but not one it had begun", async () => {
  receive.mockImplementationOnce(() => new Promise(() => undefined));
  for (const text of ["begun", "second", "third"]) expect(send(message({ text })).status).toBe(202);
  await handled("begun");
  restart();
  await handled("begun", "second", "third");
  restart();
  await quiet();
  expect(texts()).toEqual(["begun", "second", "third"]);
  expect(readFileSync(seenFile(), "utf8")).not.toMatch(/begun|second|third/);
});

it("does not do a message it cannot note as begun, until the next start", async () => {
  let release = (_answer: string) => undefined as void;
  receive.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  for (const text of ["first", "second"]) send(message({ text }));
  await handled("first");
  mkdirSync(`${seenFile()}.tmp`);
  release("answer");
  await quiet();
  expect(texts()).toEqual(["first"]);
  rmSync(`${seenFile()}.tmp`, { recursive: true });
  restart();
  await handled("first", "second");
});

it("keeps a message it could not note as begun in its list when a later message is noted", async () => {
  let release = (_answer: string) => undefined as void;
  receive.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  for (const text of ["first", "second"]) send(message({ text }));
  await handled("first");
  mkdirSync(`${seenFile()}.tmp`);
  release("answer");
  await quiet();
  rmSync(`${seenFile()}.tmp`, { recursive: true });
  send(message({ text: "third" }));
  await handled("first", "third");
  restart();
  await handled("first", "third", "second");
});

it("does not do a message that waited longer than its id is kept", async () => {
  webhook.stop();
  const now = Math.floor(clock / 1000);
  const waiting = (text: string) => ({ channel: "desk", user: "ann", text });
  writeFileSync(seenFile(), JSON.stringify([["msg_old", now - 1, waiting("too old")], ["msg_new", now + 1000, waiting("in time")]]));
  restart();
  await handled("in time");
  await quiet();
  expect(texts()).toEqual(["in time"]);
});

it("drops a waiting message when its writer is no longer an owner, or the connector was off for a start", async () => {
  receive.mockImplementation(() => new Promise(() => undefined));
  for (const [user, text] of [["ann", "begun"], ["ann", "from ann"], ["ben", "begun too"], ["ben", "from ben"]]) send(message({ user, text }));
  await handled("begun", "begun too");
  webhook.stop();
  const waiting = readFileSync(seenFile(), "utf8");
  receive.mockReset().mockImplementation(async () => "answer");
  webhook = new WebhookConnector({ ...settings(), ownerIds: ["ben"] }, receive, dataDir, { env: { TEST_WEBHOOK: SECRET }, now: () => clock, uptimeMs: () => clock });
  webhook.start(controller.signal);
  await handled("from ben");
  restart();
  await quiet();
  expect(texts()).toEqual(["from ben"]);
  webhook.stop();
  writeFileSync(seenFile(), waiting);
  webhookFrom({ ...settings(), enabled: false }, receive, dataDir);
  restart();
  await quiet();
  expect(texts()).toEqual(["from ben"]);
  expect(JSON.parse(readFileSync(seenFile(), "utf8"))).toHaveLength(4);
});

it("does not count a refused message as taken", () => {
  const id = "msg_refused";
  expect(send(message({ text: " " }), { id }).status).toBe(400);
  expect(send({ type: "answer", user: "ann", question: randomUUID(), answer: "allow" }, { id }).status).toBe(409);
  expect(send(message(), { id }).status).toBe(202);
  expect(JSON.parse(readFileSync(seenFile(), "utf8"))).toHaveLength(1);
});

it("refuses new messages when its list of ids is full, and still knows the old ones", () => {
  const until = Math.floor(clock / 1000) + 1000;
  writeFileSync(seenFile(), JSON.stringify(Array.from({ length: MAX_SEEN_IDS }, (_, n) => [`msg_${n}`, until])));
  restart();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  expect(send(message()).status).toBe(429);
  expect(send(message()).status).toBe(429);
  expect(send(message(), { id: "msg_7" }).status).toBe(200);
  expect(warn.mock.calls).toEqual([[`webhook-seen.json holds 50000 ids, the most it keeps, so new webhook messages are refused until ${new Date(until * 1000).toISOString()}, when the first is old enough to forget. Each id is kept 30 days, so that a message signed again later is not taken twice; that is room for about 1666 a day.`]]);
  warn.mockRestore();
  clock += 1_001_000;
  expect(send(message()).status).toBe(202);
});

it("says each time its list of ids gets full, with the time the first id goes", () => {
  const now = Math.floor(clock / 1000);
  const [first, second, later] = [now + 1000, now + 2000, now + 3000];
  writeFileSync(seenFile(), JSON.stringify(Array.from({ length: MAX_SEEN_IDS }, (_, n) => [`msg_${n}`, n === 5 ? first : n === 6 ? second : later])));
  restart();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    expect(send(message()).status).toBe(429);
    clock = (first + 1) * 1000;
    expect(send(message()).status).toBe(202);
    expect(send(message()).status).toBe(429);
    expect(send(message()).status).toBe(429);
    const named = warn.mock.calls.map(([line]) => /refused until (\S+),/.exec(String(line))?.[1]);
    expect(named).toEqual([first, second].map((at) => new Date(at * 1000).toISOString()));
  } finally {
    warn.mockRestore();
  }
});

it("takes only ids of 1 to 128 letters, digits, - and _", () => {
  for (const id of ["", "a.b", "a b", "msg\n", "é", "x".repeat(129)]) expect(send(message(), { id }).status, id).toBe(401);
  expect(send(message(), { id: "x".repeat(128) }).status).toBe(202);
  expect(send(message(), { id: "__proto__" }).status).toBe(202);
  restart();
  expect(send(message(), { id: "__proto__" }).status).toBe(200);
});

it("does not follow a redirect", async () => {
  const other = new FakeReceiver();
  await other.start();
  try {
    receiver.redirectTo = other.url;
    await expect(webhook.send("desk", "private")).rejects.toThrow("Webhook delivery failed");
    expect(other.got).toEqual([]);
    expect(webhook.status().state).toBe("error");
  } finally {
    await other.close();
  }
});

it("sends nothing after a 410, also after a restart, until the owner turns it off and on or changes the address", async () => {
  receiver.gone = true;
  await expect(webhook.confirm("Still there?", controller.signal)).rejects.toThrow("410 Gone");
  expect(webhook.status()).toMatchObject({ state: "error", pendingApprovals: 0, error: expect.stringContaining("410 Gone") });
  await new Promise((resolve) => setTimeout(resolve, 60));
  receiver.gone = false;
  const isSilent = async () => {
    const before = receiver.got.length;
    await expect(webhook.send("desk", "hello?")).rejects.toThrow("410 Gone");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(receiver.got).toHaveLength(before);
    expect(webhook.status().error).toContain("410 Gone");
  };
  await isSilent();
  restart();
  await isSilent();
  const moved = new WebhookConnector({ ...settings(), url: `${receiver.url}/new` }, receive, dataDir, { env: { TEST_WEBHOOK: SECRET } });
  moved.start(controller.signal);
  await vi.waitFor(() => expect(moved.status().state).toBe("connected"));
  moved.stop();
  expect(webhookFrom(settings(), receive, dataDir)).toBeInstanceOf(WebhookConnector);
  restart();
  await isSilent();
  expect(webhookFrom({ ...settings(), enabled: false }, receive, dataDir)).toBeUndefined();
  restart();
  await vi.waitFor(() => expect(webhook.status().state).toBe("connected"));
});

it("does not repeat a delivery that waits for a rate limit when the address is gone meanwhile", async () => {
  await restartWithoutRepeatedChecks();
  receiver.rateLimit = "1";
  const limited = webhook.send("desk", "limited").catch((error: Error) => error.message);
  const tries = () => receiver.of("text").filter((g) => g.body.text === "limited");
  await vi.waitFor(() => expect(tries()).toHaveLength(1));
  receiver.gone = true;
  await expect(webhook.send("desk", "other")).rejects.toThrow("410 Gone");
  expect(await limited).toContain("410 Gone");
  expect(tries()).toHaveLength(1);
});

it("accepts any of several signatures, for a change of secret at the sender", () => {
  const given = signed(message());
  expect(webhook.accept({ ...given, signature: `v1a,other v1,${"A".repeat(43)}= ${given.signature}` }).status).toBe(202);
});

it("counts one answer, to one question, by the person it was put to", async () => {
  const first = webhook.confirm("First?", controller.signal);
  const second = webhook.confirm("Second?", controller.signal);
  const one = await asked("First?");
  const two = await asked("Second?");
  expect(one.body).toMatchObject({ user: "ann", question: expect.any(String), expiresAt: expect.any(String) });
  const answer = (over: Record<string, unknown> = {}) => send({ type: "answer", user: "ann", question: one.body.question, answer: "allow", ...over }).status;
  expect(answer({ user: "ben" })).toBe(403);
  expect(answer({ user: "eve" })).toBe(403);
  expect(answer({ question: randomUUID() })).toBe(409);
  expect(answer({ answer: "yes" })).toBe(400);
  expect(answer({ answer: true })).toBe(400);
  expect(await settledOf(first)).toBe("still open");
  expect(answer()).toBe(202);
  expect(answer({ answer: "deny" })).toBe(409);
  expect(await first).toEqual({ yes: true, who: "ann" });
  expect(await settledOf(second)).toBe("still open");
  expect(answer({ question: two.body.question, answer: "deny" })).toBe(202);
  expect(await second).toEqual({ yes: false, who: "ann" });
  await vi.waitFor(() => expect(receiver.of("closed").map((g) => [g.body.question, g.body.outcome])).toEqual([[one.body.question, "allowed"], [two.body.question, "denied"]]));
});

it("never takes words for a yes, nor its own question sent back", async () => {
  const answer = webhook.confirm("Run it?", controller.signal);
  const question = await asked("Run it?");
  for (const text of ["yes", "allow", `allow ${question.body.question}`, question.raw]) expect(send(message({ text })).status).toBe(202);
  expect(webhook.accept({ ...question.headers, body: question.raw } as Parameters<typeof webhook.accept>[0]).status).toBe(400);
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(4));
  expect(await settledOf(answer)).toBe("still open");
  webhook.stop();
  expect(await answer).toEqual({ yes: false, who: "" });
});

it("denies on abort, on timeout and when the question cannot be delivered", async () => {
  const abort = new AbortController();
  const aborted = webhook.confirm("Cancel?", abort.signal);
  await asked("Cancel?");
  abort.abort();
  expect(await aborted).toEqual({ yes: false, who: "" });
  expect(await webhook.confirm("Late?", controller.signal, 50)).toEqual({ yes: false, who: "" });
  receiver.down = true;
  expect(await webhook.confirm("Undelivered?", controller.signal)).toEqual({ yes: false, who: "" });
  expect(webhook.status().pendingApprovals).toBe(0);
});

it("posts no secret, and leaves a question that holds one to the app", async () => {
  await webhook.send("desk", `it is ${SECRET} or ${SECRET.slice(6)} or ghp_${"a1".repeat(18)}`);
  expect(receiver.of("text")[0]!.body.text).toBe("it is [secret hidden] or [secret hidden] or [secret hidden]");
  await expect(webhook.confirm(`Run TOOL_TOKEN=abc123def456 tool?`, controller.signal)).rejects.toThrow(/answer it in the app/);
  expect(receiver.of("question")).toEqual([]);
  expect(receiver.of("text")[1]!.body).toMatchObject({ channel: "alerts", text: expect.stringContaining("looks like a secret") });
});

it("is not reachable while its address fails, and comes back by itself", async () => {
  const registry = new ConnectorRegistry([webhook]);
  receiver.down = true;
  await vi.waitFor(() => expect(registry.reachable()).toBe(false));
  expect(webhook.status().error).toBe("Webhook delivery failed");
  receiver.down = false;
  await vi.waitFor(() => expect(registry.reachable()).toBe(true));
  expect(registry.alertChannels().map((c) => c.name)).toEqual(["webhook"]);
});

it("waits as long as a rate limit says and sends the same id again", async () => {
  await restartWithoutRepeatedChecks();
  receiver.rateLimit = "1";
  await webhook.send("desk", "limited");
  const [first, second] = receiver.of("text");
  expect(second!.at - first!.at).toBeGreaterThanOrEqual(950);
  expect(second!.id).toBe(first!.id);
});

it("refuses more messages than it can hold", async () => {
  receive.mockImplementation(() => new Promise(() => undefined));
  const statuses = Array.from({ length: 101 }, () => send(message()).status);
  expect(statuses.filter((s) => s === 202)).toHaveLength(100);
  expect(statuses.at(-1)).toBe(429);
});

it("names the variable of a missing or weak secret, never its value", async () => {
  webhook.stop();
  for (const [value, problem] of [[undefined, "is missing"], ["whsec_c2hvcnQ=", "24 to 64 random bytes"], [KEY.toString("base64"), "must hold whsec_"]] as const) {
    const connector = make({ TEST_WEBHOOK: value });
    connector.start(controller.signal);
    await vi.waitFor(() => expect(connector.status().error).toContain(problem));
    expect(connector.accept(signed(message())).status).toBe(401);
    if (value) expect(JSON.stringify(connector.status())).not.toContain(value);
    connector.stop();
  }
  expect(webhook.accept(signed(message())).status).toBe(503);
});

it("is reached over HTTP without a token only when it is on, and opens nothing else", async () => {
  const config = normalizeConfig({});
  const registry = new Registry(config, async () => []);
  const over = async (extras: AppExtras, path: string, request: ReturnType<typeof signed>) => {
    const tasks = new TaskStore(registry, async () => "answer", null);
    const app = createApp(config, registry, tasks, new Auth(mkdtempSync(join(tmpdir(), "webhook-route-"))), undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, extras);
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { method: "POST", headers: { "webhook-id": request.id, "webhook-timestamp": request.timestamp, "webhook-signature": request.signature }, body: request.body });
      return response.status;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  const path = "/api/connectors/webhook";
  expect(await over({ webhook }, path, signed(message()))).toBe(202);
  expect(await over({ webhook }, path, signed(message(), { key: randomBytes(32) }))).toBe(401);
  expect(await over({ webhook }, path, signed(message({ text: "x".repeat(300_000) })))).toBe(413);
  expect(await over({ webhook }, "/api/tasks", signed(message()))).toBe(401);
  expect(await over({}, path, signed(message()))).toBe(401);
  expect(receive).toHaveBeenCalledTimes(1);
});

it("is off by default and checks its settings", () => {
  const given = { url: "https://hooks.example.org/annex", ownerIds: ["ann"] };
  const read = (webhookSettings: unknown) => normalizeConfig({ connectors: { webhook: webhookSettings } }).connectors.webhook;
  expect(normalizeConfig({}).connectors.webhook).toBeNull();
  expect(read(given)).toEqual({ enabled: false, url: given.url, ownerIds: ["ann"], secretEnv: "ANNEX_WEBHOOK_SECRET" });
  for (const wrong of [{ url: "http://hooks.example.org" }, { url: "https://u:p@hooks.example.org" }, { url: "https://hooks.example.org/?key=1" }, { url: "https://hooks.example.org/annex?" }, { url: "https://hooks.example.org/annex#" }, { ownerIds: [] }, { ownerIds: [7] }, { secret: SECRET }, { secretEnv: SECRET }]) {
    expect(() => read({ ...given, ...wrong }), JSON.stringify(wrong)).toThrow();
  }
});
