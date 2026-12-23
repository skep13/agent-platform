import type { DataLevel } from "./data-policy.js";

export type Role = "router" | "worker" | "overseer";
export type Skill = "answer" | "code" | "research" | "ops";

export const ROLES: Role[] = ["router", "worker", "overseer"];
export const SKILLS: Skill[] = ["answer", "code", "research", "ops"];

export type ProviderKind = "openai" | "anthropic" | "google" | "bedrock" | "vertex" | "foundry";

export const PROVIDER_KINDS: ProviderKind[] = ["openai", "anthropic", "google", "bedrock", "vertex", "foundry"];

export interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface ProviderConfig {
  id: string;
  kind?: ProviderKind;
  baseUrl: string;
  /** Name of the environment variable holding the API key, if any. */
  apiKeyEnv?: string;
  /** A file holding the API key (one line). Used when no environment variable is named. */
  apiKeyFile?: string;
  /** Only register these model names from the provider. */
  include?: string[];
  data?: DataLevel;
  price?: Price;
  vision?: boolean;
  region?: string;
  profile?: string;
  project?: string;
  resource?: string;
}

export interface ModelSettings {
  roles?: Role[];
  skills?: Skill[];
  score?: number;
  /** Per-skill scores; override score for that skill. */
  scores?: Partial<Record<Skill, number>>;
  data?: DataLevel;
  price?: Price;
  vision?: boolean;
}

export interface SubscriptionUsage {
  enabled: boolean;
  available: boolean;
  hour: number;
  day: number;
  runsPerHour: number;
  runsPerDay: number;
  maxRunTimeMs: number;
  resetsAt: string | null;
  reason: string | null;
}
