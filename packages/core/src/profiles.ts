import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderConfig } from "./config.js";
import { knownContext } from "./context-size.js";

/** What the harness should assume about a model family. Wrong guesses cost quality, not safety. */
export interface ModelProfile {
  /** Context size in tokens; older turns are summarised before it fills. */
  contextTokens: number;
  temperature: number;
}

const BUILT_IN: { match: RegExp; profile: ModelProfile }[] = [
  { match: /claude|opus|sonnet|haiku/i, profile: { contextTokens: 180_000, temperature: 0.2 } },
  { match: /gpt-?5|gpt-?4|\bo[1-9]\b|chatgpt/i, profile: { contextTokens: 110_000, temperature: 0.2 } },
  { match: /gemini/i, profile: { contextTokens: 200_000, temperature: 0.2 } },
  { match: /qwen/i, profile: { contextTokens: 28_000, temperature: 0.3 } },
  { match: /gemma/i, profile: { contextTokens: 14_000, temperature: 0.3 } },
  { match: /llama.?3\.[12]|llama.?3\.3/i, profile: { contextTokens: 28_000, temperature: 0.3 } },
  { match: /mistral|mixtral|devstral/i, profile: { contextTokens: 28_000, temperature: 0.3 } },
  { match: /deepseek/i, profile: { contextTokens: 56_000, temperature: 0.3 } },
];

export const DEFAULT_PROFILE: ModelProfile = { contextTokens: 12_000, temperature: 0.3 };

/** The owner's overrides: ~/.annex/profiles.json maps a name pattern (a regular expression) to settings. */
function overrides(file: string): { match: RegExp; profile: Partial<ModelProfile> }[] {
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, Partial<ModelProfile>>;
    return Object.entries(raw).map(([pattern, profile]) => ({ match: new RegExp(pattern, "i"), profile }));
  } catch {
    return [];
  }
}

/** `seen`: how much the model's own server says it holds, which beats a guess from its name but not the owner's setting. */
export function profileFor(model: string, file = join(homedir(), ".annex", "profiles.json"), seen?: number): ModelProfile {
  const base = BUILT_IN.find((b) => b.match.test(model))?.profile ?? DEFAULT_PROFILE;
  const custom = overrides(file).find((o) => o.match.test(model))?.profile ?? {};
  return { ...base, ...(seen === undefined ? {} : { contextTokens: seen }), ...custom };
}

export const profileOf = (provider: Pick<ProviderConfig, "id" | "baseUrl"> | undefined, model: string): ModelProfile => profileFor(model, undefined, knownContext(provider, model));
