import { StoppedError } from "./gate.js";

export type Priority = "low" | "normal" | "high";

export const PRIORITIES: Priority[] = ["low", "normal", "high"];

export interface QueueSettings {
  perModel: number;
  models: Record<string, number>;
  agingMinutes: number;
  overflow?: OverflowSettings;
}

export interface OverflowSettings {
  afterMinutes: number;
  models: string[];
}

export const DEFAULT_QUEUE: QueueSettings = { perModel: 2, models: {}, agingMinutes: 30 };

export const SLOT_LIMITS = { min: 1, max: 64 };

export const AGING_LIMITS = { min: 0, max: 24 * 60 };

export const OVERFLOW_LIMITS = { min: 1, max: 24 * 60 };

export const ANY_MODEL = "any";

export interface QueuePlace {
  model: string;
  priority: Priority;
  position: number;
  estimatedWaitSeconds: number | null;
}

export interface QueueSnapshot {
  slots: { model: string; limit: number; running: string[] }[];
  waiting: ({ id: string } & QueuePlace)[];
}

interface Waiter {
  id: string;
  slot: string;
  priority: Priority;
  order: number;
  since: number;
  ages: boolean;
  release?: () => void;
  wake: () => void;
}

interface Clock {
  startedAt: number;
  pausedMs: number;
  pausedAt: number | null;
}

export interface TakenSlot {
  slot: string;
  release: () => void;
  movedFrom?: string;
  waitedSeconds?: number;
}

const OVERFLOW_CHECK_MS = 10_000;
const RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
const DURATIONS_KEPT = 20;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;

export class JobQueue {
  private running = new Map<string, Map<string, Clock>>();
  private waiting: Waiter[] = [];
  private durations = new Map<string, number[]>();
  private order = 0;

  constructor(
    private readonly settings: QueueSettings,
    private readonly now: () => number = Date.now,
  ) {}

  limitOf(slot: string): number {
    return this.settings.models[slot] ?? this.settings.perModel;
  }

