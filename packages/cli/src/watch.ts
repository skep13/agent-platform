import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import type { Task, TaskEvent, TaskStatus } from "./types.js";

const SETTLED: TaskStatus[] = ["awaiting_approval", "done", "approved", "rejected", "stopped", "failed"];
const CLOSING_EVENTS: TaskEvent["type"][] = ["done", "failed", "stopped", "approved", "rejected"];

export const isSettled = (status: TaskStatus) => SETTLED.includes(status);

export async function watchTask(client: Client, id: string, show: (event: TaskEvent) => void): Promise<Task> {
  const controller = new AbortController();
  try {
    const stream = await client.openEvents(controller.signal);
    const task = await client.task(id);
    const seen = new Set<string>();
    const showOnce = (event: TaskEvent) => {
      const key = JSON.stringify(event);
      if (seen.has(key)) return;
      seen.add(key);
      show(event);
    };
    task.events.forEach(showOnce);
    if (isSettled(task.status)) return task;
    for await (const message of stream) {
      if (message.taskId !== task.id) continue;
      showOnce(message.event);
      if (!CLOSING_EVENTS.includes(message.event.type)) continue;
      const current = await client.task(id);
      if (isSettled(current.status)) return current;
    }
    throw new RequestError(`The server at ${client.server} closed the event stream before the task settled`);
  } finally {
    controller.abort();
  }
}
