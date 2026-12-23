import type { AlertEntry, AlertSwitches, RunSummary, StoredValue } from "./api";

export const ALERT_SWITCH_LABELS: { kind: keyof AlertSwitches; label: string }[] = [
  { kind: "runs", label: "Runs" },
  { kind: "watchers", label: "Watchers" },
  { kind: "bottlenecks", label: "Bottleneck warnings" },
];

const LATEST_SHOWN = 4;
const SIGNIFICANT_DIGITS = 4;
const COMPARED = 2;
const RECOVERY_PREFIX = "back to normal";
const OWNER_ONLY_MARK = "only the owner token";

const HIT_TEXT: Record<string, string> = {
  nan: "NaN or infinite value",
  stall: "no improvement",
  above: "above its limit",
  below: "below its limit",
};

export const OWNER_ONLY_NOTICE = "Runs and watchers are for the owner token only. This sign-in is a named token, so there is nothing to show.";

export function formatValue(value: StoredValue | null): string {
  if (value === null) return "none";
  return typeof value === "number" ? String(Number(value.toPrecision(SIGNIFICANT_DIGITS))) : value;
}

export function latestLine(latest: RunSummary["latest"]): string {
  const entries = Object.entries(latest);
  if (!entries.length) return "no metrics yet";
  const shown = entries.slice(0, LATEST_SHOWN).map(([name, value]) => `${name} ${formatValue(value)}`).join(", ");
  const more = entries.length - LATEST_SHOWN;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

export const ruleHits = (run: Pick<RunSummary, "fired">): string[] => run.fired.map((rule) => HIT_TEXT[rule] ?? rule);

export const canStop = (run: Pick<RunSummary, "status" | "command">): boolean => run.status === "running" && run.command !== undefined;

export const canFix = (run: Pick<RunSummary, "actions">): boolean => run.actions.includes("fix");

export function toggleCompare(selected: string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((picked) => picked !== id);
  return [...selected, id].slice(-COMPARED);
}

export const compareQuery = (ids: string[]): string => `/api/runs/compare?ids=${ids.map(encodeURIComponent).join(",")}`;

export function watcherAlerts(alerts: AlertEntry[], name: string): { lastAlert?: AlertEntry; lastRecovery?: AlertEntry } {
  const mine = alerts.filter((entry) => entry.source === `Watcher ${name}`);
  const isRecovery = (entry: AlertEntry) => entry.text.startsWith(RECOVERY_PREFIX);
  const lastAlert = mine.findLast((entry) => !isRecovery(entry));
  const lastRecovery = mine.findLast(isRecovery);
  return { ...(lastAlert ? { lastAlert } : {}), ...(lastRecovery ? { lastRecovery } : {}) };
}

export const ownerOnlyNotice = (message: string): string | null => (message.includes(OWNER_ONLY_MARK) ? OWNER_ONLY_NOTICE : null);