  async take(id: string, slot: string, priority: Priority, signal: AbortSignal, { ages = true }: { ages?: boolean } = {}): Promise<() => void> {
    if (signal.aborted) throw new StoppedError();
    if (this.canStartNow(slot)) return this.occupy(id, slot);
    const waiter = await new Promise<Waiter>((resolve, reject) => {
      const entry: Waiter = {
        id,
        slot,
        priority,
        order: this.order++,
        since: this.now(),
        ages,
        wake: () => {
          signal.removeEventListener("abort", onAbort);
          resolve(entry);
        },
      };
      const onAbort = () => {
        this.waiting = this.waiting.filter((w) => w !== entry);
        reject(new StoppedError());
      };
      this.waiting.push(entry);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return waiter.release!;
  }

  get overflowModels(): string[] {
    return this.settings.overflow?.models ?? [];
  }

  canStartNow(slot: string): boolean {
    return this.hasRoom(slot) && !this.waiting.some((w) => w.slot === slot);
  }

  async takeOrMove(id: string, slot: string, priority: Priority, signal: AbortSignal, nextModel: (waitedMs: number, waiting: AbortSignal) => Promise<string | undefined>): Promise<TakenSlot> {
    const overflow = this.settings.overflow;
    if (!overflow || this.canStartNow(slot)) return { slot, release: await this.take(id, slot, priority, signal) };
    const startedWaiting = this.now();
    const afterMs = overflow.afterMinutes * MS_PER_MINUTE;
    const leaving = new AbortController();
    const waiting = new AbortController();
    let moved: TakenSlot | undefined;
    let problem: unknown;
    let isLooking = false;
    const look = async () => {
      const waitedMs = this.now() - startedWaiting;
      if (isLooking || waitedMs < afterMs) return;
      isLooking = true;
      try {
        const target = await nextModel(waitedMs, waiting.signal);
        if (target === undefined || waiting.signal.aborted || signal.aborted || !this.canStartNow(target)) return;
        moved = { slot: target, release: this.occupy(id, target), movedFrom: slot, waitedSeconds: Math.round((this.now() - startedWaiting) / MS_PER_SECOND) };
        leaving.abort();
      } catch (e) {
        problem = e;
        leaving.abort();
      } finally {
        isLooking = false;
      }
    };
    const timer = setInterval(() => void look(), Math.min(afterMs, OVERFLOW_CHECK_MS));
    try {
      const release = await this.take(id, slot, priority, AbortSignal.any([signal, leaving.signal]));
      moved?.release();
      return { slot, release };
    } catch (e) {
      if (moved && !signal.aborted) return moved;
      moved?.release();
      throw signal.aborted ? e : (problem ?? e);
    } finally {
      clearInterval(timer);
      waiting.abort();
    }
  }

  recordDuration(slot: string, ms: number): void {
    if (!(ms >= 0)) return;
    const kept = [...(this.durations.get(slot) ?? []), ms].slice(-DURATIONS_KEPT);
    this.durations.set(slot, kept);
  }

  pause(id: string): () => void {
    const clock = this.clockOf(id);
    if (!clock || clock.pausedAt !== null) return () => undefined;
    clock.pausedAt = this.now();
    return () => {
      if (clock.pausedAt === null) return;
      clock.pausedMs += this.now() - clock.pausedAt;
      clock.pausedAt = null;
    };
  }

  activeMs(id: string): number | null {
    const clock = this.clockOf(id);
    if (!clock) return null;
    const now = this.now();
    return now - clock.startedAt - clock.pausedMs - (clock.pausedAt === null ? 0 : now - clock.pausedAt);
  }

  placeOf(id: string): QueuePlace | null {
    const waiter = this.waiting.find((w) => w.id === id);
    if (!waiter) return null;
    const position = this.inLine(waiter.slot).indexOf(waiter) + 1;
    return { model: waiter.slot, priority: waiter.priority, position, estimatedWaitSeconds: this.estimate(waiter.slot, position) };
  }

  snapshot(): QueueSnapshot {
    const slots = [...new Set([...this.running.keys(), ...this.waiting.map((w) => w.slot)])].sort();
    return {
      slots: slots.map((model) => ({ model, limit: this.limitOf(model), running: [...(this.running.get(model)?.keys() ?? [])] })),
      waiting: slots.flatMap((slot) => this.inLine(slot)).map((w) => ({ id: w.id, ...this.placeOf(w.id)! })),
    };
  }

  private clockOf(id: string): Clock | undefined {
    for (const clocks of this.running.values()) {
      const clock = clocks.get(id);
      if (clock) return clock;
    }
    return undefined;
  }

  private rankOf(waiter: Waiter, now: number): number {
    const agingMs = this.settings.agingMinutes * MS_PER_MINUTE;
    const raised = waiter.ages && agingMs > 0 ? Math.floor((now - waiter.since) / agingMs) : 0;
    return Math.max(RANK.high, RANK[waiter.priority] - raised);
  }

  private inLine(slot: string): Waiter[] {
    const now = this.now();
    return this.waiting.filter((w) => w.slot === slot).sort((a, b) => this.rankOf(a, now) - this.rankOf(b, now) || a.order - b.order);
  }

  private estimate(slot: string, position: number): number | null {
    const kept = this.durations.get(slot);
    if (!kept?.length) return null;
    const average = kept.reduce((sum, ms) => sum + ms, 0) / kept.length;
    const running = [...(this.running.get(slot)?.keys() ?? [])].map((id) => Math.max(0, average - (this.activeMs(id) ?? 0)));
    const freeAt = [...running, ...Array<number>(Math.max(0, this.limitOf(slot) - running.length)).fill(0)];
    for (let ahead = 1; ; ahead++) {
      freeAt.sort((a, b) => a - b);
      const next = freeAt.shift()!;
      if (ahead === position) return Math.round(next / MS_PER_SECOND);
      freeAt.push(next + average);
    }
  }

  private hasRoom(slot: string): boolean {
    return (this.running.get(slot)?.size ?? 0) < this.limitOf(slot);
  }

  private occupy(id: string, slot: string): () => void {
    const ids = this.running.get(slot) ?? new Map<string, Clock>();
    ids.set(id, { startedAt: this.now(), pausedMs: 0, pausedAt: null });
    this.running.set(slot, ids);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      ids.delete(id);
      if (!ids.size) this.running.delete(slot);
      this.pump(slot);
    };
  }

  private pump(slot: string): void {
    while (this.hasRoom(slot)) {
      const next = this.inLine(slot)[0];
      if (!next) return;
      this.waiting = this.waiting.filter((w) => w !== next);
      next.release = this.occupy(next.id, slot);
      next.wake();
    }
  }
}
