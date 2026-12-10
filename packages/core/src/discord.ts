import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Discord, for being asked and told things: the bot sends the owner a direct message and the owner
 * answers a question with a reaction. Only the one user ID set here is ever written to or listened to.
 */
interface Saved {
  token?: string;
  user?: string;
}

export class DiscordError extends Error {}

const YES = "✅";
const NO = "❌";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

export class Discord {
  private error: string | undefined;

  constructor(
    private home: string,
    private fetchFn: typeof fetch = fetch,
    private pollMs = 4000,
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

  status(): { configured: boolean; user?: string; error?: string } {
    return { configured: this.configured, user: this.load().user, error: this.error };
  }

  private async api<T>(method: string, path: string, body?: unknown, saved = this.load()): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(`https://discord.com/api/v10${path}`, {
        method,
        headers: { authorization: `Bot ${saved.token}`, "content-type": "application/json", "user-agent": "DiscordBot (tether, 1)" },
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
    return (await this.api<{ id: string }>("POST", "/users/@me/channels", { recipient_id: saved.user }, saved)).id;
  }

  /** Saves the settings only once a test message has gone through. An empty token disconnects. */
  async connect(token: string, user: string): Promise<void> {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    if (!token) return writeFileSync(this.file(), "{}", { mode: 0o600 });
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(token)) throw new DiscordError("That does not look like a Discord bot token.");
    if (!/^\d{15,22}$/.test(user)) throw new DiscordError("Your user ID is a long number. Turn on Developer Mode, right-click your name and choose Copy User ID.");
    const saved = { token, user };
    await this.api("POST", `/channels/${await this.channel(saved)}/messages`, { content: "Tether is connected. I will ask you here before unusual commands." }, saved);
    writeFileSync(this.file(), JSON.stringify(saved), { mode: 0o600 });
    this.error = undefined;
  }

  async send(text: string): Promise<void> {
    if (!this.configured) return;
    const channel = await this.channel();
    for (let i = 0; i < Math.min(text.length, 7600); i += 1900) await this.api("POST", `/channels/${channel}/messages`, { content: text.slice(i, i + 1900), allowed_mentions: { parse: [] } });
  }

  /** Asks for a ✅ or ❌. No answer in time, or any trouble reaching Discord, means no. */
  async confirm(question: string, waitMs = 15 * 60_000): Promise<boolean> {
    const saved = this.load();
    if (!saved.token || !saved.user) return false;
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
        if (await chose(NO)) return false;
        if (await chose(YES)) return true;
      }
      return false;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return false;
    }
  }
}
