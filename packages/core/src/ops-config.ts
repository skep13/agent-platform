export interface RunSettings {
  passEnv: string[];
}

export const DEFAULT_RUNS: RunSettings = { passEnv: [] };

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_PASSED = 50;

export function mapping(raw: unknown, where: string, keys: string[]): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${where} must be a mapping`);
  const unknown = Object.keys(raw).filter((k) => !keys.includes(k));
  if (unknown.length) throw new Error(`${where} has unknown keys: ${unknown.join(", ")}`);
  return raw as Record<string, unknown>;
}

export function normalizeRuns(raw: unknown): RunSettings {
  const section = mapping(raw, "runs", ["passEnv"]);
  if (section.passEnv === undefined) return DEFAULT_RUNS;
  if (!Array.isArray(section.passEnv) || section.passEnv.length > MAX_PASSED || !section.passEnv.every((n) => typeof n === "string" && ENV_NAME.test(n))) {
    throw new Error(`runs.passEnv must be a list of up to ${MAX_PASSED} environment variable names`);
  }
  return { passEnv: [...new Set(section.passEnv as string[])] };
}
