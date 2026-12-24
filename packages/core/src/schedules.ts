import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { isDataLevel, readProviderRule, type DataLevel, type ProviderRule } from "./data-policy.js";
import { parseJobWeb, WebPolicyError, type JobWeb } from "./web-policy.js";
import { PROJECT_ID } from "./projects.js";

/** Jobs that run by themselves. They are unattended, so they only read: nothing is edited or run. */
export interface Schedule {
  id: string;
  name: string;
  prompt: string;
  /** "daily" at `time`, "weekly" on `day` at `time`, every `minutes`, or "hook": only when its webhook is called. */
  every: "daily" | "weekly" | "minutes" | "hook";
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
  /** Web searching and the sites it may read, without anyone to ask. */
  web?: JobWeb;
  /** Secret part of the webhook address that runs this job. */
  hook?: string;
  data?: DataLevel;
  providers?: ProviderRule;
  project?: string;
  by?: string;
  byToken?: string;
  secrets?: string[];
}

export interface ScheduleCreator {
  by: string;
  byToken?: string;
}

export interface CreatorLookup {
  stampOf: (name: string) => string | undefined;
  granted: (name: string, project: string) => boolean;
}

export type CreatorCheck = (s: Schedule) => string | null;

const CREATOR_TEXT_MAX = 64;
const isCreatorText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= CREATOR_TEXT_MAX;

export function creatorCheck(lookup: CreatorLookup): CreatorCheck {
  return (s) => {
    if (s.by === undefined) return null;
    if (s.byToken === undefined) return `Not run: the job names the token "${s.by}" but not which token, so it cannot be checked.`;
    if (lookup.stampOf(s.by) !== s.byToken) return `Not run: the token "${s.by}" that set up this job no longer exists.`;
    if (s.project !== undefined && !lookup.granted(s.by, s.project)) return `Not run: the token "${s.by}" that set up this job no longer has project "${s.project}".`;
    return null;
  };
}

/** "read" changes nothing; "ask" edits and asks before unusual commands; "full" never asks. */
export type Access = "read" | "ask" | "full";
export const isAccess = (v: unknown): v is Access => v === "read" || v === "ask" || v === "full";

export class ScheduleError extends Error {}

export const MIN_MINUTES = 15;
const MAX_SCHEDULES = 30;
const MAX_JOB_SECRETS = 20;
const SECRET_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

function readSecretNames(given: unknown, access: Access): string[] {
  if (given === undefined) return [];
  if (!Array.isArray(given) || given.length > MAX_JOB_SECRETS || !given.every((name) => typeof name === "string" && SECRET_NAME.test(name))) throw new ScheduleError(`secrets must be a list of up to ${MAX_JOB_SECRETS} names of stored secrets.`);
  if (given.length && access !== "full") throw new ScheduleError("Only a job with full access can use a secret without asking. With other access, leave secrets out.");
  return [...new Set(given as string[])];
}

/** Never, as far as tick() is concerned: ISO strings compare as text. */
const NEVER = "9999-12-31T00:00:00.000Z";
export const HOOK_INPUT_MAX = 8_000;

export function nextRun(s: Pick<Schedule, "every" | "time" | "day" | "minutes">, from: Date): Date {
  if (s.every === "hook") return new Date(NEVER);
  if (s.every === "minutes") return new Date(from.getTime() + (s.minutes ?? MIN_MINUTES) * 60_000);
  const [h, m] = (s.time ?? "09:00").split(":").map(Number);
  const next = new Date(from);
  next.setHours(h!, m!, 0, 0);
  while (next <= from || (s.every === "weekly" && next.getDay() !== s.day)) next.setDate(next.getDate() + 1);
  return next;
}

/** `input` is what a webhook sent, if it was a webhook that started the run. */
export type Run = (s: Schedule, input?: string) => Promise<{ chat: string }>;

export class Scheduler {
  private busy = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private creatorProblem: CreatorCheck = () => null;

  constructor(
    private home: string,
    private run: Run,
    private now: () => Date = () => new Date(),
  ) {}

  useCreatorCheck(check: CreatorCheck): void {
    this.creatorProblem = check;
  }

  creatorRefusal(s: Schedule): string | null {
    return this.creatorProblem(s);
  }

  private file(): string {
    return join(this.home, "schedules.json");
  }

