import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAccess, type Access } from "./schedules.js";

/**
 * Discord, for being asked and told things: the bot sends the owner a direct message and the owner
 * answers a question with a reaction. Only the one user ID set here is ever written to or listened to.
 */
interface Saved {
  token?: string;
  user?: string;
  access?: Access;
}

export interface DiscordStatus {
  access: Access;
  configured: boolean;
  user?: string;
  bot?: string;
  error?: string;
}

interface Incoming {
  id: string;
  content?: string;
  guild_id?: string;
  author?: { id: string; bot?: boolean };
}

type Answer = (text: string) => Promise<string>;

export class DiscordError extends Error {}

const YES = "✅";
const NO = "❌";
export interface ConfirmOptions {
  signal?: AbortSignal;
  answeredBy?: (who: string) => void;
  ownerOnly?: boolean;
}

export const ALREADY_ANSWERED = "Already answered.";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

const byId = (a: Incoming, b: Incoming) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);

export class Discord {
  private error: string | undefined;
  private bot: string | undefined;
  private controller: AbortController | undefined;
  private dm: string | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private home: string,
    private fetchFn: typeof fetch = fetch,
    private pollMs = 4000,
    private answer: Answer = async () => "",
    private retryMs = 10_000,
  ) {}

  private file(): string {
    return join(this.home, "discord.json");
  }

  private load(): Saved {
    if (!existsSync(this.file())) return {};
    try {
      return JSON.parse(readFileSync(this.file(), "utf8")) as Saved;
    } catch {
      return {};
    }
  }

  get configured(): boolean {
    const s = this.load();
    return Boolean(s.token && s.user);
  }

  status(): DiscordStatus {
    const s = this.load();
    return { access: s.access ?? "read", configured: this.configured, user: s.user, bot: this.bot, error: this.error };
  }

  setAccess(access: unknown): DiscordStatus {
    if (!isAccess(access)) throw new DiscordError('access must be "read", "ask" or "full".');
    writeFileSync(this.file(), JSON.stringify({ ...this.load(), access }), { mode: 0o600 });
    return this.status();
  }

  private async api<T>(method: string, path: string, body?: unknown, saved = this.load()): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(`https://discord.com/api/v10${path}`, {
        method,
        headers: { authorization: `Bot ${saved.token}`, "content-type": "application/json", "user-agent": "DiscordBot (annex, 1)" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      }).catch(() => {
        throw new DiscordError("Cannot reach Discord.");
      });
      if (res.status === 429 && attempt < 3) {
        await sleep((((await res.json().catch(() => ({}))) as { retry_after?: number }).retry_after ?? 1) * 1000 + 100);
        continue;
      }
      if (res.status === 204) return undefined as T;
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) throw new DiscordError(res.status === 401 ? "Discord refused the bot token." : res.status === 403 ? "Discord will not let the bot message you. Add the bot to a server you are in and allow direct messages." : (json.message ?? `Discord answered ${res.status}.`));
      return json as T;
    }
  }

  private async channel(saved = this.load()): Promise<string> {
    if (this.dm) return this.dm;
    this.dm = (await this.api<{ id: string }>("POST", "/users/@me/channels", { recipient_id: saved.user }, saved)).id;
    return this.dm;
  }

  /** Saves the settings only once a test message has gone through. An empty token disconnects. */
  async connect(token: string, user: string): Promise<void> {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.stop();
    this.dm = undefined;
    this.bot = undefined;
    if (!token) return writeFileSync(this.file(), "{}", { mode: 0o600 });
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(token)) throw new DiscordError("That does not look like a Discord bot token.");
    if (!/^\d{15,22}$/.test(user)) throw new DiscordError("Your user ID is a long number. Turn on Developer Mode, right-click your name and choose Copy User ID.");
    const saved = { token, user, access: this.load().access };
    await this.api("POST", `/channels/${await this.channel(saved)}/messages`, { content: "Annex is connected. Message me here to talk to the agent, and I will ask you here before unusual commands." }, saved);
    writeFileSync(this.file(), JSON.stringify(saved), { mode: 0o600 });
    this.error = undefined;
    await this.start();
  }

  async send(text: string): Promise<void> {
    if (!this.configured) return;
    const channel = await this.channel();
    for (let i = 0; i < Math.min(text.length, 7600); i += 1900) await this.api("POST", `/channels/${channel}/messages`, { content: text.slice(i, i + 1900), allowed_mentions: { parse: [] } });
  }

  async receive(message: Incoming): Promise<void> {
    const { user } = this.load();
    const text = message.content?.trim();
    if (!user || !text || message.guild_id || message.author?.bot || message.author?.id !== user) return;
    const next = this.queue.then(() => this.reply(text));
    this.queue = next.catch(() => undefined);
    await next;
  }

  private async reply(text: string): Promise<void> {
    const channel = await this.channel();
    await this.api("POST", `/channels/${channel}/typing`).catch(() => undefined);
    const answer = await this.answer(text).catch((e) => `Something went wrong: ${e instanceof Error ? e.message : String(e)}`);
    await this.send(answer || "(no answer)");
  }

  async start(): Promise<void> {
    if (!this.configured || this.controller) return;
    const controller = (this.controller = new AbortController());
    try {
      this.bot = (await this.api<{ username: string }>("GET", "/users/@me")).username;
      this.error = undefined;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
    void this.poll(controller.signal);
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let after: string | undefined;
    while (!signal.aborted) {
      try {
        const channel = await this.channel();
        if (after === undefined) {
          const latest = await this.api<Incoming[]>("GET", `/channels/${channel}/messages?limit=1`);
          after = latest[0]?.id ?? "0";
        }
        const found = (await this.api<Incoming[]>("GET", `/channels/${channel}/messages?limit=50&after=${after}`)).sort(byId);
        if (signal.aborted) break;
        this.error = undefined;
        for (const m of found) {
          after = m.id;
          void this.receive(m).catch((e) => (this.error = e instanceof Error ? e.message : String(e)));
        }
        await sleep(this.pollMs);
      } catch (e) {
        if (signal.aborted) break;
        this.error = e instanceof Error ? e.message : String(e);
        await sleep(this.retryMs);
      }
    }
  }

  stop(): void {
    this.controller?.abort();
    this.controller = undefined;
  }

  /** Asks for a ✅ or ❌. No answer in time, or any trouble reaching Discord, means no. */
  async confirm(question: string, waitMs = 15 * 60_000, options: ConfirmOptions = {}): Promise<boolean> {
    const saved = this.load();
    if (!saved.token || !saved.user) return false;
    const { signal, answeredBy } = options;
    try {
      const channel = await this.channel(saved);
      const sent = await this.api<{ id: string }>("POST", `/channels/${channel}/messages`, { content: `${question.slice(0, 1800)}\n\nReact ${YES} to allow or ${NO} to refuse.`, allowed_mentions: { parse: [] } });
      const reaction = (emoji: string) => `/channels/${channel}/messages/${sent.id}/reactions/${encodeURIComponent(emoji)}`;
      for (const e of [YES, NO]) {
        await this.api("PUT", `${reaction(e)}/@me`);
        await sleep(Math.min(this.pollMs, 400));
      }
      const until = Date.now() + waitMs;
      const chose = async (emoji: string) => (await this.api<{ id: string }[]>("GET", reaction(emoji))).some((u) => u.id === saved.user);
      while (Date.now() < until) {
        await sleep(this.pollMs);
        if (signal?.aborted) {
          await this.api("POST", `/channels/${channel}/messages`, { content: ALREADY_ANSWERED, message_reference: { message_id: sent.id }, allowed_mentions: { parse: [] } });
          return false;
        }
        for (const [emoji, yes] of [[NO, false], [YES, true]] as const) {
          if (!(await chose(emoji))) continue;
          answeredBy?.(saved.user);
          return yes;
        }
      }
      return false;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return false;
    }
  }
}
