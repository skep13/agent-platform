import { StoppedError } from "./gate.js";

export type Priority = "low" | "normal" | "high";

export const PRIORITIES: Priority[] = ["low", "normal", "high"];

export interface QueueSettings {
  perModel: number;
  models: Record<string, number>;
}

export const DEFAULT_QUEUE: QueueSettings = { perModel: 2, models: {} };

export const SLOT_LIMITS = { min: 1, max: 64 };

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
  release?: () => void;
  wake: () => void;
}

const RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
const DURATIONS_KEPT = 20;
const MS_PER_SECOND = 1000;

export class JobQueue {
  private running = new Map<string, Set<string>>();
  private waiting: Waiter[] = [];
  private durations = new Map<string, number[]>();
  private order = 0;

  constructor(private readonly settings: QueueSettings) {}

  limitOf(slot: string): number {
    return this.settings.models[slot] ?? this.settings.perModel;
  }

  async take(id: string, slot: string, priority: Priority, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) throw new StoppedError();
    if (this.hasRoom(slot) && !this.waiting.some((w) => w.slot === slot)) return this.occupy(id, slot);
    const waiter = await new Promise<Waiter>((resolve, reject) => {
      const entry: Waiter = {
        id,
        slot,
        priority,
        order: this.order++,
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
      this.waiting.sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.order - b.order);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return waiter.release!;
  }

  recordDuration(slot: string, ms: number): void {
    if (!(ms >= 0)) return;
    const kept = [...(this.durations.get(slot) ?? []), ms].slice(-DURATIONS_KEPT);
    this.durations.set(slot, kept);
  }

  placeOf(id: string): QueuePlace | null {
    const waiter = this.waiting.find((w) => w.id === id);
    if (!waiter) return null;
    const position = this.waiting.filter((w) => w.slot === waiter.slot).indexOf(waiter) + 1;
    return { model: waiter.slot, priority: waiter.priority, position, estimatedWaitSeconds: this.estimate(waiter.slot, position) };
  }

  snapshot(): QueueSnapshot {
    const slots = new Set([...this.running.keys(), ...this.waiting.map((w) => w.slot)]);
    return {
      slots: [...slots].sort().map((model) => ({ model, limit: this.limitOf(model), running: [...(this.running.get(model) ?? [])] })),
      waiting: this.waiting.map((w) => ({ id: w.id, ...this.placeOf(w.id)! })),
    };
  }

  private estimate(slot: string, position: number): number | null {
    const kept = this.durations.get(slot);
    if (!kept?.length) return null;
    const average = kept.reduce((sum, ms) => sum + ms, 0) / kept.length;
    const rounds = Math.ceil(position / this.limitOf(slot));
    return Math.round((rounds * average) / MS_PER_SECOND);
  }

  private hasRoom(slot: string): boolean {
    return (this.running.get(slot)?.size ?? 0) < this.limitOf(slot);
  }

  private occupy(id: string, slot: string): () => void {
    const ids = this.running.get(slot) ?? new Set<string>();
    ids.add(id);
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
      const next = this.waiting.find((w) => w.slot === slot);
      if (!next) return;
      this.waiting = this.waiting.filter((w) => w !== next);
      next.release = this.occupy(next.id, slot);
      next.wake();
    }
  }
}
