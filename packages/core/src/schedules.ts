import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Jobs that run by themselves. They are unattended, so they only read: nothing is edited or run. */
export interface Schedule {
  id: string;
  name: string;
  prompt: string;
  /** "daily" at `time`, "weekly" on `day` at `time`, or every `minutes`. */
  every: "daily" | "weekly" | "minutes";
  time?: string;
  /** 0 Sunday to 6 Saturday. */
  day?: number;
  minutes?: number;
  /** Also send the answer to the paired Telegram chats. */
  telegram: boolean;
  access?: Access;
  next: string;
  last?: string;
  lastChat?: string;
  lastError?: string;
}

/** "read" changes nothing; "ask" edits and asks before unusual commands; "full" never asks. */
export type Access = "read" | "ask" | "full";
export const isAccess = (v: unknown): v is Access => v === "read" || v === "ask" || v === "full";

export class ScheduleError extends Error {}

export const MIN_MINUTES = 15;
const MAX_SCHEDULES = 30;

export function nextRun(s: Pick<Schedule, "every" | "time" | "day" | "minutes">, from: Date): Date {
  if (s.every === "minutes") return new Date(from.getTime() + (s.minutes ?? MIN_MINUTES) * 60_000);
  const [h, m] = (s.time ?? "09:00").split(":").map(Number);
  const next = new Date(from);
  next.setHours(h!, m!, 0, 0);
  while (next <= from || (s.every === "weekly" && next.getDay() !== s.day)) next.setDate(next.getDate() + 1);
  return next;
}

export type Run = (s: Schedule) => Promise<{ chat: string }>;

export class Scheduler {
  private busy = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private home: string,
    private run: Run,
    private now: () => Date = () => new Date(),
  ) {}

  private file(): string {
    return join(this.home, "schedules.json");
  }

  list(): Schedule[] {
    if (!existsSync(this.file())) return [];
    try {
      return JSON.parse(readFileSync(this.file(), "utf8")) as Schedule[];
    } catch {
      return [];
    }
  }

  private save(all: Schedule[]): void {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    writeFileSync(this.file(), JSON.stringify(all, null, 2), { mode: 0o600 });
  }

  private patch(id: string, change: Partial<Schedule>): void {
    this.save(this.list().map((s) => (s.id === id ? { ...s, ...change } : s)));
  }

  add(given: Record<string, unknown>): Schedule {
    const name = typeof given.name === "string" ? given.name.trim().slice(0, 80) : "";
    const prompt = typeof given.prompt === "string" ? given.prompt.trim() : "";
    const every = given.every;
    if (!name || !prompt || prompt.length > 4000) throw new ScheduleError("Give the job a name and say what to do.");
    if (every !== "daily" && every !== "weekly" && every !== "minutes") throw new ScheduleError('every must be "daily", "weekly" or "minutes".');
    const s: Schedule = { id: randomUUID().slice(0, 8), name, prompt, every, telegram: given.telegram === true, access: isAccess(given.access) ? given.access : "read", next: "" };
    if (every === "minutes") {
      if (typeof given.minutes !== "number" || !Number.isInteger(given.minutes) || given.minutes < MIN_MINUTES || given.minutes > 10_080) throw new ScheduleError(`Choose a number of minutes from ${MIN_MINUTES} to 10080.`);
      s.minutes = given.minutes;
    } else {
      if (typeof given.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(given.time)) throw new ScheduleError("Give a time like 09:00.");
      s.time = given.time;
      if (every === "weekly") {
        if (typeof given.day !== "number" || !Number.isInteger(given.day) || given.day < 0 || given.day > 6) throw new ScheduleError("Choose a day of the week.");
        s.day = given.day;
      }
    }
    const all = this.list();
    if (all.length >= MAX_SCHEDULES) throw new ScheduleError(`There is a limit of ${MAX_SCHEDULES} scheduled jobs.`);
    s.next = nextRun(s, this.now()).toISOString();
    this.save([...all, s]);
    return s;
  }

  remove(id: string): void {
    const all = this.list();
    if (!all.some((s) => s.id === id)) throw new ScheduleError("No such job.");
    this.save(all.filter((s) => s.id !== id));
  }

  /** Runs one job now. A job already running is not started twice. */
  async fire(id: string): Promise<void> {
    const s = this.list().find((x) => x.id === id);
    if (!s) throw new ScheduleError("No such job.");
    if (this.busy.has(id)) throw new ScheduleError("That job is already running.");
    this.busy.add(id);
    this.patch(id, { next: nextRun(s, this.now()).toISOString(), last: this.now().toISOString(), lastError: undefined });
    try {
      const { chat } = await this.run(s);
      this.patch(id, { lastChat: chat });
    } catch (e) {
      this.patch(id, { lastError: e instanceof Error ? e.message : String(e) });
    } finally {
      this.busy.delete(id);
    }
  }

  /** Starts whatever is due. A job missed while the machine was off runs once, not once per missed time. */
  tick(): Promise<void>[] {
    const now = this.now().toISOString();
    return this.list()
      .filter((s) => s.next <= now && !this.busy.has(s.id))
      .map((s) => this.fire(s.id));
  }

  start(): void {
    this.timer = setInterval(() => void Promise.all(this.tick()).catch(() => undefined), 30_000);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
