export type AlertChannel = { name: string; send: (text: string) => Promise<void> };

export interface AlertEntry {
  at: string;
  source: string;
  text: string;
  sent: string[];
  failed: string[];
}

const KEPT = 200;
const MAX_TEXT = 2_000;

export class Alerts {
  private entries: AlertEntry[] = [];

  constructor(
    private readonly channels: () => AlertChannel[],
    private readonly now: () => Date = () => new Date(),
  ) {}

  recent(): AlertEntry[] {
    return [...this.entries];
  }

  async raise(source: string, text: string): Promise<AlertEntry> {
    const entry: AlertEntry = { at: this.now().toISOString(), source, text: text.slice(0, MAX_TEXT), sent: [], failed: [] };
    this.entries.push(entry);
    if (this.entries.length > KEPT) this.entries.splice(0, this.entries.length - KEPT);
    await this.deliver(entry);
    return entry;
  }

  protected async deliver(entry: AlertEntry): Promise<void> {
    for (const channel of this.channels()) {
      try {
        await channel.send(`${entry.source}: ${entry.text}`);
        entry.sent.push(channel.name);
      } catch (e) {
        entry.failed.push(`${channel.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
