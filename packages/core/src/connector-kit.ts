import { setTimeout as delay } from "node:timers/promises";
import type { ConnectorMessage } from "./connectors.js";
import { HIDDEN_SECRET, maskSecrets } from "./mask.js";

export const MAX_TEXT = 16_000;
const CLIP_MARGIN = 64;
const TRUNCATED_RESULT = "\n[Truncated, see task timeline]";

export type Answer = { yes: boolean; who: string };
export type RecordValue = Record<string, unknown>;

export function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitText(text: string, size: number): string[] {
  const chunks: string[] = [];
  let current = "";
  const append = (piece: string) => {
    if (current.length + piece.length > size && current) {
      chunks.push(current);
      current = "";
    }
    current += piece;
  };
  for (const { segment } of graphemes.segment(text)) {
    if (segment.length <= size) append(segment);
    else for (const codePoint of segment) append(codePoint);
  }
  if (current) chunks.push(current);
  return chunks;
}

export function clipText(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  return `${splitText(text.slice(0, MAX_TEXT + CLIP_MARGIN), MAX_TEXT - TRUNCATED_RESULT.length)[0]}${TRUNCATED_RESULT}`;
}

export function describeOutcome(answer: Answer, app: string): string {
  if (answer.yes) return `Allowed once by ${answer.who}`;
  if (answer.who) return `Denied by ${answer.who}`;
  return `Closed without a ${app} answer. See the task timeline for the decision.`;
}

export const NO_ANSWER: Answer = { yes: false, who: "" };
export const SECRET_NOTICE = "A question holds something that looks like a secret, so it is not repeated here. A job's question waits for you in the app and on the command line; one of a scheduled job, a training run or a watcher counts as a no.";
const SECRET_REFUSAL = "The question holds something that looks like a secret; answer it in the app";
const HIDDEN_IN_CHAT = "[secret hidden]";
const MAX_PENDING = 100;
const MAX_QUEUE = 100;
const MAX_RATE_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 3600 * 1000;
const DEFAULT_RETRY_AFTER_MS = 1000;

export class SecretInQuestionError extends Error {
  constructor() {
    super(SECRET_REFUSAL);
  }
}

export class UndeliverableError extends Error {}

export function withoutSecrets(text: string, ownSecrets: string[]): string {
  const withoutOwn = ownSecrets.filter(Boolean).reduce((rest, secret) => rest.split(secret).join(HIDDEN_SECRET), text);
  return maskSecrets(withoutOwn).split(HIDDEN_SECRET).join(HIDDEN_IN_CHAT);
}

export class Approvals {
  private readonly open = new Map<string, { person: string; finish: (answer: Answer) => void; fail: (error: Error) => void }>();

  get size(): number {
    return this.open.size;
  }

  get isFull(): boolean {
    return this.open.size >= MAX_PENDING;
  }

  ask(id: string, person: string, lifetime: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const remove = () => {
        lifetime.removeEventListener("abort", expire);
        return this.open.delete(id);
      };
      const finish = (answer: Answer) => {
        if (remove()) resolve(answer);
      };
      const fail = (error: Error) => {
        if (remove()) reject(error);
      };
      const expire = () => finish(NO_ANSWER);
      this.open.set(id, { person, finish, fail });
      lifetime.addEventListener("abort", expire, { once: true });
      if (lifetime.aborted) expire();
    });
  }

  standing(id: string, person: string): "waiting" | "not waiting" | "not asked" {
    const question = this.open.get(id);
    if (!question) return "not waiting";
    return question.person === person ? "waiting" : "not asked";
  }

  answer(id: string, person: string, yes: boolean): void {
    if (this.standing(id, person) === "waiting") this.open.get(id)!.finish({ yes, who: person });
  }

  leaveToApp(id: string, reason: Error): void {
    this.open.get(id)?.fail(reason);
  }

  close(id: string): void {
    this.open.get(id)?.finish(NO_ANSWER);
  }

  closeAll(): void {
    for (const id of [...this.open.keys()]) this.close(id);
  }
}

export class Inbox {
  private readonly queues = new Map<string, Promise<void>>();
  private queued = 0;

  constructor(
    private readonly receive: (message: ConnectorMessage) => Promise<string>,
    private readonly reply: (channel: string, text: string) => Promise<void>,
    private readonly onFailure: () => void,
  ) {}

  get isFull(): boolean {
    return this.queued >= MAX_QUEUE;
  }

  accept(message: ConnectorMessage, signal: AbortSignal, begin: () => void = () => undefined): boolean {
    if (this.isFull) return false;
    const key = JSON.stringify([message.channel, message.user]);
    this.queued++;
    const next = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      if (signal.aborted) return;
      begin();
      const answer = await this.receive(message);
      if (!signal.aborted) await this.reply(message.channel, answer || "(no answer)");
    }).catch(() => this.onFailure()).finally(() => {
      this.queued--;
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    this.queues.set(key, next);
    return true;
  }
}

async function requestedWaitMs(response: Response): Promise<number> {
  const header = response.headers.get("retry-after");
  const body = object(await response.json().catch(() => ({})));
  if (header !== null) return Number(header) * 1000;
  return typeof body.retry_after_ms === "number" ? body.retry_after_ms : DEFAULT_RETRY_AFTER_MS;
}

export async function fetchWithinLimits(request: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const response = await request();
    if (response.status !== 429 || attempt >= MAX_RATE_RETRIES) return response;
    const wait = await requestedWaitMs(response);
    if (!Number.isFinite(wait) || wait < 0 || wait > MAX_RETRY_AFTER_MS) throw new Error("Unusable wait on a rate limit");
    await delay(Math.max(1, wait), undefined, { signal });
  }
}
