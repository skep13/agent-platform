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

export interface QuietHours {
  from: string;
  to: string;
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

export function normalizeQuietHours(raw: unknown): QuietHours | null {
  if (raw === undefined || raw === null) return null;
  const section = mapping(raw, "quietHours", ["from", "to"]);
  const { from, to } = section;
  if (typeof from !== "string" || !CLOCK.test(from) || typeof to !== "string" || !CLOCK.test(to)) throw new Error('quietHours.from and quietHours.to must be times as "HH:MM", for example "22:00" and "07:00"');
  if (from === to) throw new Error("quietHours.from and quietHours.to must differ");
  return { from, to };
}

export function isQuietAt(hours: QuietHours | null, at: Date): boolean {
  if (!hours) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  const from = minutesOf(hours.from);
  const to = minutesOf(hours.to);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export type WatcherKind = "ci" | "models" | "schedules" | "queue";
export type WatcherAction = "fix" | "rerun";

export interface WatcherSettings {
  name: string;
  kind: WatcherKind;
  every: number;
  actions: WatcherAction[];
  repo?: string;
  branch?: string;
  fixIn?: string;
}

export const WATCHER_KINDS: WatcherKind[] = ["ci", "models", "schedules", "queue"];
const ACTIONS_BY_KIND: Record<WatcherKind, WatcherAction[]> = { ci: ["fix"], models: [], schedules: ["rerun"], queue: [] };
const KEYS_BY_KIND: Record<WatcherKind, string[]> = { ci: ["repo", "branch", "fixIn"], models: [], schedules: [], queue: [] };
const WATCHER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const GITHUB_SLUG = /^[\w.-]+\/[\w.-]+$/;
const BRANCH_NAME = /^(?!.*\.\.)[\w./-]{1,200}$/;
const MAX_WATCHERS = 50;
export const WATCH_MINUTES = { min: 1, max: 24 * 60, default: 5 };

function watcherKind(raw: unknown, where: string): WatcherKind {
  if (!WATCHER_KINDS.includes(raw as WatcherKind)) throw new Error(`${where}.kind must be one of ${WATCHER_KINDS.join(", ")}`);
  return raw as WatcherKind;
}

function watcherActions(raw: unknown, kind: WatcherKind, where: string): WatcherAction[] {
  if (raw === undefined) return [];
  const allowed = ACTIONS_BY_KIND[kind];
  if (!Array.isArray(raw) || !raw.every((a) => allowed.includes(a as WatcherAction))) {
    throw new Error(allowed.length ? `${where}.actions may only list ${allowed.join(", ")} for a ${kind} watcher` : `${where}.actions is not allowed: a ${kind} watcher only alerts`);
  }
  return [...new Set(raw as WatcherAction[])];
}

function watcherEvery(raw: unknown, where: string): number {
  if (raw === undefined) return WATCH_MINUTES.default;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < WATCH_MINUTES.min || raw > WATCH_MINUTES.max) {
    throw new Error(`${where}.every must be a whole number of minutes from ${WATCH_MINUTES.min} to ${WATCH_MINUTES.max}`);
  }
  return raw;
}

function ciTarget(section: Record<string, unknown>, actions: WatcherAction[], where: string): Pick<WatcherSettings, "repo" | "branch" | "fixIn"> {
  if (typeof section.repo !== "string" || !GITHUB_SLUG.test(section.repo)) throw new Error(`${where}.repo must be a GitHub repository as owner/name`);
  const branch = section.branch ?? "main";
  if (typeof branch !== "string" || !BRANCH_NAME.test(branch)) throw new Error(`${where}.branch must be a branch name`);
  const target: Pick<WatcherSettings, "repo" | "branch" | "fixIn"> = { repo: section.repo, branch };
  if (section.fixIn !== undefined) {
    if (typeof section.fixIn !== "string" || !section.fixIn.trim()) throw new Error(`${where}.fixIn must name a repository on tasks.repos`);
    target.fixIn = section.fixIn.trim();
  }
  if (actions.includes("fix") && !target.fixIn) throw new Error(`${where}.fixIn is needed for the fix action: the repository on this server a coding job works in`);
  return target;
}

export function normalizeWatchers(raw: unknown): WatcherSettings[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_WATCHERS) throw new Error(`watchers must be a list of up to ${MAX_WATCHERS} watchers`);
  const seen = new Set<string>();
  return raw.map((item, index) => {
    const where = `watchers[${index}]`;
    const kind = watcherKind((item as Record<string, unknown> | null)?.kind, where);
    const section = mapping(item, where, ["name", "kind", "every", "actions", ...KEYS_BY_KIND[kind]]);
    if (typeof section.name !== "string" || !WATCHER_NAME.test(section.name)) throw new Error(`${where}.name must be 1 to 40 lowercase letters, digits or dashes`);
    if (seen.has(section.name)) throw new Error(`${where}.name "${section.name}" is used twice`);
    seen.add(section.name);
    const actions = watcherActions(section.actions, kind, where);
    const watcher: WatcherSettings = { name: section.name, kind, every: watcherEvery(section.every, where), actions };
    return kind === "ci" ? { ...watcher, ...ciTarget(section, actions, where) } : watcher;
  });
}
