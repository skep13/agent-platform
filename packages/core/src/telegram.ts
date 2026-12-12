import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAccess, type Access } from "./schedules.js";
import { ALREADY_ANSWERED, type ConfirmOptions } from "./discord.js";

const SETTLED_KEPT = 200;
const OWNER_ONLY_ANSWER = "Only the owner's phone can answer this one.";

/**
 * Talking to the agent from Telegram. Only chats the owner has approved with a pairing code are
 * answered, and what they ask is unattended: the agent reads, it does not edit or run commands.
 */
interface Saved {
  token?: string;
  allowed: { id: number; name: string }[];
  access?: Access;
}

export interface TelegramStatus {
  access: Access;
  configured: boolean;
  bot?: string;
  error?: string;
  allowed: { id: number; name: string }[];
  owner?: number;
  waiting: { code: string; name: string }[];
}

export class TelegramError extends Error {}

type Ask = (chatId: number, text: string) => Promise<string>;

export class Telegram {
  private controller: AbortController | undefined;
  private bot: string | undefined;
  private error: string | undefined;
  private waiting = new Map<string, { id: number; name: string }>();
  private questions = new Map<string, { ownerOnly: boolean; answer: (yes: boolean, who: string) => void }>();
  private settled = new Set<string>();
  private queues = new Map<number, Promise<void>>();

  constructor(
    private home: string,
    private ask: Ask,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private file(): string {
    return join(this.home, "telegram.json");
  }

  private load(): Saved {
    if (!existsSync(this.file())) return { allowed: [] };
    try {
      return { allowed: [], ...(JSON.parse(readFileSync(this.file(), "utf8")) as Partial<Saved>) };
    } catch {
      return { allowed: [] };
    }
  }

  private save(s: Saved): void {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    writeFileSync(this.file(), JSON.stringify(s), { mode: 0o600 });
  }

  status(): TelegramStatus {
    const s = this.load();
    return { access: s.access ?? "read", configured: Boolean(s.token), bot: this.bot, error: this.error, allowed: s.allowed, owner: this.ownerChat(s), waiting: [...this.waiting].map(([code, w]) => ({ code, name: w.name })) };
  }

  private async api<T>(method: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const { token } = this.load();
    if (!token) throw new TelegramError("No bot token is set.");
    // The token is part of the address, so errors are rewritten rather than passed on.
    const res = await this.fetchFn(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }).catch(() => {
      throw new TelegramError("Cannot reach Telegram.");
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!json.ok) throw new TelegramError(res.status === 401 ? "Telegram refused the bot token." : (json.description ?? `Telegram answered ${res.status}.`));
    return json.result as T;
  }

  async setToken(token: string): Promise<TelegramStatus> {
    if (token && !/^\d{5,}:[\w-]{30,}$/.test(token)) throw new TelegramError("That does not look like a bot token from @BotFather.");
    this.stop();
    this.waiting.clear();
    this.bot = undefined;
    this.error = undefined;
    const before = this.load();
    this.save(token ? { ...before, token } : { allowed: [] });
    if (token) await this.start();
    return this.status();
  }

  setAccess(access: unknown): TelegramStatus {
    if (!isAccess(access)) throw new TelegramError('access must be "read", "ask" or "full".');
    this.save({ ...this.load(), access });
    return this.status();
  }

  /** Asks the paired phones to allow something. No answer in time, or nobody paired, means no. */
  async confirm(question: string, waitMs = 15 * 60_000, options: ConfirmOptions = {}): Promise<boolean> {
    const saved = this.load();
    if (!saved.allowed.length || !saved.token) return false;
    const owner = this.ownerChat(saved);
    if (options.ownerOnly && owner === undefined) return false;
    const code = String(randomInt(1000, 10_000));
    const answer = new Promise<boolean>((resolve) => {
      const close = (yes: boolean) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", settle);
        this.questions.delete(code);
        resolve(yes);
      };
      const settle = () => {
        this.rememberSettled(code);
        close(false);
      };
      const timer = setTimeout(settle, waitMs);
      timer.unref();
      options.signal?.addEventListener("abort", settle, { once: true });
      this.questions.set(code, {
        ownerOnly: options.ownerOnly === true,
        answer: (yes, who) => {
          options.answeredBy?.(who);
          close(yes);
        },
      });
      if (options.signal?.aborted) settle();
    });
    const asking = `${question}\n\nReply "yes ${code}" or "no ${code}".`;
    if (options.ownerOnly) await this.send(owner!, asking);
    else await this.broadcast(asking);
    return answer;
  }

