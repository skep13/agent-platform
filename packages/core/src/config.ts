import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

export type Role = "router" | "worker" | "overseer";
export type Skill = "answer" | "code" | "research" | "ops";

export const ROLES: Role[] = ["router", "worker", "overseer"];
export const SKILLS: Skill[] = ["answer", "code", "research", "ops"];

export interface ProviderConfig {
  id: string;
  /** Base URL of an OpenAI-compatible API, ending in /v1. */
  baseUrl: string;
  /** Name of the environment variable holding the API key, if any. */
  apiKeyEnv?: string;
  /** Only register these model names from the provider. */
  include?: string[];
}

export interface ModelSettings {
  roles?: Role[];
  skills?: Skill[];
  score?: number;
  /** Per-skill scores; override score for that skill. */
  scores?: Partial<Record<Skill, number>>;
}

export interface Config {
  brand: { name: string };
  server: { host: string; port: number; allowedHosts: string[] };
  dataDir: string;
  providers: ProviderConfig[];
  /** Keyed "provider/model". */
  models: Record<string, ModelSettings>;
  /** Pins: slot role -> "provider/model". */
  slots: Partial<Record<Role, string>>;
}

export const DEFAULT_CONFIG: Config = {
  brand: { name: "agent-platform" },
  server: { host: "127.0.0.1", port: 4400, allowedHosts: [] },
  dataDir: "./data",
  providers: [],
  models: {},
  slots: {},
};

/** Builds a full config from parsed YAML, filling defaults and checking shape. */
export function normalizeConfig(raw: unknown, baseDir = process.cwd()): Config {
  const r = (raw ?? {}) as Partial<Config>;
  const providers = (r.providers ?? []).map((p, i) => {
    if (!p?.id || !p?.baseUrl) {
      throw new Error(`providers[${i}] needs an id and a baseUrl`);
    }
    if (p.id.includes("/")) throw new Error(`provider id "${p.id}" can't contain "/"`);
    return { ...p, baseUrl: p.baseUrl.replace(/\/+$/, "") };
  });
  const ids = new Set<string>();
  for (const p of providers) {
    if (ids.has(p.id)) throw new Error(`provider id "${p.id}" is used twice`);
    ids.add(p.id);
  }
  const allowedHosts = (r.server as { allowedHosts?: unknown } | undefined)?.allowedHosts ?? [];
  if (!Array.isArray(allowedHosts) || !allowedHosts.every((h) => typeof h === "string" && h.trim())) {
    throw new Error("server.allowedHosts must be a list of host names");
  }
  return {
    brand: { ...DEFAULT_CONFIG.brand, ...r.brand },
    server: { ...DEFAULT_CONFIG.server, ...r.server, allowedHosts: allowedHosts.map((h: string) => h.trim().toLowerCase()) },
    dataDir: resolve(baseDir, r.dataDir ?? DEFAULT_CONFIG.dataDir),
    providers,
    models: r.models ?? {},
    slots: r.slots ?? {},
  };
}

/**
 * Loads config from $AGENT_PLATFORM_CONFIG, else ./config.yaml, else
 * ../../config.yaml (the repo root when run from packages/core).
 */
export function loadConfig(): { config: Config; path: string | null } {
  const candidates = [
    process.env.AGENT_PLATFORM_CONFIG,
    resolve("config.yaml"),
    resolve("../../config.yaml"),
  ].filter((p): p is string => !!p);
  for (const path of candidates) {
    if (existsSync(path)) {
      const raw = parse(readFileSync(path, "utf8"));
      return { config: normalizeConfig(raw, resolve(path, "..")), path };
    }
  }
  return { config: normalizeConfig({}), path: null };
}
