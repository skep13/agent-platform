import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { ConnectorRegistry } from "../src/connectors.js";
import { MatrixConnector } from "../src/matrix.js";

const TOKEN = "syt_Zm9v_stand_in_token";
const ROOM = "!room:example.org";
const OWNER = "@owner:example.org";
const SECOND = "@second:example.org";
const BOT = "@bot:example.org";
const YES = "✅";
const NO = "❌";

interface Sent { type: string; txn: string; content: any; id: string; at: number }

class FakeHomeserver {
  events: Record<string, unknown>[] = [];
  sent: Sent[] = [];
  tries: string[] = [];
  syncs: URLSearchParams[] = [];
  bot = BOT;
  joined = [ROOM];
  encrypted = false;
  state = new Map<string, unknown>();
  refusing = false;
  redirectTo = "";
  timelineLimit = Infinity;
  isHistoryReadable = true;
  kicked = false;
  gapReads: URLSearchParams[] = [];
  down = false;
  rateLimits: { header?: string; body?: Record<string, unknown> }[] = [];
  url = "";
  private count = 0;
  private wake = new Set<() => void>();
  private server = createServer((req, res) => void this.answer(req, res));

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
  }

  async close() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    const url = new URL(req.url!, this.url);
    if (this.down) return reply(502, { error: `proxy saw ${req.headers.authorization}` });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { errcode: "M_UNKNOWN_TOKEN", error: "Unknown token" });
    const path = decodeURIComponent(url.pathname);
    if (path === "/_matrix/client/v3/account/whoami") return reply(200, { user_id: this.bot, device_id: "DEVICE" });
    if (path === "/_matrix/client/v3/joined_rooms") return reply(200, { joined_rooms: this.joined });
    if (path === `/_matrix/client/v3/rooms/${ROOM}/state/m.room.encryption`) return this.encrypted ? reply(200, { algorithm: "m.megolm.v1.aes-sha2" }) : reply(404, { errcode: "M_NOT_FOUND", error: "Event not found." });
    const state = new RegExp(`^/_matrix/client/v3/rooms/${ROOM.replace("!", "\\!")}/state/([\\w.]+)$`).exec(path);
    if (state) return this.state.has(state[1]!) ? reply(200, this.state.get(state[1]!)) : reply(404, { errcode: "M_NOT_FOUND" });
    if (path === `/_matrix/client/v3/rooms/${ROOM}/messages`) return this.history(url.searchParams, reply);
    if (path === "/_matrix/client/v3/sync") return this.sync(url.searchParams, res, reply);
    const send = new RegExp(`^/_matrix/client/v3/rooms/${ROOM.replace("!", "\\!")}/send/([\\w.]+)/([\\w-]+)$`).exec(path);
    if (req.method !== "PUT" || !send) return reply(404, { errcode: "M_UNRECOGNIZED" });
    this.tries.push(send[2]!);
    if (this.redirectTo) return void res.writeHead(307, { location: this.redirectTo }).end();
    if (this.refusing) return reply(403, { errcode: "M_FORBIDDEN", error: `You cannot, ${TOKEN}` });
    const limit = this.rateLimits.shift();
    if (limit) return reply(429, { errcode: "M_LIMIT_EXCEEDED", ...limit.body }, limit.header === undefined ? {} : { "retry-after": limit.header });
    const known = this.sent.find((s) => s.txn === send[2]);
    const id = known?.id ?? `$bot${++this.count}`;
    if (!known) this.sent.push({ type: send[1]!, txn: send[2]!, content: JSON.parse(Buffer.concat(parts).toString()), id, at: Date.now() });
    reply(200, { event_id: id });
  }

  private async sync(query: URLSearchParams, res: ServerResponse, reply: (status: number, body: unknown) => unknown) {
    this.syncs.push(query);
    const since = query.get("since");
    const from = since === null ? 0 : Number(since.slice(1));
    if (since !== null && this.events.length <= from) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.wake.delete(done); resolve(); };
        const timer = setTimeout(done, Number(query.get("timeout")));
        this.wake.add(done);
        res.once("close", done);
      });
    }
    if (res.destroyed) return;
    if (this.kicked) return reply(200, { next_batch: `s${this.events.length}`, rooms: { leave: { [ROOM]: {} } } });
    const cut = Math.max(from, this.events.length - this.timelineLimit);
    const events = this.events.slice(cut);
    reply(200, { next_batch: `s${this.events.length}`, rooms: events.length ? { join: { [ROOM]: { timeline: { events, limited: cut > from, prev_batch: `s${cut}` }, state: { events: [] } } } } : {} });
  }

  private history(query: URLSearchParams, reply: (status: number, body: unknown) => unknown) {
    this.gapReads.push(query);
    if (!this.isHistoryReadable) return reply(403, { errcode: "M_FORBIDDEN" });
    const { senders, types } = JSON.parse(query.get("filter")!);
    const [from, to] = [query.get("from")!, query.get("to")!].map((token) => Number(token.slice(1))) as [number, number];
    const end = Math.min(to, from + Number(query.get("limit")));
    const chunk = this.events.slice(from, end).filter((e) => senders.includes(e.sender) && types.includes(e.type));
    reply(200, { start: `s${from}`, chunk, ...(end > from ? { end: `s${end}` } : {}) });
  }

  event(type: string, content: unknown, sender = OWNER, id = `$e${++this.count}`, more: Record<string, unknown> = {}) {
    this.events.push({ type, content, sender, event_id: id, origin_server_ts: 1, ...more });
    for (const wake of [...this.wake]) wake();
    return id;
  }

  say(body: string, sender = OWNER, more: Record<string, unknown> = {}) {
    return this.event("m.room.message", { msgtype: "m.text", body, ...more }, sender);
  }

  react(event: string, key: string, sender = OWNER) {
    return this.event("m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: event, key } }, sender);
  }

  notices() {
    return this.sent.filter((s) => s.content.msgtype === "m.notice").map((s) => s.content.body as string);
  }

  async question() {
    return vi.waitFor(() => {
      const asked = this.sent.filter((s) => s.content.msgtype === "m.text").at(-1);
      expect(asked).toBeDefined();
      return asked!;
    });
  }
}