  list(): Schedule[] {
    return readKept<Schedule[]>(this.file(), [], (saved) => Array.isArray(saved) && saved.every((s) => isRecord(s) && typeof (s as Schedule).id === "string" && typeof (s as Schedule).next === "string"));
  }

  private save(all: Schedule[]): void {
    writeKept(this.file(), JSON.stringify(all, null, 2));
  }

  private patch(id: string, change: Partial<Schedule>): void {
    this.save(this.list().map((s) => (s.id === id ? { ...s, ...change } : s)));
  }

  add(given: Record<string, unknown>, knownProvider?: (name: string) => boolean): Schedule {
    const name = typeof given.name === "string" ? given.name.trim().slice(0, 80) : "";
    const prompt = typeof given.prompt === "string" ? given.prompt.trim() : "";
    const every = given.every;
    if (!name || !prompt || prompt.length > 4000) throw new ScheduleError("Give the job a name and say what to do.");
    if (every !== "daily" && every !== "weekly" && every !== "minutes" && every !== "hook") throw new ScheduleError('every must be "daily", "weekly", "minutes" or "hook".');
    if (given.data !== undefined && !isDataLevel(given.data)) throw new ScheduleError('data must be "local-only", "no-training" or "allow".');
    if (given.project !== undefined && (typeof given.project !== "string" || !PROJECT_ID.test(given.project))) throw new ScheduleError("project must be a project id.");
    if (given.by !== undefined && !isCreatorText(given.by)) throw new ScheduleError("by must be a token name.");
    if (given.byToken !== undefined && !isCreatorText(given.byToken)) throw new ScheduleError("byToken must be a token stamp.");
    let providers: ProviderRule | undefined;
    try {
      providers = readProviderRule(given.providers, "providers", knownProvider);
    } catch (e) {
      throw new ScheduleError(e instanceof Error ? e.message : String(e));
    }
    let web: JobWeb | undefined;
    try {
      web = parseJobWeb(given.web);
    } catch (e) {
      throw new ScheduleError(e instanceof WebPolicyError ? e.message : String(e));
    }
    const access = isAccess(given.access) ? given.access : "read";
    const secrets = readSecretNames(given.secrets, access);
    const s: Schedule = { id: randomUUID().slice(0, 8), name, prompt, every, telegram: given.telegram === true, access, next: "", ...(web ? { web } : {}), ...(isDataLevel(given.data) ? { data: given.data } : {}), ...(providers ? { providers } : {}), ...(typeof given.project === "string" ? { project: given.project } : {}), ...(isCreatorText(given.by) ? { by: given.by } : {}), ...(isCreatorText(given.byToken) ? { byToken: given.byToken } : {}), ...(secrets.length ? { secrets } : {}) };
    if (every === "hook") {
      s.hook = randomBytes(24).toString("hex");
    } else if (every === "minutes") {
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

  /** Gives a job a new webhook secret (the old address stops working), or a first one. */
  rotateHook(id: string): Schedule {
    if (!this.list().some((s) => s.id === id)) throw new ScheduleError("No such job.");
    this.patch(id, { hook: randomBytes(24).toString("hex") });
    return this.list().find((s) => s.id === id)!;
  }

  /** The job a webhook address names, if its secret matches. */
  byHook(id: string, secret: string): Schedule | undefined {
    const s = this.list().find((x) => x.id === id);
    if (!s?.hook) return undefined;
    const given = Buffer.from(secret);
    const want = Buffer.from(s.hook);
    return given.length === want.length && timingSafeEqual(given, want) ? s : undefined;
  }

  /** Runs one job now. A job already running is not started twice. */
  async fire(id: string, input?: string): Promise<void> {
    const s = this.list().find((x) => x.id === id);
    if (!s) throw new ScheduleError("No such job.");
    if (this.busy.has(id)) throw new ScheduleError("That job is already running.");
    const refusal = this.creatorProblem(s);
    if (refusal) {
      this.patch(id, { next: nextRun(s, this.now()).toISOString(), last: this.now().toISOString(), lastError: refusal });
      return;
    }
    this.patch(id, { next: nextRun(s, this.now()).toISOString(), last: this.now().toISOString(), lastError: undefined });
    this.busy.add(id);
    try {
      const { chat } = await this.run(s, input === undefined ? undefined : input.slice(0, HOOK_INPUT_MAX));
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
