import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Connector, ConnectorMessage, ConnectorStatus } from "./connectors.js";
import type { SlackSettings } from "./slack-config.js";

const API_URL = "https://slack.com/api";
const MAX_TEXT = 16_000;
const MESSAGE_CHUNK = 3000;
const CLIP_MARGIN = 64;
const MAX_PENDING = 100;
const MAX_QUEUE = 100;
const SEEN_LIMIT = 2000;
const REQUEST_TIMEOUT = 20_000;
const MAX_BACKOFF = 60_000;
const APPROVAL_TIMEOUT = 10 * 60_000;
const MAX_RATE_RETRIES = 3;
const MAX_RETRY_AFTER_SECONDS = 3600;
const STABLE_CONNECTION_MS = 60_000;
const LIVENESS_WINDOW_MS = 3 * 60_000;
const APP_TOKEN_PREFIX = "xapp-";
const BOT_TOKEN_PREFIX = "xoxb-";
const TRUNCATED_RESULT = "\n[Truncated, see task timeline]";
const API_FAILURE = "Slack API request failed";

type Answer = { yes: boolean; who: string };
type RecordValue = Record<string, unknown>;
type Receive = (message: ConnectorMessage) => Promise<string>;
interface Options {
  apiUrl?: string;
  reconnectMs?: number;
  livenessMs?: number;
  env?: NodeJS.ProcessEnv;
}

function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

