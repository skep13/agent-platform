import type { Model } from "./registry.js";
import { ANY_MODEL, type QueueSnapshot } from "./queue.js";
import type { Task } from "./tasks.js";

export type BottleneckKind = "backlog" | "offline" | "limit" | "approvals";

export interface Bottleneck {
  kind: BottleneckKind;
  model: string | null;
  text: string;
}

export interface BottleneckInput {
  queue: QueueSnapshot;
  models: Pick<Model, "id" | "online" | "usage">[];
  awaiting: Pick<Task, "id" | "updatedAt">[];
  now: Date;
}

export const BACKLOG_WAITING = 3;
export const BACKLOG_WAIT_SECONDS = 15 * 60;
export const APPROVAL_STALE_MS = 2 * 60 * 60_000;
const SECONDS_PER_MINUTE = 60;
const MS_PER_HOUR = 60 * 60_000;

function waitingByModel(queue: QueueSnapshot): Map<string, { count: number; longest: number | null }> {
  const byModel = new Map<string, { count: number; longest: number | null }>();
  for (const w of queue.waiting) {
    const seen = byModel.get(w.model) ?? { count: 0, longest: null };
    seen.count++;
    if (w.estimatedWaitSeconds !== null) seen.longest = Math.max(seen.longest ?? 0, w.estimatedWaitSeconds);
    byModel.set(w.model, seen);
  }
  return byModel;
}

function queueBottlenecks(input: BottleneckInput): Bottleneck[] {
  const found: Bottleneck[] = [];
  for (const [model, { count, longest }] of waitingByModel(input.queue)) {
    const known = input.models.find((m) => m.id === model);
    const tasks = `${count} ${count === 1 ? "task waits" : "tasks wait"}`;
    if (model !== ANY_MODEL && known && !known.online) {
      found.push({ kind: "offline", model, text: `${tasks} for ${model}, which is not answering.` });
      continue;
    }
    if (count < BACKLOG_WAITING && (longest ?? 0) < BACKLOG_WAIT_SECONDS) continue;
    const limit = input.queue.slots.find((s) => s.model === model)?.limit;
    const wait = longest === null ? "" : `, the last in about ${Math.ceil(longest / SECONDS_PER_MINUTE)} min`;
    const slots = limit === undefined ? "" : ` It runs ${limit} at a time (queue.models in config.yaml).`;
    found.push({ kind: "backlog", model, text: `${model} is the bottleneck: ${tasks}${wait}.${slots}` });
  }
  return found;
}

function limitBottlenecks(models: BottleneckInput["models"]): Bottleneck[] {
  return models
    .filter((m) => m.usage?.enabled && !m.usage.available && m.usage.reason)
    .map((m) => ({ kind: "limit" as const, model: m.id, text: `${m.id} cannot take work: ${m.usage!.reason}${m.usage!.resetsAt ? ` (until ${m.usage!.resetsAt})` : ""}.` }));
}

function approvalBottleneck(input: BottleneckInput): Bottleneck[] {
  const stale = input.awaiting.filter((t) => input.now.getTime() - Date.parse(t.updatedAt) >= APPROVAL_STALE_MS);
  if (!stale.length) return [];
  const oldest = Math.min(...stale.map((t) => Date.parse(t.updatedAt)));
  const hours = Math.floor((input.now.getTime() - oldest) / MS_PER_HOUR);
  return [{ kind: "approvals", model: null, text: `${stale.length} ${stale.length === 1 ? "task has" : "tasks have"} waited over ${APPROVAL_STALE_MS / MS_PER_HOUR} hours for your approval (the oldest ${hours} h). See annex list.` }];
}

export function findBottlenecks(input: BottleneckInput): Bottleneck[] {
  return [...queueBottlenecks(input), ...limitBottlenecks(input.models), ...approvalBottleneck(input)];
}
