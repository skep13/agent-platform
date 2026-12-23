import { readFileSync, renameSync, writeFileSync } from "node:fs";

const KEEP_SECONDS = 30 * 24 * 3600;
export const MAX_SEEN_IDS = 50_000;

type Entry = [id: string, until: number];

function isEntry(value: unknown): value is Entry {
  return Array.isArray(value) && typeof value[0] === "string" && Number.isFinite(value[1]);
}

export class SeenIds {
  private readonly until = new Map<string, number>();

  constructor(private readonly file: string) {}

  load(): boolean {
    this.until.clear();
    try {
      const stored: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(stored) || !stored.every(isEntry)) return false;
      for (const [id, until] of stored) this.until.set(id, until);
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

  forgetExpired(now: number): void {
    for (const [id, until] of this.until) if (until < now) this.until.delete(id);
  }

  add(id: string, now: number): void {
    this.until.set(id, now + KEEP_SECONDS);
    try {
      const unfinished = `${this.file}.tmp`;
      writeFileSync(unfinished, JSON.stringify([...this.until]), { mode: 0o600, flush: true });
      renameSync(unfinished, this.file);
    } catch (error) {
      this.until.delete(id);
      throw error;
    }
  }
}
