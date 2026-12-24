import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { MatrixSettings } from "./connector-config.js";
import { Approvals, clipText, describeOutcome, fetchWithinLimits, Inbox, MAX_TEXT, NO_ANSWER, object, SECRET_NOTICE, SecretInQuestionError, splitText, UndeliverableError, withoutSecrets, type Answer, type RecordValue } from "./connector-kit.js";
import type { Connector, ConnectorMessage, ConnectorStatus } from "./connectors.js";

const CLIENT_API = "/_matrix/client/v3";
const MESSAGE_CHUNK = 8000;
const MAX_EVENT_BYTES = 60_000;
const TIMELINE_LIMIT = 50;
const SEEN_LIMIT = 2000;
const REQUEST_TIMEOUT = 20_000;
const SYNC_WAIT_MS = 30_000;
const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF = 60_000;
const STABLE_CONNECTION_MS = 60_000;
const APPROVAL_TIMEOUT = 10 * 60_000;
const YES = "✅";
const NO = "❌";
const EMOJI_STYLE = /\uFE0F/g;
const REPLY_FALLBACK = /^> (?:\* )?<@[^\s>]+>[^\n]*\n(?:>[^\n]*\n)*\n/;
const GAP_PAGE = 100;
const MAX_GAP_PAGES = 10;
const MISSED_NOTICE = "Some messages or reactions in this room could not be read. If something of yours was not answered, send it again; an open question can be answered in the app.";
const UNREADABLE_HISTORY = [400, 403, 404];
const FORBIDDEN = 403;
const API_FAILURE = "Matrix request failed";
const CONNECTION_FAILURE = "Matrix connection failed";
const ENCRYPTED_ROOM = "The Matrix room is encrypted, which this connector cannot read; use a room without encryption";
const NOT_IN_ROOM = "The Matrix bot is not in the configured room; invite it and accept with its account";
const ROOM_CLOSED = "The Matrix room was upgraded or closed; invite the bot to the new room, accept, and set connectors.matrix.roomId to it";
const POSTING_REFUSED = "The homeserver does not let the bot post in the Matrix room; check the bot's permissions there";
const TOKEN_OF_OWNER = "The Matrix access token belongs to an owner; the bot needs an account of its own";

interface Options {
  env?: NodeJS.ProcessEnv;
  reconnectMs?: number;
  syncWaitMs?: number;
}

class MatrixProblem extends Error {}

const nothing = { not_types: ["*"] };
const OWNER_EVENTS = ["m.room.message", "m.reaction"];

function syncFilter(roomId: string): string {
  return JSON.stringify({
    presence: nothing,
    account_data: nothing,
    room: {
      rooms: [roomId],
      account_data: nothing,
      ephemeral: nothing,
      state: { types: ["m.room.encryption", "m.room.tombstone"] },
      timeline: { limit: TIMELINE_LIMIT, types: [...OWNER_EVENTS, "m.room.encryption", "m.room.tombstone"] },
    },
  });
}

function ownWords(content: RecordValue): string {
  const body = String(content.body);
  const relation = object(content["m.relates_to"]);
  const isReply = typeof object(relation["m.in_reply_to"]).event_id === "string" && relation.is_falling_back !== true;
  return isReply ? body.replace(REPLY_FALLBACK, "") : body;
}

function isRoomState(event: RecordValue, type: string): boolean {
  return event.type === type && event.state_key === "";
}

export class MatrixConnector implements Connector {
  readonly id = "matrix";
  readonly alertChannel: string;
  private controller: AbortController | undefined;
  private state: ConnectorStatus["state"] = "stopped";
  private error: string | undefined;
  private isRoomUsable = false;
  private wasRefused = false;
  private hasMissed = false;
  private linked = new AbortController();
  private position: string | undefined;
  private readonly approvals = new Approvals();
  private readonly questions = new Map<string, string>();
  private readonly seen = new Set<string>();
  private readonly inbox: Inbox;

  constructor(private readonly settings: MatrixSettings, receive: (message: ConnectorMessage) => Promise<string>, private readonly options: Options = {}) {
    this.alertChannel = settings.roomId;
    this.inbox = new Inbox(receive, (channel, text) => this.send(channel, text), () => { if (this.state === "connected") this.error = "Matrix message handling failed"; });
  }

  status(): ConnectorStatus {
    return { id: this.id, state: this.state, pendingApprovals: this.approvals.size, ...(this.error ? { error: this.error } : {}) };
  }

