export interface AlertContext {
  entries: AlertEntry[];
  digest: boolean;
}

export type AlertChannel = { name: string; send: (text: string, context?: AlertContext) => Promise<void | "skipped"> };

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
const MAX_FAILURES_KEPT = 5;

function digestOf(held: AlertEntry[], dropped: number): string {
  const lines = held.slice(0, DIGEST_LINES).map((e) => `- ${e.source}: ${e.text}`);
  const more = held.length > DIGEST_LINES ? [`and ${held.length - DIGEST_LINES} more: annex alerts lists them`] : [];
  const lost = dropped ? [`${dropped} older ${dropped === 1 ? "alert was" : "alerts were"} dropped to keep the last ${KEPT}.`] : [];
  return [`During quiet hours (${held.length + dropped}):`, ...lines, ...more, ...lost].join("\n");
}

export class Alerts {
  private entries: AlertEntry[] = [];
  private held: AlertEntry[] = [];
  private droppedHeld = 0;
  private sendingHeld = false;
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
      this.dropOldestHeld();
      return entry;
    }
    await this.deliver([entry], `${entry.source}: ${entry.text}`, false);
    return entry;
  }

  async sendHeld(): Promise<void> {
    if (this.quiet() || this.sendingHeld || (!this.held.length && !this.droppedHeld)) return;
    this.sendingHeld = true;
    const held = this.held;
    const dropped = this.droppedHeld;
    this.held = [];
    this.droppedHeld = 0;
    try {
      const sent = await this.deliver(held, digestOf(held, dropped), true);
      if (sent || !this.channels().length) {
        for (const entry of held) entry.held = false;
        return;
      }
      this.held = [...held, ...this.held];
      this.droppedHeld += dropped;
      this.dropOldestHeld();
    } finally {
      this.sendingHeld = false;
    }
  }

  private dropOldestHeld(): void {
    const over = this.held.length - KEPT;
    if (over <= 0) return;
    for (const entry of this.held.splice(0, over)) entry.held = false;
    this.droppedHeld += over;
  }

  startSendingHeld(): void {
    this.timer = setInterval(() => void this.sendHeld(), FLUSH_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private async deliver(entries: AlertEntry[], text: string, digest: boolean): Promise<boolean> {
    let anySent = false;
    for (const channel of this.channels()) {
      try {
        const outcome = await channel.send(text, { entries, digest });
        anySent = true;
        if (outcome === "skipped") continue;
        for (const entry of entries) entry.sent.push(channel.name);
      } catch (e) {
        for (const entry of entries) {
          entry.failed.push(`${channel.name}: ${e instanceof Error ? e.message : String(e)}`);
          if (entry.failed.length > MAX_FAILURES_KEPT) entry.failed.splice(0, entry.failed.length - MAX_FAILURES_KEPT);
        }
      }
    }
    return anySent;
  }
}