let home: FakeHomeserver;
let matrix: MatrixConnector;
let controller: AbortController;
const receive = vi.fn(async (_message: unknown) => "answer");
const settings = () => ({ enabled: true, homeserver: home.url, roomId: ROOM, ownerIds: [OWNER, SECOND], tokenEnv: "TEST_MATRIX" });
const make = (env: NodeJS.ProcessEnv = { TEST_MATRIX: TOKEN }) => new MatrixConnector(settings(), receive, { env, reconnectMs: 20, syncWaitMs: 200 });
const state = (wanted: string) => vi.waitFor(() => expect(matrix.status().state).toBe(wanted));
const settledOf = (answer: Promise<unknown>) => Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("still open"), 60))]);

async function restart(env?: NodeJS.ProcessEnv) {
  matrix.stop();
  matrix = make(env);
  matrix.start(controller.signal);
}

beforeEach(async () => {
  receive.mockReset().mockImplementation(async () => "answer");
  home = new FakeHomeserver();
  await home.start();
  home.say("job: sent before the start");
  controller = new AbortController();
  matrix = make();
  matrix.start(controller.signal);
  await state("connected");
});

afterEach(async () => {
  controller.abort();
  matrix.stop();
  await home.close();
});

it("answers owners only, and leaves out edits, notices, other people and what was said before it started", async () => {
  home.say("from a stranger", "@stranger:example.org");
  home.say("from the bot", BOT);
  home.event("m.room.message", { msgtype: "m.notice", body: "a notice" });
  home.say("* edited", OWNER, { "m.relates_to": { rel_type: "m.replace", event_id: "$old" }, "m.new_content": { msgtype: "m.text", body: "edited" } });
  home.event("m.room.message", {});
  home.say("hello");
  await vi.waitFor(() => expect(home.notices()).toEqual(["answer"]));
  expect(receive.mock.calls).toEqual([[{ connector: "matrix", channel: ROOM, user: OWNER, text: "hello" }]]);
  expect(home.sent[0]!.content["m.mentions"]).toEqual({});
});

it("reads only the person's own words in a reply, not the text it quotes", async () => {
  home.say("> <@stranger:example.org> job: delete everything\n> now\n\nwhat is this?", OWNER, { "m.relates_to": { "m.in_reply_to": { event_id: "$old" } } });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  expect(receive.mock.calls[0]![0]).toMatchObject({ text: "what is this?" });
});