  start(signal: AbortSignal): void {
    if (this.controller || signal.aborted || !this.settings.enabled) return;
    const controller = new AbortController();
    this.controller = controller;
    const stop = () => this.stop();
    signal.addEventListener("abort", stop, { once: true });
    controller.signal.addEventListener("abort", () => signal.removeEventListener("abort", stop), { once: true });
    this.state = "connecting";
    void this.listen(controller.signal);
  }

  stop(): void {
    this.controller?.abort();
    this.controller = undefined;
    this.approvals.closeAll();
    this.isRoomUsable = false;
    this.position = undefined;
    this.state = "stopped";
    this.error = undefined;
  }

  private signal(): AbortSignal {
    if (!this.controller || this.controller.signal.aborted) throw new Error("Matrix connector is stopped");
    return this.controller.signal;
  }

  private token(): string {
    const token = (this.options.env ?? process.env)[this.settings.tokenEnv]?.trim();
    if (!token) throw new MatrixProblem(`Environment variable ${this.settings.tokenEnv} with the Matrix access token is missing`);
    return token;
  }

  private async request(method: "GET" | "PUT", path: string, body: RecordValue | undefined, signal: AbortSignal, waitMs = 0): Promise<{ status: number; json: RecordValue }> {
    const token = this.token();
    try {
      const response = await fetchWithinLimits(() => fetch(`${this.settings.homeserver}${CLIENT_API}${path}`, {
        method,
        redirect: "error",
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT + waitMs)]),
      }), signal);
      return { status: response.status, json: object(await response.json()) };
    } catch {
      throw new Error(API_FAILURE);
    }
  }

  private async call(method: "GET" | "PUT", path: string, body: RecordValue | undefined, signal: AbortSignal, waitMs = 0): Promise<RecordValue> {
    return this.checked(await this.request(method, path, body, signal, waitMs));
  }

  private checked({ status, json }: { status: number; json: RecordValue }): RecordValue {
    if (status === 401) throw new MatrixProblem(`The homeserver refused the access token in ${this.settings.tokenEnv}`);
    if (status < 200 || status > 299) throw new Error(API_FAILURE);
    return json;
  }

  private async listen(signal: AbortSignal): Promise<void> {
    const firstBackoff = this.options.reconnectMs ?? FIRST_BACKOFF_MS;
    let backoff = firstBackoff;
    while (!signal.aborted) {
      this.state = "connecting";
      const since = Date.now();
      const linked = new AbortController();
      this.linked = linked;
      const reading = AbortSignal.any([signal, linked.signal]);
      try {
        await this.link(signal);
        this.state = "connected";
        this.error = undefined;
        while (!signal.aborted) await this.readNext(this.options.syncWaitMs ?? SYNC_WAIT_MS, signal, reading);
      } catch (error) {
        if (signal.aborted) break;
        const cause: unknown = linked.signal.aborted ? linked.signal.reason : error;
        this.state = "error";
        this.error = cause instanceof MatrixProblem || cause instanceof UndeliverableError ? cause.message : CONNECTION_FAILURE;
      }
      if (signal.aborted) break;
      if (Date.now() - since > STABLE_CONNECTION_MS) backoff = firstBackoff;
      await delay(backoff, undefined, { signal }).catch(() => undefined);
      backoff = Math.min(backoff * 2, MAX_BACKOFF);
    }
  }

  private async link(signal: AbortSignal): Promise<void> {
    const bot = (await this.call("GET", "/account/whoami", undefined, signal)).user_id;
    if (typeof bot !== "string") throw new Error(API_FAILURE);
    if (this.settings.ownerIds.includes(bot)) throw new MatrixProblem(TOKEN_OF_OWNER);
    const joined = (await this.call("GET", "/joined_rooms", undefined, signal)).joined_rooms;
    if (!Array.isArray(joined) || !joined.includes(this.settings.roomId)) this.leaveRoomAlone(NOT_IN_ROOM);
    if (this.position === undefined) this.position = this.positionIn(await this.sync(0, signal));
    if (await this.roomState("m.room.encryption", signal)) this.leaveRoomAlone(ENCRYPTED_ROOM);
    if (await this.roomState("m.room.tombstone", signal)) this.leaveRoomAlone(ROOM_CLOSED);
    if (this.wasRefused && !(await this.mayPost(bot, signal))) this.leaveRoomAlone(POSTING_REFUSED);
    this.wasRefused = false;
    signal.throwIfAborted();
    this.isRoomUsable = true;
  }

  private leaveRoomAlone(problem: string): never {
    this.isRoomUsable = false;
    throw new MatrixProblem(problem);
  }

  private async roomState(type: string, signal: AbortSignal): Promise<RecordValue | undefined> {
    const { status, json } = await this.request("GET", `${this.room()}/state/${type}`, undefined, signal);
    if (status === 404 && json.errcode === "M_NOT_FOUND") return undefined;
    if (status === 200) return json;
    throw new Error(API_FAILURE);
  }

  private async mayPost(bot: string, signal: AbortSignal): Promise<boolean> {
    const levels = await this.roomState("m.room.power_levels", signal);
    if (!levels) return true;
    const own = Number(object(levels.users)[bot] ?? levels.users_default ?? 0);
    return OWNER_EVENTS.every((type) => own >= Number(object(levels.events)[type] ?? levels.events_default ?? 0));
  }

  private refusePosting(): never {
    const problem = new UndeliverableError(POSTING_REFUSED);
    this.isRoomUsable = false;
    this.wasRefused = true;
    this.state = "error";
    this.error = POSTING_REFUSED;
    this.linked.abort(problem);
    throw problem;
  }

  private room(): string {
    return `/rooms/${encodeURIComponent(this.settings.roomId)}`;
  }

  private sync(waitMs: number, signal: AbortSignal): Promise<RecordValue> {
    const query = new URLSearchParams({ filter: syncFilter(this.settings.roomId), timeout: String(waitMs), ...(this.position === undefined ? {} : { since: this.position }) });
    return this.call("GET", `/sync?${query}`, undefined, signal, waitMs);
  }

  private positionIn(synced: RecordValue): string {
    if (typeof synced.next_batch !== "string") throw new Error(API_FAILURE);
    return synced.next_batch;
  }

  private async readGap(until: unknown, signal: AbortSignal, reading: AbortSignal): Promise<boolean> {
    let from = this.position!;
    for (let page = 0; page < MAX_GAP_PAGES; page++) {
      const filter = JSON.stringify({ senders: this.settings.ownerIds, types: OWNER_EVENTS });
      const query = new URLSearchParams({ dir: "f", from, limit: String(GAP_PAGE), filter, ...(typeof until === "string" ? { to: until } : {}) });
      const response = await this.request("GET", `${this.room()}/messages?${query}`, undefined, reading);
      if (UNREADABLE_HISTORY.includes(response.status)) return false;
      const { chunk, end } = this.checked(response);
      if (signal.aborted) return true;
      if (Array.isArray(chunk)) for (const event of chunk.map(object)) this.take(event, signal);
      if (typeof end !== "string" || end === from || end === until) return true;
      from = end;
    }
    return false;
  }

  private tellMissed(): void {
    this.hasMissed = false;
    void this.send(this.settings.roomId, MISSED_NOTICE).catch(() => {
      if (this.state === "connected") this.error = "Matrix messages were missed, and the notice could not be sent";
    });
  }

  private async readNext(waitMs: number, signal: AbortSignal, reading: AbortSignal): Promise<void> {
    const synced = await this.sync(waitMs, reading);
    if (signal.aborted) return;
    const next = this.positionIn(synced);
    const rooms = object(synced.rooms);
    if (object(rooms.leave)[this.settings.roomId] !== undefined) this.leaveRoomAlone(NOT_IN_ROOM);
    const room = object(object(rooms.join)[this.settings.roomId]);
    const eventsOf = (part: unknown) => { const { events } = object(part); return Array.isArray(events) ? events.map(object) : []; };
    const timeline = eventsOf(room.timeline);
    const recent = [...eventsOf(room.state), ...timeline];
    if (recent.some((event) => isRoomState(event, "m.room.encryption"))) this.leaveRoomAlone(ENCRYPTED_ROOM);
    const { limited, prev_batch: gapEnd } = object(room.timeline);
    if (limited === true && !(await this.readGap(gapEnd, signal, reading))) this.hasMissed = true;
    if (signal.aborted) return;
    for (const event of timeline) this.take(event, signal);
    this.position = next;
    if (recent.some((event) => isRoomState(event, "m.room.tombstone"))) this.leaveRoomAlone(ROOM_CLOSED);
    if (this.hasMissed) this.tellMissed();
  }

  private take(event: RecordValue, signal: AbortSignal): void {
    const user = String(event.sender);
    if (!this.settings.ownerIds.includes(user) || typeof event.event_id !== "string" || this.seen.has(event.event_id)) return;
    this.seen.add(event.event_id);
    if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value!);
    const content = object(event.content);
    const relation = object(content["m.relates_to"]);
    if (event.type === "m.reaction") return this.takeReaction(user, relation);
    if (event.type !== "m.room.message" || content.msgtype !== "m.text" || relation.rel_type === "m.replace" || typeof content.body !== "string") return;
    const text = ownWords(content);
    if (!text.trim() || text.length > MAX_TEXT) return;
    if (!this.inbox.accept({ connector: this.id, channel: this.settings.roomId, user, text }, signal)) this.hasMissed = true;
  }

  private takeReaction(user: string, relation: RecordValue): void {
    const key = String(relation.key).replace(EMOJI_STYLE, "");
    if (relation.rel_type !== "m.annotation" || ![YES, NO].includes(key)) return;
    const question = this.questions.get(String(relation.event_id));
    if (question) this.approvals.answer(question, user, key === YES);
  }

  private async post(type: "m.room.message" | "m.reaction", content: RecordValue, signal = this.signal()): Promise<string> {
    if (!this.isRoomUsable) throw new Error("Matrix room is not ready");
    const response = await this.request("PUT", `${this.room()}/send/${type}/${randomUUID()}`, content, signal);
    if (response.status === FORBIDDEN && this.controller) this.refusePosting();
    const id = this.checked(response).event_id;
    if (typeof id !== "string") throw new Error(API_FAILURE);
    this.error = undefined;
    return id;
  }

  private ownSecrets(): string[] {
    return [this.token()];
  }

  async send(channel: string, text: string): Promise<void> {
    if (channel !== this.settings.roomId) throw new Error("Invalid Matrix room");
    for (const body of splitText(clipText(withoutSecrets(text, this.ownSecrets())), MESSAGE_CHUNK)) await this.post("m.room.message", { msgtype: "m.notice", body, "m.mentions": {} });
  }

  private async offerReactions(question: string, signal: AbortSignal): Promise<void> {
    for (const key of [YES, NO]) await this.post("m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: question, key } }, signal);
  }

  private async showOutcome(question: string, answer: Answer): Promise<void> {
    await this.post("m.room.message", { msgtype: "m.notice", body: describeOutcome(answer, "Matrix"), "m.mentions": {}, "m.relates_to": { "m.in_reply_to": { event_id: question } } });
  }

  async confirm(question: string, signal: AbortSignal, waitMs = APPROVAL_TIMEOUT): Promise<Answer> {
    if (!question.trim() || question.length > MAX_TEXT || signal.aborted || this.state !== "connected" || this.approvals.isFull) return NO_ANSWER;
    if (withoutSecrets(question, this.ownSecrets()) !== question) {
      await this.send(this.settings.roomId, SECRET_NOTICE);
      throw new SecretInQuestionError();
    }
    const person = this.settings.ownerIds[0]!;
    const content = { msgtype: "m.text", body: `${question}\n\nReact ${YES} to allow this once or ${NO} to refuse. Only a reaction by ${person} counts.`, "m.mentions": { user_ids: [person] } };
    if (Buffer.byteLength(JSON.stringify(content)) > MAX_EVENT_BYTES) return NO_ANSWER;
    const lifetime = AbortSignal.any([signal, this.signal(), AbortSignal.timeout(waitMs)]);
    const id = randomUUID();
    const answer = this.approvals.ask(id, person, lifetime);
    const isOpen = new AbortController();
    void this.post("m.room.message", content, lifetime).then(async (event) => {
      this.questions.set(event, id);
      const offered = this.offerReactions(event, AbortSignal.any([lifetime, isOpen.signal])).catch(() => undefined);
      const settled = await answer;
      isOpen.abort();
      this.questions.delete(event);
      await offered;
      if (this.controller) await this.showOutcome(event, settled);
    }).catch((error: Error) => {
      if (error instanceof UndeliverableError) return this.approvals.leaveToApp(id, error);
      this.approvals.close(id);
      if (this.controller) this.error = "Matrix approval message could not be sent or closed";
    });
    return answer;
  }
}
