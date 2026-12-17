import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { SKILLS, type Skill } from "./config.js";

export const EVAL_VERSION = "v1";

export type Grader =
  | { kind: "exact"; answer: string }
  | { kind: "normalized"; answer: string }
  | { kind: "numeric"; answer: number; tolerance: number }
  | { kind: "json"; value: unknown }
  | { kind: "regex"; pattern: string; example: string }
  | { kind: "facts"; facts: string[] };

export interface EvalTask {
  id: string;
  skill: Skill;
  prompt: string;
  grader: Grader;
}

export const evalTasks: EvalTask[] = SKILLS.flatMap((skill) => JSON.parse(readFileSync(new URL(`./eval-data/${EVAL_VERSION}/${skill}.json`, import.meta.url), "utf8")) as EvalTask[]);

const normalized = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MAX_REPLY_CHARS = 32_768;
const FENCED = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/;
const BACKTICKED = /^`([^`\n]+)`$/;

function unwrap(reply: string): string {
  const text = reply.trim();
  const inner = FENCED.exec(text)?.[1] ?? BACKTICKED.exec(text)?.[1];
  return inner === undefined ? text : inner.trim();
}

const withoutFullStop = (text: string) => text.replace(/\.$/, "");

export function grade(reply: string, grader: Grader): boolean {
  if (reply.length > MAX_REPLY_CHARS) return false;
  const text = unwrap(reply);
  switch (grader.kind) {
    case "exact": return text === grader.answer;
    case "normalized": return normalized(withoutFullStop(text)) === normalized(grader.answer);
    case "numeric": return text !== "" && Number.isFinite(Number(text)) && Math.abs(Number(text) - grader.answer) <= grader.tolerance;
    case "regex": return new RegExp(grader.pattern, "u").test(text);
    case "facts": return grader.facts.every((fact) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(normalized(fact))}(?:$|[^\\p{L}\\p{N}])`, "u").test(normalized(text)));
    case "json":
      try {
        return isDeepStrictEqual(JSON.parse(text), grader.value);
      } catch {
        return false;
      }
  }
}