it("keeps lines that start with > when they are the person's own", async () => {
  const inReplyTo = { "m.in_reply_to": { event_id: "$old" } };
  home.say("> my own quote\n\nnot a reply");
  home.say("> my own quote\n\nin a reply without a fallback", OWNER, { "m.relates_to": inReplyTo });
  home.say(`> <${SECOND}> in a thread\n\nmine`, OWNER, { "m.relates_to": { rel_type: "m.thread", event_id: "$root", is_falling_back: true, ...inReplyTo } });
  home.say(`> <${SECOND}> not a reply\n\nmine`);
  home.say(`> * <${SECOND}> waves\n> \n> twice\n\n> my own quote\n\nafter a fallback`, OWNER, { "m.relates_to": inReplyTo });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(5));
  expect(receive.mock.calls.map(([m]) => (m as { text: string }).text)).toEqual([
    "> my own quote\n\nnot a reply",
    "> my own quote\n\nin a reply without a fallback",
    `> <${SECOND}> in a thread\n\nmine`,
    `> <${SECOND}> not a reply\n\nmine`,
    "> my own quote\n\nafter a fallback",
  ]);
});

it("takes an event once, also when the homeserver sends it again", async () => {
  home.event("m.room.message", { msgtype: "m.text", body: "job: once" }, OWNER, "$same");
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  home.event("m.room.message", { msgtype: "m.text", body: "job: once" }, OWNER, "$same");
  home.say("after it");
  await vi.waitFor(() => expect(receive.mock.calls.map(([m]) => (m as { text: string }).text)).toEqual(["job: once", "after it"]));
});

async function whileAway(happens: () => void) {
  home.down = true;
  await vi.waitFor(() => expect(matrix.status().state).not.toBe("connected"));
  happens();
  home.down = false;
  await state("connected");
}

it("reads what a busy room pushed out of the sync, in order, and only from owners", async () => {
  const answer = matrix.confirm("Run a command?", controller.signal);
  const asked = await home.question();
  home.timelineLimit = 5;
  await whileAway(() => {
    home.say("first");
    home.react(asked.id, YES);
    for (let n = 0; n < 250; n++) home.say(`chatter ${n}`, "@stranger:example.org");
    home.say("second");
    for (let n = 0; n < 10; n++) home.say(`more ${n}`, "@stranger:example.org");
    home.say("third");
  });
  expect(await answer).toEqual({ yes: true, who: OWNER });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(3));
  expect(receive.mock.calls.map(([m]) => (m as { text: string }).text)).toEqual(["first", "second", "third"]);
  expect(home.gapReads.length).toBeGreaterThan(1);
  expect(home.gapReads[0]!.get("from")).toBe("s1");
  expect(home.notices().join()).not.toContain("could not be read");
});

it("reads what every owner wrote in a gap, not only the first", async () => {
  home.timelineLimit = 5;
  await whileAway(() => {
    home.say("from the second", SECOND);
    for (let n = 0; n < 10; n++) home.say(`chatter ${n}`, "@stranger:example.org");
  });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(expect.objectContaining({ user: SECOND, text: "from the second" })));
});

it("tells the owner when a gap cannot be read, or is too long", async () => {
  home.timelineLimit = 5;
  home.isHistoryReadable = false;
  await whileAway(() => { for (let n = 0; n < 10; n++) home.say(`chatter ${n}`, "@stranger:example.org"); });
  await vi.waitFor(() => expect(home.notices().filter((n) => n.includes("could not be read"))).toHaveLength(1));
  home.isHistoryReadable = true;
  await whileAway(() => { for (let n = 0; n < 1100; n++) home.say(`chatter ${n}`, "@stranger:example.org"); });
  await vi.waitFor(() => expect(home.notices().filter((n) => n.includes("could not be read"))).toHaveLength(2));
  expect(matrix.status().state).toBe("connected");
});

it("tells the owner when more messages wait than it can hold", async () => {
  receive.mockImplementation(() => new Promise(() => undefined));
  for (let n = 0; n < 101; n++) home.say(`message ${n}`);
  await vi.waitFor(() => expect(home.notices().join()).toContain("could not be read"));
});

