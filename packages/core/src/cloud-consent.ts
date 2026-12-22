import { isDataLevel, type DataLevel } from "./data-policy.js";
import type { Guard, Job } from "./guard.js";
import type { Model, Registry } from "./registry.js";
import type { Tier } from "./safety.js";

const CLOUD_LEVELS: DataLevel[] = ["no-training", "allow"];
const OWNER_ONLY_TIER: Tier = "publish";

export type Asked = "task" | "chat";

const SENT_AFTER_A_YES: Record<Asked, string[]> = {
  task: ["the request and the answers to it", "its files", "what the worker reads"],
  chat: ["what was said in it (the agent's answers too)", "what the agent reads in files, commands and web pages"],
};

const KEPT_HERE: Record<Asked, string> = {
  task: "The notes of its project stay here.",
  chat: "What the agent looked up in your other chats, notes and scheduled jobs stays here, and so do your notes, but an answer that repeats some of it goes along.",
};

export interface CloudConsent {
  model: string;
  provider: string;
  data: DataLevel;
  sends: string[];
}

export const consentTo = (model: Pick<Model, "id" | "provider" | "data">, what: Asked): CloudConsent => ({ model: model.id, provider: model.provider, data: model.data, sends: SENT_AFTER_A_YES[what] });

const isSameList = (a: unknown, b: string[]): boolean => Array.isArray(a) && a.length === b.length && b.every((item, i) => a[i] === item);

export function readConsent(raw: unknown, what: Asked): CloudConsent | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { model, provider, data, sends } = raw as Record<string, unknown>;
  const isReadable = typeof model === "string" && typeof provider === "string" && isDataLevel(data) && isSameList(sends, SENT_AFTER_A_YES[what]);
  return isReadable ? { model, provider, data, sends: SENT_AFTER_A_YES[what] } : undefined;
}

export const consentCovers = (consent: CloudConsent | undefined, model: Pick<Model, "id" | "provider" | "data">): boolean => consent !== undefined && consent.model === model.id && consent.provider === model.provider && consent.data === model.data;

const CLOUD_TASK_COMMAND = "send this task to ";

export const asksForCloud = (command: string): boolean => command.startsWith(CLOUD_TASK_COMMAND);

const inWords = (items: string[]): string => `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

export function cloudOffer(guard: Guard, registry: Registry, job: Job, pick: (barred: string[]) => Model | undefined, fits: (model: Model) => boolean = () => true): Model | undefined {
  if (job.data !== "local-only") return undefined;
  const models = registry.list();
  const offered = models.filter((m) => m.online && fits(m) && guard.refusedForLevelOnly(m, job));
  for (const level of CLOUD_LEVELS) {
    const found = pick(models.filter((m) => m.data !== level || !offered.includes(m)).map((m) => m.id));
    if (found) return found;
  }
  return undefined;
}

export function cloudQuestion(model: Model, what: Asked): { command: string; reason: string; tier: Tier } {
  return {
    command: what === "task" ? `${CLOUD_TASK_COMMAND}${model.id}` : `send this chat to ${model.id}`,
    reason: `This ${what} is local-only and no local model can take it. A yes sends ${inWords(SENT_AFTER_A_YES[what])} to ${model.id} (marked ${model.data}) until the ${what} ends. ${KEPT_HERE[what]} A no stops it here and nothing is sent.`,
    tier: OWNER_ONLY_TIER,
  };
}

export const moveCommand = (model: string): string => `move this task to ${model}`;

export function moveQuestion(model: Model, move: { task: string; from: string; waitedMinutes: number; data: DataLevel; cost: string }): { command: string; reason: string; tier: Tier } {
  return {
    command: moveCommand(model.id),
    reason: `Task ${move.task} has waited ${move.waitedMinutes} min for ${move.from}, and ${model.id} is free. The task's data level is ${move.data} and ${model.id} is marked ${model.data}: a yes sends it the task, its files and what the worker reads. Likely cost: ${move.cost}. A no, or no answer, leaves the task in its place in the line, and it is not asked again for this model.`,
    tier: OWNER_ONLY_TIER,
  };
}

export const cloudRefused = (explained: string, model: Model): string => `${explained} ${model.id} was not allowed for it.`;
