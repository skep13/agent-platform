export type DataLevel = "local-only" | "no-training" | "allow";

export const DATA_LEVELS: DataLevel[] = ["local-only", "no-training", "allow"];

export const DEFAULT_DATA_LEVEL: DataLevel = "allow";

export function isDataLevel(value: unknown): value is DataLevel {
  return DATA_LEVELS.includes(value as DataLevel);
}

const strictness = (level: DataLevel): number => DATA_LEVELS.indexOf(level);

export function stricterOf(a: DataLevel, b: DataLevel): DataLevel {
  return strictness(a) <= strictness(b) ? a : b;
}

export function strictestLevel(levels: unknown[]): DataLevel | null {
  return levels.length > 0 && levels.every(isDataLevel) ? levels.reduce(stricterOf) : null;
}

export function mayReceive(destination: DataLevel, job: DataLevel): boolean {
  return strictness(destination) <= strictness(job);
}

export function jobDataLevel(installDefault: DataLevel, requested: DataLevel | undefined, byOwner: boolean): DataLevel {
  if (requested === undefined) return installDefault;
  return byOwner ? requested : stricterOf(requested, installDefault);
}

export function readDataLevel(raw: unknown, name: string): DataLevel | undefined {
  if (raw === undefined) return undefined;
  if (!isDataLevel(raw)) throw new Error(`${name} must be ${DATA_LEVELS.map((l) => `"${l}"`).join(", ")}`);
  return raw;
}

export interface ProviderRule {
  allow?: string[];
  forbid?: string[];
}

const RULE_KEYS = ["allow", "forbid"] as const;
const MAX_RULE_NAMES = 50;

export function readProviderRule(raw: unknown, name: string, isKnown: (provider: string) => boolean = () => true): ProviderRule | undefined {
  if (raw === undefined) return undefined;
  const given = raw as Record<string, unknown>;
  const isMap = typeof raw === "object" && raw !== null && !Array.isArray(raw);
  if (!isMap || !Object.keys(given).length || Object.keys(given).some((key) => !(RULE_KEYS as readonly string[]).includes(key))) {
    throw new Error(`${name} must be { "allow": [...] } or { "forbid": [...] }, or both, with provider ids`);
  }
  const rule: ProviderRule = {};
  for (const key of RULE_KEYS) {
    const names = given[key];
    if (names === undefined) continue;
    if (!Array.isArray(names) || !names.length || names.length > MAX_RULE_NAMES || !names.every((n) => typeof n === "string" && n)) throw new Error(`${name}.${key} must list 1 to ${MAX_RULE_NAMES} provider ids`);
    const unknown = names.find((n) => !isKnown(n));
    if (unknown !== undefined) throw new Error(`${name}.${key}: there is no provider called ${JSON.stringify(unknown.slice(0, 100))}`);
    rule[key] = [...new Set(names)];
  }
  return rule;
}

const covers = (name: string, other: string): boolean => name === other || other.startsWith(`${name}/`);

export function providerRefusal(rule: ProviderRule | undefined, model: { id: string; provider: string }): string | null {
  const isNamed = (name: string) => name === model.provider || name === model.id;
  if (rule?.forbid?.some(isNamed)) return `the provider ${model.provider} is forbidden for it`;
  if (rule?.allow && !rule.allow.some(isNamed)) return `it may only use ${rule.allow.join(", ")}`;
  return null;
}

function atLeastAsStrict(rule: ProviderRule | undefined, stored: ProviderRule | undefined): boolean {
  if (!stored) return true;
  const onlyWithin = (wide: string[]) => rule?.allow?.every((name) => wide.some((w) => covers(w, name))) === true;
  const neverUses = (name: string) => rule?.forbid?.some((f) => covers(f, name)) === true || rule?.allow?.every((a) => !covers(a, name) && !covers(name, a)) === true;
  return (!stored.allow || onlyWithin(stored.allow)) && (stored.forbid ?? []).every(neverUses);
}

export interface DataView {
  level: DataLevel;
  providers?: ProviderRule;
  sees: (stored: DataLevel | undefined, storedRule?: ProviderRule) => boolean;
}

export function dataView(level: DataLevel, installDefault: DataLevel = DEFAULT_DATA_LEVEL, providers?: ProviderRule): DataView {
  return { level, ...(providers ? { providers } : {}), sees: (stored, storedRule) => mayReceive(level, stored ?? installDefault) && atLeastAsStrict(providers, storedRule) };
}
