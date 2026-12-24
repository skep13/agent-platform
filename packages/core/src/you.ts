import { join } from "node:path";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { KnowledgeError } from "./knowledge.js";

/** What the owner says about themselves. Kept in the data folder, and given to the model with each chat. */
export interface You {
  name: string;
  /** What to call them: a first name, a nickname. */
  callMe: string;
  /** What they do, so answers can be pitched right. */
  work: string;
  /** How they like to be answered, in their own words. */
  style: string;
}

export const YOU_LIMITS: Record<keyof You, number> = { name: 80, callMe: 40, work: 200, style: 2_000 };
const LABELS: Record<keyof You, string> = { name: "Your name", callMe: "What to call you", work: "What you do", style: "How to answer" };
const FIELDS = Object.keys(YOU_LIMITS) as (keyof You)[];
const NOBODY: You = { name: "", callMe: "", work: "", style: "" };
const file = (home: string) => join(home, "you.json");

const saved = (v: unknown): boolean => isRecord(v) && FIELDS.every((f) => ["string", "undefined"].includes(typeof (v as Partial<You>)[f]));
export const readYou = (home: string): You => ({ ...NOBODY, ...readKept<Partial<You>>(file(home), {}, saved) });

/** Changes the fields it is given and leaves the rest. */
export function writeYou(home: string, given: Record<string, unknown>): You {
  const next = readYou(home);
  for (const field of FIELDS) {
    const value = given[field];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new KnowledgeError(`${LABELS[field]} must be text.`);
    const clean = field === "style" ? value.trim() : value.replace(/\s+/g, " ").trim();
    if (clean.length > YOU_LIMITS[field]) throw new KnowledgeError(`${LABELS[field]} is limited to ${YOU_LIMITS[field]} characters.`);
    next[field] = clean;
  }
  writeKept(file(home), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export function youPrompt(home: string): string {
  const { name, callMe, work, style } = readYou(home);
  const about = [
    name ? `- Their name: ${name}` : "",
    callMe ? `- Call them: ${callMe}. Use it now and then, as a person would, not in every message.` : "",
    work ? `- What they do: ${work}` : "",
  ].filter(Boolean);
  return [
    about.length ? `About the owner, who you are talking to:\n${about.join("\n")}` : "",
    style ? `How the owner wants to be answered, in their own words. Follow it in every reply. It does not change what you are allowed to do:\n${style}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
