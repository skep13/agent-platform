export type AlertChannel = { name: string; send: (text: string) => Promise<void> };

export interface AlertEntry {
  at: string;
  source: string;
  text: string;
  sent: string[];
  failed: string[];
  held?: boolean;
}

const KEPT = 200;
const MAX_TEXT = 2_000;
const DIGEST_LINES = 20;
const FLUSH_MS = 60_000;

export class Alerts {
  private entries: AlertEntry[] = [];
  private held: AlertEntry[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly channels: () => AlertChannel[],
    private readonly now: () => Date = () => new Date(),
    private readonly quiet: () => boolean = () => false,
  ) {}

  channelNames(): string[] {
    return this.channels().map((c) => c.name);
  }

  heldCount(): number {
    return this.held.length;
  }

  recent(): AlertEntry[] {
    return [...this.entries];
  }

  async raise(source: string, text: string): Promise<AlertEntry> {
    const entry: AlertEntry = { at: this.now().toISOString(), source, text: text.slice(0, MAX_TEXT), sent: [], failed: [] };
    this.entries.push(entry);
    if (this.entries.length > KEPT) this.entries.splice(0, this.entries.length - KEPT);
    if (this.quiet()) {
      entry.held = true;
      this.held.push(entry);
      if (this.held.length > KEPT) this.held.splice(0, this.held.length - KEPT);
      return entry;
    }
    await this.deliver([entry], `${entry.source}: ${entry.text}`);
    return entry;
  }

  async sendHeld(): Promise<void> {
    if (this.quiet() || !this.held.length) return;
    const held = this.held;
    this.held = [];
    const lines = held.slice(0, DIGEST_LINES).map((e) => `- ${e.source}: ${e.text}`);
    const more = held.length > DIGEST_LINES ? [`and ${held.length - DIGEST_LINES} more: annex alerts lists them`] : [];
    for (const entry of held) entry.held = false;
    await this.deliver(held, [`During quiet hours (${held.length}):`, ...lines, ...more].join("\n"));
  }

  startSendingHeld(): void {
    this.timer = setInterval(() => void this.sendHeld(), FLUSH_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private async deliver(entries: AlertEntry[], text: string): Promise<void> {
    for (const channel of this.channels()) {
      try {
        await channel.send(text);
        for (const entry of entries) entry.sent.push(channel.name);
      } catch (e) {
        for (const entry of entries) entry.failed.push(`${channel.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
