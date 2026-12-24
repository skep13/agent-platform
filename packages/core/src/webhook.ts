import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { WebhookSettings } from "./connector-config.js";
import { Approvals, clipText, describeOutcome, fetchWithinLimits, Inbox, MAX_TEXT, NO_ANSWER, object, SECRET_NOTICE, SecretInQuestionError, UndeliverableError, withoutSecrets, type Answer, type RecordValue } from "./connector-kit.js";
import type { Connector, ConnectorMessage, ConnectorStatus } from "./connectors.js";
import { KEEP_DAYS, MAX_SEEN_IDS, SeenIds, type WaitingMessage } from "./seen-ids.js";

const SECRET_PREFIX = "whsec_";
const SECRET_TEXT = /^whsec_[A-Za-z0-9+/]+={0,2}$/;
const MIN_SECRET_BYTES = 24;
const MAX_SECRET_BYTES = 64;
const SIGNATURE_VERSION = "v1";
const MESSAGE_ID = /^[\w-]{1,128}$/;
const UNIX_SECONDS = /^\d{1,12}$/;
const CHANNEL = /^[\w.:@/+-]{1,128}$/;
const TOLERANCE_SECONDS = 5 * 60;
const REQUEST_TIMEOUT = 20_000;
const CHECK_EVERY_MS = 60_000;
const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF = 60_000;
const APPROVAL_TIMEOUT = 10 * 60_000;
const DELIVERY_FAILURE = "Webhook delivery failed";
const GONE = 410;
const ADDRESS_GONE = "The webhook address answered 410 Gone, so nothing is sent to it any more; see docs/CONNECTORS.md to turn it on again";
const SEEN_FILE = "webhook-seen.json";
const GONE_FILE = "webhook-gone.json";

interface Options {
  env?: NodeJS.ProcessEnv;
  reconnectMs?: number;
  checkEveryMs?: number;
  now?: () => number;
  uptimeMs?: () => number;
}

export interface SignedRequest {
  id: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
  body: string;
}

export interface WebhookReply {
  status: 200 | 202 | 400 | 401 | 403 | 409 | 429 | 503;
  body: { ok: true; repeated?: true } | { error: string };
}

export interface WebhookReceiver {
  accept(request: SignedRequest): WebhookReply;
}

interface Taken {
  message?: WaitingMessage;
  act: () => void;
}

class SecretError extends Error {}

const refuse = (status: WebhookReply["status"], error: string): WebhookReply => ({ status, body: { error } });

function goneAddress(dataDir: string): unknown {
  try {
    return object(JSON.parse(readFileSync(join(dataDir, GONE_FILE), "utf8"))).url;
  } catch {
    return undefined;
  }
}

function keepWaitingOnly(seen: SeenIds, owners: string[]): void {
  const dropped = seen.waiting().filter(([, message]) => !owners.includes(message.user)).map(([id]) => id);
  try {
    seen.stopWaiting(...dropped);
  } catch {
    console.error(`${SEEN_FILE} could not be written, so ${dropped.length} waiting webhook message(s) could not be dropped and may be done at a later start.`);
  }
}

export function webhookFrom(settings: WebhookSettings | null, receive: (message: ConnectorMessage) => Promise<string>, dataDir: string): WebhookConnector | undefined {
  if (settings?.enabled) return new WebhookConnector(settings, receive, dataDir);
  rmSync(join(dataDir, GONE_FILE), { force: true });
  const seen = new SeenIds(join(dataDir, SEEN_FILE));
  if (seen.load()) keepWaitingOnly(seen, []);
  return undefined;
}