class TokenError extends Error {}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function splitText(text: string, size: number): string[] {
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

function escapeControlCharacters(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plainSection(text: string): RecordValue {
  return { type: "section", text: { type: "plain_text", text } };
}

function describeOutcome(answer: Answer): string {
  if (answer.yes) return `Allowed once by ${answer.who}`;
  if (answer.who) return `Denied by ${answer.who}`;
  return "Closed without a Slack answer. See the task timeline for the decision.";
}

export class SlackConnector implements Connector {
  readonly id = "slack";
  private controller: AbortController | undefined;
  private socket: WebSocket | undefined;
  private state: ConnectorStatus["state"] = "stopped";
  private error: string | undefined;
  private readonly pending = new Map<string, { channel: string; finish: (answer: Answer) => void }>();
  private readonly seen = new Set<string>();
  private readonly queues = new Map<string, Promise<void>>();
  private queued = 0;
  private readonly apiUrl: string;
  private lastFrameAt = 0;

  constructor(private readonly settings: SlackSettings, private readonly receive: Receive, private readonly options: Options = {}) {
    this.apiUrl = options.apiUrl ?? API_URL;
    if (this.apiUrl !== API_URL && !/^http:\/\/127\.0\.0\.1:\d+$/.test(this.apiUrl)) throw new Error("Slack test API must use loopback");
  }

  status(): ConnectorStatus {
    return { id: this.id, state: this.isLinkStale() ? "connecting" : this.state, pendingApprovals: this.pending.size, ...(this.error ? { error: this.error } : {}) };
  }

  private livenessMs(): number {
    return this.options.livenessMs ?? LIVENESS_WINDOW_MS;
  }

  private isLinkStale(): boolean {
    return this.state === "connected" && Date.now() - this.lastFrameAt > this.livenessMs() + REQUEST_TIMEOUT;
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
    this.socket?.close();
    this.socket = undefined;
    for (const pending of [...this.pending.values()]) pending.finish({ yes: false, who: "" });
    this.state = "stopped";
    this.error = undefined;
  }

  private signal(): AbortSignal {
    if (!this.controller || this.controller.signal.aborted) throw new Error("Slack connector is stopped");
    return this.controller.signal;
  }

  private async api(method: string, body: RecordValue, signal = this.signal()): Promise<RecordValue> {
    const env = this.options.env ?? process.env;
    const isAppCall = method === "apps.connections.open";
    const variable = isAppCall ? this.settings.appTokenEnv : this.settings.botTokenEnv;
    const token = env[variable];
    if (!token) {
      this.error = "Slack token environment variable is missing";
      throw new TokenError(this.error);
    }
    if (!token.startsWith(isAppCall ? APP_TOKEN_PREFIX : BOT_TOKEN_PREFIX)) {
      this.error = `Environment variable ${variable} does not hold the expected kind of Slack token`;
      throw new TokenError(this.error);
    }
    try {
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const response = await fetch(`${this.apiUrl}/${method}`, {
          method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]),
        });
        if (response.status === 429 && attempt < MAX_RATE_RETRIES) {
          const seconds = Number(response.headers.get("retry-after") ?? "1");
          await response.body?.cancel();
          if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_RETRY_AFTER_SECONDS) throw new Error(API_FAILURE);
          await delay(Math.max(1, seconds * 1000), undefined, { signal });
          continue;
        }
        const json = object(await response.json());
        if (!response.ok || json.ok !== true) throw new Error(API_FAILURE);
        this.error = undefined;
        return json;
      }
    } catch {
      this.error = API_FAILURE;
      throw new Error(API_FAILURE);
    }
  }

  private async listen(signal: AbortSignal): Promise<void> {
    let backoff = this.options.reconnectMs ?? 1000;
    while (!signal.aborted) {
      this.state = "connecting";
      const since = Date.now();
      try {
        const opened = await this.api("apps.connections.open", {}, signal);
        if (signal.aborted) break;
        const url = new URL(String(opened.url));
        const local = this.apiUrl !== API_URL && url.protocol === "ws:" && url.hostname === "127.0.0.1";
        if (!local && (url.protocol !== "wss:" || !url.hostname.endsWith(".slack.com"))) throw new Error("Invalid Slack socket address");
        await this.connect(url.href, signal);
      } catch (error) {
        if (!signal.aborted) {
          this.state = "error";
          this.error = error instanceof TokenError ? error.message : "Slack connection failed";
        }
      }
      if (signal.aborted) break;
      if (Date.now() - since > STABLE_CONNECTION_MS) backoff = this.options.reconnectMs ?? 1000;
      await delay(backoff, undefined, { signal }).catch(() => undefined);
      backoff = Math.min(backoff * 2, MAX_BACKOFF);
    }
  }

  private connect(url: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      const timer = setTimeout(() => { socket.close(); finish(true); }, REQUEST_TIMEOUT);
      const abort = () => { socket.close(); finish(false); };
      let finished = false;
      let watchdog: NodeJS.Timeout | undefined;
      const noteFrame = () => {
        this.lastFrameAt = Date.now();
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { socket.close(); finish(false); }, this.livenessMs());
      };
      const finish = (failed: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(watchdog);
        signal.removeEventListener("abort", abort);
        if (this.socket === socket) this.socket = undefined;
        if (!signal.aborted) this.state = "connecting";
        failed ? reject(new Error("Slack socket failed")) : resolve();
      };
      signal.addEventListener("abort", abort, { once: true });
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        if (signal.aborted) return abort();
        noteFrame();
        this.state = "connected";
        this.error = undefined;
      });
      socket.addEventListener("error", () => { socket.close(); finish(true); }, { once: true });
      socket.addEventListener("close", () => finish(false), { once: true });
      socket.addEventListener("message", (message) => {
        if (signal.aborted || finished) return;
        noteFrame();
        if (typeof message.data !== "string") return;
        try {
          const envelope = object(JSON.parse(message.data));
          if (typeof envelope.envelope_id === "string") socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
          if (envelope.type === "disconnect") { socket.close(); return; }
          this.envelope(envelope, signal);
        } catch {
          this.error = "Slack payload could not be processed";
        }
      });
    });
  }

  private envelope(envelope: RecordValue, signal: AbortSignal): void {
    const payload = object(envelope.payload);
    if (envelope.type === "interactive") {
      this.answerApproval(payload);
      return;
    }
    const event = object(payload.event);
    if (envelope.type !== "events_api" || payload.team_id !== this.settings.teamId || event.type !== "message" || event.bot_id || event.subtype || !this.settings.ownerIds.includes(String(event.user))) return;
    if (typeof event.channel !== "string" || typeof event.text !== "string" || !event.text.trim() || event.text.length > MAX_TEXT) return;
    if (event.channel_type !== "im" && (event.channel !== this.settings.channelId || !["channel", "group"].includes(String(event.channel_type)))) return;
    if (typeof payload.event_id !== "string" || this.seen.has(payload.event_id)) return;
    this.seen.add(payload.event_id);
    if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value!);
    if (this.queued >= MAX_QUEUE) { this.error = "Slack message queue is full"; return; }
    const message: ConnectorMessage = { connector: this.id, channel: event.channel, user: String(event.user), text: event.text };
    const key = JSON.stringify([message.channel, message.user]);
    this.queued++;
    const next = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      if (signal.aborted) return;
      const answer = await this.receive(message);
      if (!signal.aborted) await this.send(message.channel, answer || "(no answer)");
    }).catch(() => { this.error = "Slack message handling failed"; }).finally(() => {
      this.queued--;
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    this.queues.set(key, next);
  }

  private answerApproval(payload: RecordValue): void {
    if (payload.type !== "block_actions" || object(payload.team).id !== this.settings.teamId || !this.settings.ownerIds.includes(String(object(payload.user).id))) return;
    if (!Array.isArray(payload.actions) || payload.actions.length !== 1) return;
    const action = object(payload.actions[0]);
    if (action.type !== "button" || !["connector_allow", "connector_deny"].includes(String(action.action_id)) || typeof action.value !== "string") return;
    const pending = this.pending.get(action.value);
    if (!pending || object(payload.channel).id !== pending.channel) return;
    pending.finish({ yes: action.action_id === "connector_allow", who: String(object(payload.user).id) });
  }

  private post(channel: string, text: string, blocks?: unknown[], signal?: AbortSignal): Promise<RecordValue> {
    return this.api("chat.postMessage", { channel, text: escapeControlCharacters(text), mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false, ...(blocks ? { blocks } : {}) }, signal);
  }

  private async showOutcome(channel: string, posted: Promise<RecordValue>, sections: RecordValue[], answer: Answer): Promise<void> {
    const ts = (await posted.catch(() => ({} as RecordValue))).ts;
    if (typeof ts !== "string" || !this.controller) return;
    const outcome = describeOutcome(answer);
    try {
      await this.api("chat.update", { channel, ts, text: escapeControlCharacters(outcome), blocks: [...sections, plainSection(outcome)] });
    } catch {
      if (this.controller) this.error = "Slack approval message could not be updated";
    }
  }

  async send(channel: string, text: string): Promise<void> {
    if (!/^[DCG][A-Z0-9]+$/.test(channel)) throw new Error("Invalid Slack channel");
    const clipped = text.length > MAX_TEXT ? `${splitText(text.slice(0, MAX_TEXT + CLIP_MARGIN), MAX_TEXT - TRUNCATED_RESULT.length)[0]}${TRUNCATED_RESULT}` : text;
    for (const chunk of splitText(clipped, MESSAGE_CHUNK)) await this.post(channel, chunk);
  }

  async confirm(question: string, signal: AbortSignal, waitMs = APPROVAL_TIMEOUT): Promise<Answer> {
    if (!question.trim() || question.length > MAX_TEXT || signal.aborted || this.status().state !== "connected" || this.pending.size >= MAX_PENDING) return { yes: false, who: "" };
    const lifetime = AbortSignal.any([signal, this.signal(), AbortSignal.timeout(waitMs)]);
    try {
      const channel = this.settings.channelId ?? object((await this.api("conversations.open", { users: this.settings.ownerIds[0] }, lifetime)).channel).id;
      if (typeof channel !== "string" || lifetime.aborted || this.pending.size >= MAX_PENDING) return { yes: false, who: "" };
      const id = randomUUID();
      const answer = new Promise<Answer>((resolve) => {
        const finish = (value: Answer) => {
          if (!this.pending.delete(id)) return;
          lifetime.removeEventListener("abort", abort);
          resolve(value);
        };
        const abort = () => finish({ yes: false, who: "" });
        this.pending.set(id, { channel, finish });
        lifetime.addEventListener("abort", abort, { once: true });
        if (lifetime.aborted) abort();
      });
      const sections = splitText(question, MESSAGE_CHUNK).map(plainSection);
      const blocks = [
        ...sections,
        { type: "actions", elements: [["connector_allow", "Allow once"], ["connector_deny", "Deny"]].map(([action_id, label]) => ({ type: "button", action_id, text: { type: "plain_text", text: label }, value: id })) },
      ];
      const posted = this.post(channel, question, blocks, lifetime);
      posted.catch(() => this.pending.get(id)?.finish({ yes: false, who: "" }));
      void answer.then((value) => this.showOutcome(channel, posted, sections, value));
      return answer;
    } catch {
      return { yes: false, who: "" };
    }
  }
}
