import { renameSync } from "node:fs";

const HELD_BY_ANOTHER_PROGRAM = new Set<string | undefined>(["EPERM", "EACCES", "EBUSY"]);
const WAITS_MS = [10, 20, 40, 80, 160, 320, 640];

function pauseSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, ms);
}

export function replaceFile(finished: string, target: string): void {
  const waits = process.platform === "win32" ? [...WAITS_MS] : [];
  for (;;) {
    try {
      renameSync(finished, target);
      return;
    } catch (error) {
      const wait = HELD_BY_ANOTHER_PROGRAM.has((error as NodeJS.ErrnoException).code) ? waits.shift() : undefined;
      if (wait === undefined) throw error;
      pauseSync(wait);
    }
  }
}
