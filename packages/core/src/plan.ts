import { SKILLS, type Skill } from "./config.js";

export interface PlannedSubtask {
  id: string;
  title: string;
  instructions: string;
  dependsOn: string[];
  skill: Skill | null;
}

export interface Plan {
  split: boolean;
  reason: string;
  subtasks: PlannedSubtask[];
}

export type PlanResult = { ok: true; plan: Plan } | { ok: false; error: string };

export interface PlanLimits {
  maxSubtasks: number;
}

export const MAX_PLAN_CHARS = 20_000;
export const MAX_JSON_DEPTH = 4;
export const MAX_DEPENDENCY_CHAIN = 3;
export const MIN_SUBTASKS = 2;
const MAX_TITLE_CHARS = 120;
const MAX_INSTRUCTIONS_CHARS = 4000;
const MAX_REASON_CHARS = 300;
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const FENCE = "```";
const FENCE_TAG = "json";

class PlanError extends Error {}

export function planSystemPrompt({ maxSubtasks }: PlanLimits): string {
  return `You lead a team of AI workers. Your job now is to decide whether a request should be split into sub-tasks that different workers do at the same time.
Split only when the request has clearly separate parts. Do not split a simple question or a single step of work.
Reply with JSON only.
No split: {"split": false, "reason": "..."}
Split: {"split": true, "reason": "...", "subtasks": [{"id": "a", "title": "...", "instructions": "...", "dependsOn": [], "skill": "answer"}]}
Rules:
- ${MIN_SUBTASKS} to ${maxSubtasks} sub-tasks.
- id is a short lowercase word, unique in the plan.
- title is under ${MAX_TITLE_CHARS} characters.
- instructions are complete on their own: the worker sees only them, the overall request and the results of the sub-tasks listed in dependsOn.
- dependsOn lists ids that must finish first. Leave it empty when the sub-task is independent. Chains are at most ${MAX_DEPENDENCY_CHAIN} sub-tasks long.
- skill is optional: one of ${SKILLS.join(", ")}.
- Sub-tasks cannot have sub-tasks of their own.
- reason is under 30 words.`;
}

function exceedsNesting(text: string, limit: number): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{" || char === "[") {
      if (++depth > limit) return true;
    } else if (char === "}" || char === "]") {
      depth--;
    }
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new PlanError(`${name} must be a non-empty string`);
  const text = value.trim();
  if (text.length > max) throw new PlanError(`${name} is longer than ${max} characters`);
  return text;
}

export const oneLine = (text: string) => text.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();

function readTitle(value: unknown, name: string): string {
  const title = typeof value === "string" ? Array.from(oneLine(value)).slice(0, MAX_TITLE_CHARS).join("").trimEnd() : "";
  if (!title) throw new PlanError(`${name} must be a non-empty string`);
  return title;
}

function readSkill(value: unknown, name: string): Skill | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !SKILLS.includes(value.trim().toLowerCase() as Skill)) {
    throw new PlanError(`${name}.skill must be one of ${SKILLS.join(", ")}`);
  }
  return value.trim().toLowerCase() as Skill;
}

function readDependsOn(value: unknown, name: string, limits: PlanLimits): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > limits.maxSubtasks || !value.every((v) => typeof v === "string")) {
    throw new PlanError(`${name}.dependsOn must be a list of at most ${limits.maxSubtasks} ids`);
  }
  return [...new Set(value.map((v: string) => v.trim().toLowerCase()))];
}

function readSubtask(value: unknown, index: number, limits: PlanLimits): PlannedSubtask {
  const name = `subtasks[${index}]`;
  if (!isRecord(value)) throw new PlanError(`${name} must be an object`);
  const id = typeof value.id === "string" ? value.id.trim().toLowerCase() : "";
  if (!ID_PATTERN.test(id)) throw new PlanError(`${name}.id must be 1 to 32 letters, digits, "-" or "_"`);
  return {
    id,
    title: readTitle(value.title, `${name}.title`),
    instructions: requireText(value.instructions, `${name}.instructions`, MAX_INSTRUCTIONS_CHARS),
    dependsOn: readDependsOn(value.dependsOn, name, limits),
    skill: readSkill(value.skill, name),
  };
}

function checkDependencies(subtasks: PlannedSubtask[]): void {
  const byId = new Map<string, PlannedSubtask>();
  for (const s of subtasks) {
    if (byId.has(s.id)) throw new PlanError(`sub-task id "${s.id}" is used twice`);
    byId.set(s.id, s);
  }
  for (const s of subtasks) {
    for (const dep of s.dependsOn) {
      if (dep === s.id) throw new PlanError(`sub-task "${s.id}" depends on itself`);
      if (!byId.has(dep)) throw new PlanError(`sub-task "${s.id}" depends on unknown sub-task "${dep}"`);
    }
  }
  const chain = new Map<string, number>();
  const visiting = new Set<string>();
  const chainLength = (id: string): number => {
    const known = chain.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) throw new PlanError(`the dependencies contain a cycle through "${id}"`);
    visiting.add(id);
    const length = 1 + Math.max(0, ...byId.get(id)!.dependsOn.map(chainLength));
    visiting.delete(id);
    chain.set(id, length);
    return length;
  };
  for (const s of subtasks) {
    if (chainLength(s.id) > MAX_DEPENDENCY_CHAIN) {
      throw new PlanError(`dependency chain through "${s.id}" is longer than ${MAX_DEPENDENCY_CHAIN}`);
    }
  }
}

function stripFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.length >= 2 * FENCE.length && trimmed.startsWith(FENCE) && trimmed.endsWith(FENCE);
  if (!fenced) return trimmed;
  const inner = trimmed.slice(FENCE.length, trimmed.length - FENCE.length);
  const hasTag = inner.slice(0, FENCE_TAG.length).toLowerCase() === FENCE_TAG;
  return (hasTag ? inner.slice(FENCE_TAG.length) : inner).trim();
}

function readPlan(text: string, limits: PlanLimits): Plan {
  if (text.length > MAX_PLAN_CHARS) throw new PlanError(`reply is too long (over ${MAX_PLAN_CHARS} characters)`);
  const body = stripFence(text);
  if (!body) throw new PlanError("reply is empty, expected a JSON object");
  if (exceedsNesting(body, MAX_JSON_DEPTH)) throw new PlanError(`JSON is nested too deeply (over ${MAX_JSON_DEPTH} levels)`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PlanError("reply is not exactly one JSON object");
  }
  if (!isRecord(parsed)) throw new PlanError("reply must be a JSON object");
  if (typeof parsed.split !== "boolean") throw new PlanError("split must be true or false");
  const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, MAX_REASON_CHARS) : "";
  if (!parsed.split) return { split: false, reason, subtasks: [] };
  if (!Array.isArray(parsed.subtasks)) throw new PlanError("subtasks must be a list");
  if (parsed.subtasks.length < MIN_SUBTASKS) throw new PlanError(`a split needs at least ${MIN_SUBTASKS} sub-tasks`);
  if (parsed.subtasks.length > limits.maxSubtasks) throw new PlanError(`a split may have at most ${limits.maxSubtasks} sub-tasks`);
  const subtasks = parsed.subtasks.map((s, i) => readSubtask(s, i, limits));
  checkDependencies(subtasks);
  return { split: true, reason, subtasks };
}

export function parsePlan(text: string, limits: PlanLimits): PlanResult {
  try {
    return { ok: true, plan: readPlan(text, limits) };
  } catch (e) {
    if (e instanceof PlanError) return { ok: false, error: e.message };
    throw e;
  }
}