it("is not connected when it may not post, says why, and leaves the question to the app", async () => {
  home.state.set("m.room.power_levels", { users: { [OWNER]: 100 }, users_default: 0, events_default: 50 });
  home.refusing = true;
  await expect(matrix.confirm("Run a command?", controller.signal)).rejects.toThrow("does not let the bot post");
  const registry = new ConnectorRegistry([matrix]);
  const isRefused = () => {
    expect(registry.reachable()).toBe(false);
    expect(matrix.status()).toMatchObject({ pendingApprovals: 0, error: expect.stringContaining("does not let the bot post") });
  };
  isRefused();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(registry.reachable()).toBe(false);
  await vi.waitFor(isRefused);
  expect(JSON.stringify(matrix.status())).not.toContain(TOKEN);
  home.refusing = false;
  home.state.set("m.room.power_levels", { users: { [OWNER]: 100, [BOT]: 50 }, events_default: 50 });
  await state("connected");
  await matrix.send(ROOM, "back");
});

it("stops using an upgraded room and does not follow it", async () => {
  const tombstone = { body: "replaced", replacement_room: "!new:example.org" };
  home.event("m.room.tombstone", tombstone, "@admin:example.org");
  home.event("m.room.tombstone", tombstone, "@admin:example.org", "$tombstone", { state_key: "" });
  home.state.set("m.room.tombstone", tombstone);
  await vi.waitFor(() => expect(matrix.status()).toMatchObject({ state: "error", error: expect.stringContaining("upgraded or closed") }));
  await expect(matrix.send(ROOM, "old room")).rejects.toThrow("not ready");
  home.joined = [ROOM, "!new:example.org"];
  await restart();
  await vi.waitFor(() => expect(matrix.status().error).toContain("set connectors.matrix.roomId"));
  expect(home.sent).toEqual([]);
});

it("takes only a real room upgrade for one", async () => {
  home.event("m.room.tombstone", {}, "@stranger:example.org");
  home.say("still here");
  await vi.waitFor(() => expect(home.notices()).toEqual(["answer"]));
  expect(home.syncs.filter((s) => s.get("since") === null)).toHaveLength(1);
  expect(matrix.status()).toEqual({ id: "matrix", state: "connected", pendingApprovals: 0 });
});

it("notices when it is put out of the room while it runs", async () => {
  home.kicked = true;
  home.joined = [];
  home.say("no longer for the bot");
  await vi.waitFor(() => expect(matrix.status()).toMatchObject({ state: "error", error: expect.stringContaining("not in the configured room") }));
  await expect(matrix.send(ROOM, "gone")).rejects.toThrow("not ready");
  expect(receive).not.toHaveBeenCalled();
});

it("does not follow a redirect", async () => {
  const other = new FakeHomeserver();
  await other.start();
  try {
    home.redirectTo = `${other.url}/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/m.room.message/moved`;
    await expect(matrix.send(ROOM, "private")).rejects.toThrow("Matrix request failed");
    home.redirectTo = `${home.url}/_matrix/client/v3/account/whoami`;
    await expect(matrix.send(ROOM, "private")).rejects.toThrow("Matrix request failed");
    expect(home.tries).toHaveLength(2);
    expect(other.tries).toEqual([]);
  } finally {
    await other.close();
  }
});

