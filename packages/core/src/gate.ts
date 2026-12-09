export class StoppedError extends Error {
  constructor() {
    super("Stopped");
    this.name = "StoppedError";
  }
}

export class ModelGate {
  private active = new Map<string, number>();
  private waiting = new Set<() => void>();

  constructor(private limit: number) {}

  private count(id: string): number {
    return this.active.get(id) ?? 0;
  }

  private hasRoom(id: string): boolean {
    return this.count(id) < this.limit;
  }

  private fullIds(): string[] {
    return [...this.active.keys()].filter((id) => !this.hasRoom(id));
  }

  private take(id: string): () => void {
    this.active.set(id, this.count(id) + 1);
    return () => {
      this.active.set(id, this.count(id) - 1);
      const wake = [...this.waiting];
      this.waiting.clear();
      wake.forEach((resolve) => resolve());
    };
  }

  private nextRelease(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        this.waiting.delete(wake);
        reject(new StoppedError());
      };
      this.waiting.add(wake);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async run<T>(id: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    for (;;) {
      if (signal.aborted) throw new StoppedError();
      if (this.hasRoom(id)) break;
      await this.nextRelease(signal);
    }
    const release = this.take(id);
    try {
      return await work();
    } finally {
      release();
    }
  }

  async runOnBest<M extends { id: string }, T>(
    choose: (fullIds: string[]) => M | undefined,
    signal: AbortSignal,
    work: (model: M) => Promise<T>,
  ): Promise<T> {
    for (;;) {
      if (signal.aborted) throw new StoppedError();
      const model = choose(this.fullIds());
      if (model) {
        const release = this.take(model.id);
        try {
          return await work(model);
        } finally {
          release();
        }
      }
      await this.nextRelease(signal);
    }
  }
}
