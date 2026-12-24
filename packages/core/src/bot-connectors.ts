import type { Connector, ConnectorStatus } from "./connectors.js";
import type { ConfirmOptions, Discord } from "./discord.js";
import type { Telegram } from "./telegram.js";

const SEE_SETTINGS = "The last request failed; the owner can see why in the panel";

interface Bot {
  id: "discord" | "telegram";
  start: () => Promise<void>;
  stop: () => void;
  isReachable: () => boolean;
  hasProblem: () => boolean;
  send: (channel: string, text: string) => Promise<void>;
  confirm: (question: string, waitMs: number | undefined, options: ConfirmOptions) => Promise<boolean>;
}

class BotConnector implements Connector {
  readonly id: string;
  private pending = 0;
  private isStarted = false;

  constructor(private readonly bot: Bot) {
    this.id = bot.id;
  }

  start(signal: AbortSignal): void {
    if (this.isStarted || signal.aborted) return;
    this.isStarted = true;
    signal.addEventListener("abort", () => this.stop(), { once: true });
    void this.bot.start();
  }

  stop(): void {
    this.isStarted = false;
    this.bot.stop();
  }

  status(): ConnectorStatus {
    const state = this.isStarted && this.bot.isReachable() ? "connected" : "stopped";
    return { id: this.id, state, pendingApprovals: this.pending, ...(this.bot.hasProblem() ? { error: SEE_SETTINGS } : {}) };
  }

  send(channel: string, text: string): Promise<void> {
    return this.bot.send(channel, text);
  }

  async confirm(question: string, signal: AbortSignal, waitMs?: number, ownerOnly = false): Promise<{ yes: boolean; who: string }> {
    let who = "";
    this.pending++;
    try {
      const yes = await this.bot.confirm(question, waitMs, { signal, ownerOnly, answeredBy: (name) => { who = name; } });
      return { yes, who };
    } finally {
      this.pending--;
    }
  }
}

export function discordConnector(discord: Discord): Connector {
  return new BotConnector({
    id: "discord",
    start: () => discord.start(),
    stop: () => discord.stop(),
    isReachable: () => discord.configured,
    hasProblem: () => discord.status().error !== undefined,
    send: async (channel, text) => {
      if (channel !== discord.status().user) throw new Error("Invalid Discord user");
      await discord.send(text);
    },
    confirm: (question, waitMs, options) => discord.confirm(question, waitMs, options),
  });
}

export function telegramConnector(telegram: Telegram): Connector {
  return new BotConnector({
    id: "telegram",
    start: () => telegram.start(),
    stop: () => telegram.stop(),
    isReachable: () => telegram.status().configured && telegram.status().allowed.length > 0,
    hasProblem: () => telegram.status().error !== undefined,
    send: async (channel, text) => {
      const chat = telegram.status().allowed.find((paired) => String(paired.id) === channel);
      if (!chat) throw new Error("Invalid Telegram chat");
      await telegram.send(chat.id, text);
    },
    confirm: (question, waitMs, options) => telegram.confirm(question, waitMs, options),
  });
}
