import type { DataLevel } from "./data-policy.js";
import type { Guard, Job } from "./guard.js";
import type { Model, Registry } from "./registry.js";
import type { Tier } from "./safety.js";

const CLOUD_LEVELS: DataLevel[] = ["no-training", "allow"];
const OWNER_ONLY_TIER: Tier = "publish";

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

export function cloudQuestion(model: Model, what: "task" | "chat"): { command: string; reason: string; tier: Tier } {
  const included = what === "task" ? "its files and what the worker reads" : "what was said in it and what the agent reads";
  return {
    command: `send this ${what} to ${model.id}`,
    reason: `This ${what} is local-only and no local model can take it. A yes sends it, with ${included}, to ${model.id} (marked ${model.data}) until the ${what} ends. A no stops it here and nothing is sent.`,
    tier: OWNER_ONLY_TIER,
  };
}

export const cloudRefused = (explained: string, model: Model): string => `${explained} ${model.id} was not allowed for it.`;