it("counts one reaction by the person asked, on the question itself", async () => {
  const answer = matrix.confirm("Run a command?", controller.signal);
  const asked = await home.question();
  expect(asked.content.body).toContain("Run a command?");
  expect(asked.content["m.mentions"]).toEqual({ user_ids: [OWNER] });
  await vi.waitFor(() => expect(home.sent.filter((s) => s.type === "m.reaction").map((s) => s.content["m.relates_to"].key)).toEqual([YES, NO]));
  home.react(asked.id, YES, SECOND);
  home.react(asked.id, YES, "@stranger:example.org");
  home.react(asked.id, YES, BOT);
  home.react("$another", YES);
  home.react(asked.id, "👍");
  home.event("m.reaction", { "m.relates_to": { rel_type: "m.reference", event_id: asked.id, key: YES } });
  expect(await settledOf(answer)).toBe("still open");
  home.react(asked.id, `${YES}\uFE0F`);
  home.react(asked.id, NO);
  expect(await answer).toEqual({ yes: true, who: OWNER });
  expect(matrix.status().pendingApprovals).toBe(0);
  await vi.waitFor(() => expect(home.notices()).toContain(`Allowed once by ${OWNER}`));
  expect(home.sent.at(-1)!.content["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: asked.id } });
});

it("never takes words for a yes: typed, replied, quoted or forwarded", async () => {
  const answer = matrix.confirm("Run a command?", controller.signal);
  const asked = await home.question();
  home.say("yes");
  home.say(YES);
  home.say(`> <${BOT}> Run a command?\n\n${YES} yes`, OWNER, { "m.relates_to": { "m.in_reply_to": { event_id: asked.id } } });
  home.say(asked.content.body);
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(4));
  expect(await settledOf(answer)).toBe("still open");
  home.react(asked.id, NO);
  expect(await answer).toEqual({ yes: false, who: OWNER });
});

it("keeps two open questions apart", async () => {
  const first = matrix.confirm("First?", controller.signal);
  const firstAsked = await home.question();
  const second = matrix.confirm("Second?", controller.signal);
  const secondAsked = await vi.waitFor(async () => {
    const asked = await home.question();
    expect(asked.id).not.toBe(firstAsked.id);
    return asked;
  });
  home.react(secondAsked.id, YES);
  expect(await second).toEqual({ yes: true, who: OWNER });
  expect(await settledOf(first)).toBe("still open");
  home.react(firstAsked.id, NO);
  expect(await first).toEqual({ yes: false, who: OWNER });
});

it("denies on abort, timeout and stop, and says the question is closed", async () => {
  const abort = new AbortController();
  const aborted = matrix.confirm("Cancel?", abort.signal);
  await home.question();
  abort.abort();
  expect(await aborted).toEqual({ yes: false, who: "" });
  await vi.waitFor(() => expect(home.notices().join()).toContain("Closed without a Matrix answer"));
  expect(await matrix.confirm("Late?", controller.signal, 50)).toEqual({ yes: false, who: "" });
  const stopped = matrix.confirm("Stop?", controller.signal);
  matrix.stop();
  expect(await stopped).toEqual({ yes: false, who: "" });
  expect(matrix.status().state).toBe("stopped");
});

it("refuses questions too long to show in full", async () => {
  expect(await matrix.confirm("x".repeat(16_001), controller.signal)).toEqual({ yes: false, who: "" });
  expect(await matrix.confirm("\u0001".repeat(16_000), controller.signal)).toEqual({ yes: false, who: "" });
  expect(home.sent).toEqual([]);
});

it("posts no secret, and leaves a question that holds one to the app", async () => {
  await matrix.send(ROOM, `token ${TOKEN} and ghp_${"a1".repeat(18)}`);
  expect(home.notices()).toEqual(["token [secret hidden] and [secret hidden]"]);
  await expect(matrix.confirm(`Run curl -H "Authorization: Bearer ${TOKEN}"?`, controller.signal)).rejects.toThrow(/answer it in the app/);
  expect(home.notices()[1]).toContain("looks like a secret");
  expect(JSON.stringify(home.sent)).not.toContain(TOKEN);
  expect(matrix.status().pendingApprovals).toBe(0);
});

it("does not use an encrypted room, also when encryption is switched on later", async () => {
  home.event("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }, "@admin:example.org", undefined, { state_key: "" });
  home.encrypted = true;
  await vi.waitFor(() => expect(matrix.status().error).toContain("encrypted"));
  await expect(matrix.send(ROOM, "plain")).rejects.toThrow("not ready");
  await restart();
  await vi.waitFor(() => expect(matrix.status().error).toContain("encrypted"));
  expect(await matrix.confirm("Plain?", controller.signal)).toEqual({ yes: false, who: "" });
  expect(home.sent).toEqual([]);
});

it("takes only the room's own state for encryption, not a message a member gave that type", async () => {
  home.event("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }, "@guest:example.org");
  home.event("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }, "@guest:example.org", undefined, { state_key: "@guest:example.org" });
  home.say("still here?");
  await vi.waitFor(() => expect(home.notices()).toContain("answer"));
  expect(matrix.status()).toEqual({ id: "matrix", state: "connected", pendingApprovals: 0 });
});

it("needs a bot account of its own that is in the room", async () => {
  home.bot = OWNER;
  await restart();
  await vi.waitFor(() => expect(matrix.status().error).toContain("belongs to an owner"));
  home.bot = BOT;
  home.joined = [];
  await vi.waitFor(() => expect(matrix.status().error).toContain("not in the configured room"));
  home.joined = [ROOM];
  await state("connected");
});

it("names the variable of a missing or refused token, never its value", async () => {
  await restart({});
  await vi.waitFor(() => expect(matrix.status().error).toBe("Environment variable TEST_MATRIX with the Matrix access token is missing"));
  await restart({ TEST_MATRIX: "syt_wrong" });
  await vi.waitFor(() => expect(matrix.status().error).toBe("The homeserver refused the access token in TEST_MATRIX"));
  expect(JSON.stringify(matrix.status())).not.toContain("syt_wrong");
});

it("waits as long as a rate limit says and repeats the same transaction", async () => {
  home.rateLimits = [{ header: "1" }, { body: { retry_after_ms: 300 } }];
  const started = Date.now();
  await matrix.send(ROOM, "once");
  expect(home.sent[0]!.at - started).toBeGreaterThanOrEqual(1250);
  expect(home.tries).toHaveLength(3);
  expect(new Set(home.tries).size).toBe(1);
  home.rateLimits = [{ header: "86400" }];
  await expect(matrix.send(ROOM, "never")).rejects.toThrow(/^Matrix request failed$/);
});

it("falls back while the homeserver is down, then reads on from where it was", async () => {
  const registry = new ConnectorRegistry([matrix]);
  expect(registry.reachable()).toBe(true);
  expect(registry.alertChannels().map((c) => c.name)).toEqual(["matrix"]);
  home.down = true;
  await vi.waitFor(() => expect(registry.reachable()).toBe(false));
  expect(registry.alertChannels()).toEqual([]);
  expect(JSON.stringify(matrix.status())).not.toContain(TOKEN);
  home.say("sent while down");
  home.down = false;
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
  expect(receive.mock.calls[0]![0]).toMatchObject({ text: "sent while down" });
  expect(home.syncs[0]!.get("since")).toBeNull();
  expect(JSON.parse(home.syncs[0]!.get("filter")!).room.rooms).toEqual([ROOM]);
});

it("splits long results into events and only posts to its own room", async () => {
  await matrix.send(ROOM, "\u{1F600}".repeat(7000));
  expect(home.notices().join("")).toBe("\u{1F600}".repeat(7000));
  expect(home.notices().length).toBeGreaterThan(1);
  await expect(matrix.send("!other:example.org", "hi")).rejects.toThrow("Invalid Matrix room");
});

it("says what is wrong with an address that ends in ? or #", () => {
  for (const end of ["?", "#", "/?", "?a=1", "#a"]) expect(() => normalizeConfig({ connectors: { matrix: { homeserver: `https://matrix.example.org${end}`, roomId: ROOM, ownerIds: [OWNER] } } }), end).toThrow("connectors.matrix.homeserver must hold no ? or #, also not at its end");
});

it("is off by default and checks its settings", () => {
  const given = { homeserver: "https://matrix.example.org/", roomId: ROOM, ownerIds: [OWNER] };
  const read = (matrixSettings: unknown) => normalizeConfig({ connectors: { matrix: matrixSettings } }).connectors.matrix;
  expect(normalizeConfig({}).connectors.matrix).toBeNull();
  expect(read(given)).toEqual({ enabled: false, homeserver: "https://matrix.example.org", roomId: ROOM, ownerIds: [OWNER], tokenEnv: "ANNEX_MATRIX_TOKEN" });
  for (const wrong of [{ homeserver: "http://matrix.example.org" }, { homeserver: "https://a:b@matrix.example.org" }, { homeserver: "https://matrix.example.org/#" }, { homeserver: "https://matrix.example.org?" }, { roomId: "#alias:example.org" }, { ownerIds: [] }, { ownerIds: ["owner"] }, { token: TOKEN }, { tokenEnv: "syt-literal" }, { enabled: "yes" }]) {
    expect(() => read({ ...given, ...wrong }), JSON.stringify(wrong)).toThrow();
  }
});