export function signWebhook(key: Buffer, id: string, timestamp: string, body: string): string {
  return `${SIGNATURE_VERSION},${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

function isSigned(key: Buffer, request: { id: string; timestamp: string; signature: string; body: string }): boolean {
  const expected = Buffer.from(signWebhook(key, request.id, request.timestamp, request.body));
  return request.signature.split(" ").some((given) => {
    const presented = Buffer.from(given);
    return presented.length === expected.length && timingSafeEqual(presented, expected);
  });
}

function parsedBody(body: string): RecordValue {
  try {
    return object(JSON.parse(body));
  } catch {
    return {};
  }
}

export class WebhookConnector implements Connector, WebhookReceiver {
  readonly id = "webhook";
  readonly alertChannel = "alerts";
  private controller: AbortController | undefined;
  private state: ConnectorStatus["state"] = "stopped";
  private error: string | undefined;
  private isGone = false;
  private hasToldFull = false;
  private startedAtUptime = 0;
  private refusedAfterStartMs = 0;
  private readonly approvals = new Approvals();
  private readonly seen: SeenIds;
  private readonly inbox: Inbox;

  constructor(private readonly settings: WebhookSettings, receive: (message: ConnectorMessage) => Promise<string>, private readonly dataDir: string, private readonly options: Options = {}) {
    this.seen = new SeenIds(join(dataDir, SEEN_FILE));
    this.inbox = new Inbox(receive, (channel, text) => this.send(channel, text), () => { if (this.state === "connected") this.error = "Webhook message handling failed"; });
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
    this.startedAtUptime = this.uptimeMs();
    this.refusedAfterStartMs = 0;
    if (this.seen.load()) this.takeUpWaiting();
    else {
      this.refusedAfterStartMs = (TOLERANCE_SECONDS + 1) * 1000;
      console.warn(`${SEEN_FILE} cannot be read, so the webhook refuses messages for the next ${TOLERANCE_SECONDS / 60} minutes to take none twice.`);
    }
    this.state = "connecting";
    this.isGone = goneAddress(this.dataDir) === this.settings.url;
    if (this.isGone) this.showProblem(ADDRESS_GONE);
    else void this.keepChecking(controller.signal);
  }

  private takeUpWaiting(): void {
    this.seen.forgetExpired(this.nowSeconds());
    const { ownerIds } = this.settings;
    keepWaitingOnly(this.seen, ownerIds);
    for (const [id, message] of this.seen.waiting()) if (ownerIds.includes(message.user)) this.handle(id, message);
  }

  private handle(id: string, message: WaitingMessage): void {
    this.inbox.accept({ connector: this.id, ...message }, this.signal(), () => this.seen.stopWaiting(id));
  }

  stop(): void {
    this.controller?.abort();
    this.controller = undefined;
    this.approvals.closeAll();
    this.state = "stopped";
    this.error = undefined;
  }

  private showProblem(problem: string): void {
    this.state = "error";
    this.error = problem;
  }

  private stopDeliveries(): void {
    this.isGone = true;
    this.showProblem(ADDRESS_GONE);
    try {
      writeFileSync(join(this.dataDir, GONE_FILE), JSON.stringify({ url: this.settings.url }), { mode: 0o600 });
    } catch {
      console.error(`${GONE_FILE} could not be written, so a restart sends to the webhook address again.`);
    }
  }

  private nowMs(): number {
    return (this.options.now ?? Date.now)();
  }

  private nowSeconds(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  private uptimeMs(): number {
    return (this.options.uptimeMs ?? (() => performance.now()))();
  }

  private oldestAccepted(): number {
    const passed = this.uptimeMs() - this.startedAtUptime;
    return Math.floor((Math.round(this.nowMs() - passed) + this.refusedAfterStartMs) / 1000);
  }

  private signal(): AbortSignal {
    if (!this.controller || this.controller.signal.aborted) throw new Error("Webhook connector is stopped");
    return this.controller.signal;
  }

  private secret(): string {
    const { secretEnv } = this.settings;
    const secret = (this.options.env ?? process.env)[secretEnv]?.trim();
    if (!secret) throw new SecretError(`Environment variable ${secretEnv} with the webhook secret is missing`);
    const bytes = SECRET_TEXT.test(secret) ? Buffer.from(secret.slice(SECRET_PREFIX.length), "base64").length : 0;
    if (bytes < MIN_SECRET_BYTES || bytes > MAX_SECRET_BYTES) throw new SecretError(`Environment variable ${secretEnv} must hold ${SECRET_PREFIX} and ${MIN_SECRET_BYTES} to ${MAX_SECRET_BYTES} random bytes in base64`);
    return secret;
  }

  private key(): Buffer {
    return Buffer.from(this.secret().slice(SECRET_PREFIX.length), "base64");
  }

  private ownSecrets(): string[] {
    const secret = this.secret();
    return [secret, secret.slice(SECRET_PREFIX.length)];
  }

  private async keepChecking(signal: AbortSignal): Promise<void> {
    const firstBackoff = this.options.reconnectMs ?? FIRST_BACKOFF_MS;
    let backoff = firstBackoff;
    while (!signal.aborted) {
      const isWorking = await this.deliver({ type: "hello" }, signal).then(() => true, () => false);
      if (this.isGone) return;
      await delay(isWorking ? this.options.checkEveryMs ?? CHECK_EVERY_MS : backoff, undefined, { signal }).catch(() => undefined);
      backoff = isWorking ? firstBackoff : Math.min(backoff * 2, MAX_BACKOFF);
    }
  }

  private async deliver(payload: RecordValue, signal = this.signal()): Promise<void> {
    if (this.isGone) throw new UndeliverableError(ADDRESS_GONE);
    const id = `msg_${randomUUID()}`;
    const body = JSON.stringify(payload);
    try {
      const key = this.key();
      const response = await fetchWithinLimits(() => {
        if (this.isGone) throw new UndeliverableError(ADDRESS_GONE);
        const timestamp = String(this.nowSeconds());
        return fetch(this.settings.url, {
          method: "POST",
          redirect: "error",
          headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signWebhook(key, id, timestamp, body) },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]),
        });
      }, signal);
      await response.body?.cancel();
      if (response.status === GONE && !signal.aborted) this.stopDeliveries();
      if (!response.ok) throw new Error(DELIVERY_FAILURE);
    } catch (error) {
      if (this.isGone) throw new UndeliverableError(ADDRESS_GONE);
      const problem = error instanceof SecretError ? error.message : DELIVERY_FAILURE;
      if (!signal.aborted) this.showProblem(problem);
      throw new Error(problem);
    }
    if (signal.aborted || this.isGone) return;
    this.state = "connected";
    this.error = undefined;
  }

  accept(request: SignedRequest): WebhookReply {
    if (!this.controller) return refuse(503, "the webhook connector is stopped");
    const { id, timestamp, signature, body } = request;
    const isWellFormed = id !== undefined && timestamp !== undefined && signature !== undefined && MESSAGE_ID.test(id) && UNIX_SECONDS.test(timestamp);
    if (!isWellFormed || !this.isAuthentic({ id, timestamp, signature, body })) return refuse(401, "the signature, the time or the id of this webhook is not accepted");
    const now = this.nowSeconds();
    this.seen.forgetExpired(now);
    if (this.seen.has(id)) return { status: 200, body: { ok: true, repeated: true } };
    if (this.seen.isFull) {
      this.tellFull();
      return refuse(429, "too many messages, try again later");
    }
    this.hasToldFull = false;
    const read = this.read(id, parsedBody(body));
    if ("status" in read) return read;
    try {
      this.seen.add(id, now, read.message);
    } catch {
      return refuse(503, "the id of this webhook could not be kept, so it is not taken; try again later");
    }
    read.act();
    return { status: 202, body: { ok: true } };
  }

  private tellFull(): void {
    if (this.hasToldFull) return;
    this.hasToldFull = true;
    const roomFrom = new Date(this.seen.roomFrom * 1000).toISOString();
    console.warn(`${SEEN_FILE} holds ${MAX_SEEN_IDS} ids, the most it keeps, so new webhook messages are refused until ${roomFrom}, when the first is old enough to forget. Each id is kept ${KEEP_DAYS} days, so that a message signed again later is not taken twice; that is room for about ${Math.floor(MAX_SEEN_IDS / KEEP_DAYS)} a day.`);
  }

  private isAuthentic(request: { id: string; timestamp: string; signature: string; body: string }): boolean {
    const at = Number(request.timestamp);
    if (Math.abs(this.nowSeconds() - at) > TOLERANCE_SECONDS || at < this.oldestAccepted()) return false;
    try {
      return isSigned(this.key(), request);
    } catch {
      return false;
    }
  }

  private read(id: string, given: RecordValue): WebhookReply | Taken {
    if (typeof given.user !== "string" || !this.settings.ownerIds.includes(given.user)) return refuse(403, "this user is not one of connectors.webhook.ownerIds");
    if (given.type === "answer") return this.readAnswer(given, given.user);
    if (given.type === "message") return this.readMessage(id, given, given.user);
    return refuse(400, "type must be message or answer");
  }

  private readAnswer(given: RecordValue, user: string): WebhookReply | Taken {
    const { question } = given;
    if (typeof question !== "string" || (given.answer !== "allow" && given.answer !== "deny")) return refuse(400, 'an answer needs question, the id it was asked with, and answer, "allow" or "deny"');
    const standing = this.approvals.standing(question, user);
    if (standing === "not asked") return refuse(403, "this question was put to someone else");
    if (standing === "not waiting") return refuse(409, "this question is not waiting for an answer");
    return { act: () => this.approvals.answer(question, user, given.answer === "allow") };
  }

  private readMessage(id: string, given: RecordValue, user: string): WebhookReply | Taken {
    const { channel, text } = given;
    if (typeof channel !== "string" || !CHANNEL.test(channel)) return refuse(400, "channel must be 1 to 128 letters, digits or . : @ / + - _");
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return refuse(400, `text must be 1 to ${MAX_TEXT} characters`);
    if (this.inbox.isFull) return refuse(429, "too many messages are waiting, try again later");
    const message = { channel, user, text };
    return { message, act: () => this.handle(id, message) };
  }

  async send(channel: string, text: string): Promise<void> {
    if (!CHANNEL.test(channel)) throw new Error("Invalid webhook channel");
    await this.deliver({ type: "text", channel, text: clipText(withoutSecrets(text, this.ownSecrets())) });
  }

  async confirm(question: string, signal: AbortSignal, waitMs = APPROVAL_TIMEOUT): Promise<Answer> {
    if (!question.trim() || question.length > MAX_TEXT || signal.aborted || this.state !== "connected" || this.approvals.isFull) return NO_ANSWER;
    if (withoutSecrets(question, this.ownSecrets()) !== question) {
      await this.send(this.alertChannel, SECRET_NOTICE);
      throw new SecretInQuestionError();
    }
    const person = this.settings.ownerIds[0]!;
    const lifetime = AbortSignal.any([signal, this.signal(), AbortSignal.timeout(waitMs)]);
    const id = randomUUID();
    const answer = this.approvals.ask(id, person, lifetime);
    const expiresAt = new Date(this.nowMs() + waitMs).toISOString();
    void this.deliver({ type: "question", question: id, user: person, text: question, expiresAt }, lifetime).then(async () => {
      const settled = await answer;
      const outcome = settled.yes ? "allowed" : settled.who ? "denied" : "closed";
      if (this.controller) await this.deliver({ type: "closed", question: id, user: person, outcome, text: describeOutcome(settled, "webhook") });
    }).catch((error: Error) => error instanceof UndeliverableError ? this.approvals.leaveToApp(id, error) : this.approvals.close(id));
    return answer;
  }
}