  private ownerChat(saved: Saved): number | undefined {
    return saved.allowed[0]?.id;
  }

  private rememberSettled(code: string): void {
    this.settled.add(code);
    if (this.settled.size > SETTLED_KEPT) this.settled.delete(this.settled.values().next().value!);
  }

  approve(code: string): TelegramStatus {
    const who = this.waiting.get(code.trim());
    if (!who) throw new TelegramError("No one is waiting with that code.");
    const s = this.load();
    this.save({ ...s, allowed: [...s.allowed.filter((a) => a.id !== who.id), who] });
    this.waiting.delete(code.trim());
    void this.send(who.id, "Paired. Ask me something.").catch(() => undefined);
    return this.status();
  }

  unpair(id: number): TelegramStatus {
    const s = this.load();
    this.save({ ...s, allowed: s.allowed.filter((a) => a.id !== id) });
    return this.status();
  }

  async send(chatId: number, text: string): Promise<void> {
    for (let i = 0; i < Math.min(text.length, 16_000); i += 4000) await this.api("sendMessage", { chat_id: chatId, text: text.slice(i, i + 4000) });
  }

  async broadcast(text: string): Promise<void> {
    for (const a of this.load().allowed) await this.send(a.id, text);
  }

  /** One incoming message: answer it if the chat is paired, otherwise hand out a pairing code. */
  async receive(message: { chat: { id: number; type?: string }; from?: { first_name?: string; username?: string }; text?: string }): Promise<void> {
    const id = message.chat.id;
    if (!message.text || (message.chat.type && message.chat.type !== "private")) return;
    if (!this.load().allowed.some((a) => a.id === id)) {
      let code = [...this.waiting].find(([, w]) => w.id === id)?.[0];
      if (!code) {
        if (this.waiting.size >= 5) return;
        code = String(randomInt(100_000, 1_000_000));
        this.waiting.set(code, { id, name: message.from?.username ?? message.from?.first_name ?? String(id) });
      }
      await this.send(id, `This is a private agent. To pair, enter this code in Annex: ${code}`);
      return;
    }
    const reply = /^\s*(yes|no)\s+(\d{4})\s*$/i.exec(message.text);
    const question = reply && this.questions.get(reply[2]!);
    if (question?.ownerOnly && id !== this.ownerChat(this.load())) {
      await this.send(id, OWNER_ONLY_ANSWER);
      return;
    }
    if (question) {
      question.answer(reply[1]!.toLowerCase() === "yes", this.load().allowed.find((a) => a.id === id)?.name ?? String(id));
      await this.send(id, reply[1]!.toLowerCase() === "yes" ? "Allowed." : "Refused.");
      return;
    }
    if (reply && this.settled.has(reply[2]!)) {
      await this.send(id, ALREADY_ANSWERED);
      return;
    }
    // One message at a time per phone; answers to questions above skip the line.
    const next = (this.queues.get(id) ?? Promise.resolve()).then(() => this.answer(id, message.text!));
    this.queues.set(id, next.catch(() => undefined));
    await next;
  }

  private async answer(id: number, text: string): Promise<void> {
    await this.api("sendChatAction", { chat_id: id, action: "typing" }).catch(() => undefined);
    const answer = await this.ask(id, text).catch((e) => `Something went wrong: ${e instanceof Error ? e.message : String(e)}`);
    await this.send(id, answer || "(no answer)");
  }

  /** Starts listening, if a token is set. */
  async start(): Promise<void> {
    if (!this.load().token || this.controller) return;
    const controller = (this.controller = new AbortController());
    try {
      this.bot = (await this.api<{ username: string }>("getMe", {}, controller.signal)).username;
      this.error = undefined;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
    void this.poll(controller.signal);
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let offset = 0;
    while (!signal.aborted) {
      try {
        const updates = await this.api<{ update_id: number; message?: Parameters<Telegram["receive"]>[0] }[]>("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] }, signal);
        this.error = undefined;
        for (const u of updates) {
          offset = u.update_id + 1;
          // Not awaited: a turn may be waiting for a yes that arrives in a later update.
          if (u.message) void this.receive(u.message).catch((e) => (this.error = e instanceof Error ? e.message : String(e)));
        }
      } catch (e) {
        if (signal.aborted) break;
        this.error = e instanceof Error ? e.message : String(e);
        await new Promise((r) => setTimeout(r, 10_000).unref());
      }
    }
  }

  stop(): void {
    this.controller?.abort();
    this.controller = undefined;
  }
}
