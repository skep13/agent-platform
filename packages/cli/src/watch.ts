import type { Client } from "./client.js";
import { RequestError, StreamLostError } from "./errors.js";
import type { Task, TaskEvent, TaskStatus } from "./types.js";

const SETTLED: TaskStatus[] = ["awaiting_approval", "done", "approved", "rejected", "stopped", "failed"];
const CLOSING_EVENTS: TaskEvent["type"][] = ["done", "failed", "stopped", "approved", "rejected"];
const RECONNECT_DELAY_MS = 1000;
const RECONNECT_ATTEMPTS = 4;
const BACKOFF_FACTOR = 2;

export const reconnectDelays = (baseMs: number): number[] =>
  Array.from({ length: RECONNECT_ATTEMPTS }, (_, i) => baseMs * BACKOFF_FACTOR ** i);

export interface WatchOptions {
  idleSeconds?: number;
  reconnectDelayMs?: number;
}

export const isSettled = (status: TaskStatus) => SETTLED.includes(status);

const pause = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

export async function watchTask(client: Client, id: string, show: (event: TaskEvent) => void, options: WatchOptions = {}): Promise<Task> {
  const { idleSeconds, reconnectDelayMs = RECONNECT_DELAY_MS } = options;
  const delays = reconnectDelays(reconnectDelayMs);
  const seen = new Set<string>();
  const showOnce = (event: TaskEvent) => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return;
    seen.add(key);
    show(event);
  };
  let lost!: RequestError;
  for (let reconnects = 0; reconnects <= delays.length; reconnects++) {
    if (reconnects > 0) await pause(delays[reconnects - 1]!);
    const controller = new AbortController();
    try {
      const stream = await client.openEvents(controller.signal, idleSeconds);
      const task = await client.task(id);
      task.events.forEach(showOnce);
      if (isSettled(task.status)) return task;
      for await (const message of stream) {
        if (message.taskId !== task.id) continue;
        showOnce(message.event);
        if (!CLOSING_EVENTS.includes(message.event.type)) continue;
        const current = await client.task(id);
        if (isSettled(current.status)) return current;
      }
      lost = new StreamLostError(`The server at ${client.server} closed the event stream before the task settled`);
    } catch (e) {
      if (!(e instanceof RequestError) || !(e instanceof StreamLostError || reconnects > 0)) throw e;
      lost = e;
    } finally {
      controller.abort();
    }
  }
  throw lost;
}
