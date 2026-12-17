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

export interface DataView {
  level: DataLevel;
  sees: (stored: DataLevel | undefined) => boolean;
}

export function dataView(level: DataLevel, installDefault: DataLevel = DEFAULT_DATA_LEVEL): DataView {
  return { level, sees: (stored) => mayReceive(level, stored ?? installDefault) };
}
