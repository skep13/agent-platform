import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./replace-file.js";
import { emptyMap, TRACKER_KINDS, type MetricPoint } from "./trackers.js";

export type StoredValue = number | "NaN" | "Infinity" | "-Infinity";
export type StoredMetrics = Record<string, [number, StoredValue][]>;

const RUN_ID = /^[0-9a-f]{12}$/;
const STATUSES = ["running", "finished", "failed", "stopped", "lost", "unknown"];
const NON_FINITE = new Set(["NaN", "Infinity", "-Infinity"]);

const PRINTABLE_ASCII_FIRST = 0x20;
const PRINTABLE_ASCII_LAST = 0x7e;

export const escapeNonAscii = (text: string): string =>
  Array.from(text, (ch) => {
    const code = ch.codePointAt(0)!;
    return code >= PRINTABLE_ASCII_FIRST && code <= PRINTABLE_ASCII_LAST ? ch : `\\u{${code.toString(16)}}`;
  }).join("");

export const quotedForQuestion = (text: string): string => `"${escapeNonAscii(text.replace(/[\\"]/g, "\\$&"))}"`;

export const encodeValue = (value: number): StoredValue => (Number.isFinite(value) ? value : (String(value) as StoredValue));

export const decodeValue = (value: unknown): number | null => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && NON_FINITE.has(value)) return Number(value);
  return null;
};

export function encodeMetrics(metrics: Record<string, MetricPoint[]>): StoredMetrics {
  const stored = emptyMap<[number, StoredValue][]>();
  for (const [name, points] of Object.entries(metrics)) stored[name] = points.map((p) => [p.step, encodeValue(p.value)]);
  return stored;
}

export function decodeMetrics(raw: unknown): Record<string, MetricPoint[]> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const metrics = emptyMap<MetricPoint[]>();
  for (const [name, points] of Object.entries(raw)) {
    if (!Array.isArray(points)) return null;
    const decoded: MetricPoint[] = [];
    for (const point of points) {
      const value = Array.isArray(point) && typeof point[0] === "number" ? decodeValue(point[1]) : null;
      if (value === null) return null;
      decoded.push({ step: point[0] as number, value });
    }
    metrics[name] = decoded;
  }
  return metrics;
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === "string";

export function isStoredRun(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const run = raw as Record<string, unknown>;
  const tracker = run.tracker as { kind?: unknown; ref?: unknown } | undefined;
  return (
    typeof run.id === "string" &&
    RUN_ID.test(run.id) &&
    typeof run.name === "string" &&
    STATUSES.includes(run.status as string) &&
    typeof run.createdAt === "string" &&
    isOptionalString(run.startedAt) &&
    isOptionalString(run.endedAt) &&
    isOptionalString(run.repo) &&
    isOptionalString(run.restartOf) &&
    (run.command === undefined || isStringList(run.command)) &&
    (tracker === undefined || (TRACKER_KINDS.includes(tracker.kind as never) && typeof tracker.ref === "string")) &&
    typeof run.params === "object" &&
    run.params !== null &&
    Object.values(run.params).every((v) => typeof v === "string") &&
    typeof run.rules === "object" &&
    run.rules !== null &&
    Array.isArray(run.actions) &&
    isStringList(run.fired) &&
    Array.isArray(run.notes) &&
    run.notes.every((n) => typeof n === "object" && n !== null && typeof (n as { at?: unknown }).at === "string" && typeof (n as { text?: unknown }).text === "string")
  );
}

export function readJson(path: string): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
}

export function writeAtomic(dir: string, name: string, text: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  replaceFile(temp, path);
}

export function removeFiles(dir: string, names: string[]): void {
  for (const name of names) rmSync(join(dir, name), { force: true });
}
