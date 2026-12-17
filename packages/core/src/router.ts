import { SKILLS, type Skill } from "./config.js";
import type { ChatFn } from "./llm.js";
import type { Model, Registry } from "./registry.js";

export interface Route {
  skill: Skill;
  reason: string;
  /** The router model used, or null when the keyword fallback decided. */
  by: string | null;
}

const KEYWORDS: [Skill, RegExp][] = [
  ["code", /\b(code|bug|function|refactor|repo|pull request|PR|commit|compile|test|typescript|python|script|api|regex)\b/i],
  ["ops", /\b(server|service|deploy|ci|uptime|disk|logs?|dns|domain|docker|container|restart|health|backup)\b/i],
  ["research", /\b(research|compare|sources?|find out|investigate|summari[sz]e|report|docs?|documentation|papers?)\b/i],
];

/** Picks a skill from keywords. Used when no router model is available. */
export function keywordRoute(prompt: string): Route {
  for (const [skill, re] of KEYWORDS) {
    if (re.test(prompt)) return { skill, reason: `matched "${prompt.match(re)?.[0]}"`, by: null };
  }
  return { skill: "answer", reason: "no keywords matched", by: null };
}

const SYSTEM = `You route requests for a team of AI agents.
Reply with JSON only: {"skill": "...", "reason": "..."}.
skill is one of:
- "answer": a question that needs a direct reply
- "code": writing, fixing or reviewing code, repos, pull requests
- "research": finding out, comparing, writing reports or documentation
- "ops": servers, services, CI, deployments, domains, health checks
reason is under 15 words.`;

/** Reads the router model's reply. Returns null if it isn't usable. */
export function parseRoute(text: string): Omit<Route, "by"> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const obj = JSON.parse(match[0]) as { skill?: string; reason?: string };
    const skill = obj.skill?.toLowerCase() as Skill | undefined;
    if (!skill || !SKILLS.includes(skill)) return null;
    return { skill, reason: (obj.reason ?? "").slice(0, 200) };
  } catch {
    return null;
  }
}

/** Routes a prompt with the router model, falling back to keywords. */
export async function route(prompt: string, registry: Registry, chat: ChatFn, signal?: AbortSignal, exclude: string[] = []): Promise<Route> {
  const model: Model | undefined = registry.pick("router", undefined, exclude);
  const provider = model && registry.provider(model.provider);
  if (!model || !provider) return keywordRoute(prompt);
  try {
    const reply = await chat({
      provider,
      model: model.name,
      messages: [
        { role: "system", content: SYSTEM },
        // Framed as data so small models classify it instead of doing it.
        { role: "user", content: `Request to route:\n"""\n${prompt.slice(0, 4000)}\n"""` },
      ],
      json: true,
      temperature: 0,
      maxTokens: 200,
      timeoutMs: 30_000,
      signal,
    });
    const parsed = parseRoute(reply);
    if (parsed) return { ...parsed, by: model.id };
    return { ...keywordRoute(prompt), reason: "router reply unreadable; used keywords" };
  } catch (e) {
    return { ...keywordRoute(prompt), reason: `router failed (${(e as Error).message.slice(0, 80)}); used keywords` };
  }
}
