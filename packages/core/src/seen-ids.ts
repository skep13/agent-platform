import { readFileSync, writeFileSync } from "node:fs";
import { object } from "./connector-kit.js";
import { replaceFile } from "./replace-file.js";

export const KEEP_DAYS = 30;
const KEEP_SECONDS = KEEP_DAYS * 24 * 3600;
export const MAX_SEEN_IDS = 50_000;

export interface WaitingMessage {
  channel: string;
  user: string;
  text: string;
}

type Entry = [id: string, until: number, waiting?: WaitingMessage];

function isMessage(value: unknown): value is WaitingMessage {
  const given = object(value);
  return [given.channel, given.user, given.text].every((part) => typeof part === "string");
}

function isEntry(value: unknown): value is Entry {
  return Array.isArray(value) && typeof value[0] === "string" && Number.isFinite(value[1]) && (value[2] === undefined || isMessage(value[2]));
}

export class SeenIds {
  private readonly until = new Map<string, number>();
  private readonly messages = new Map<string, WaitingMessage>();

  constructor(private readonly file: string) {}

  load(): boolean {
    this.until.clear();
    this.messages.clear();
    try {
      const stored: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(stored) || !stored.every(isEntry)) return false;
      for (const [id, until, waiting] of stored) this.keep(id, until, waiting);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  has(id: string): boolean {
    return this.until.has(id);
  }

  get isFull(): boolean {
    return this.until.size >= MAX_SEEN_IDS;
  }

  get roomFrom(): number {
    let first = Infinity;
    for (const until of this.until.values()) first = Math.min(first, until);
    return first;
  }

  forgetExpired(now: number): void {
    for (const [id, until] of this.until) if (until < now) this.forget(id);
  }

  waiting(): [id: string, message: WaitingMessage][] {
    return [...this.messages];
  }

  add(id: string, now: number, waiting?: WaitingMessage): void {
    this.keep(id, now + KEEP_SECONDS, waiting);
    try {
      this.write();
    } catch (error) {
      this.forget(id);
      throw error;
    }
  }

  stopWaiting(...ids: string[]): void {
    const stopped = [...this.messages].filter(([id]) => ids.includes(id));
    if (!stopped.length) return;
    for (const [id] of stopped) this.messages.delete(id);
    try {
      this.write();
    } catch (error) {
      for (const [id, message] of stopped) this.messages.set(id, message);
      throw error;
    }
  }

  private keep(id: string, until: number, waiting: WaitingMessage | undefined): void {
    this.until.set(id, until);
    if (waiting) this.messages.set(id, waiting);
  }

  private forget(id: string): void {
    this.until.delete(id);
    this.messages.delete(id);
  }

  private write(): void {
    const entries = [...this.until].map(([id, until]): Entry => {
      const message = this.messages.get(id);
      return message ? [id, until, message] : [id, until];
    });
    const unfinished = `${this.file}.tmp`;
    writeFileSync(unfinished, JSON.stringify(entries), { mode: 0o600, flush: true });
    replaceFile(unfinished, this.file);
  }
}
