import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printable } from "./printable.js";
import type { RunCommand } from "./run-args.js";

export type MetricValue = number | "NaN" | "Infinity" | "-Infinity";

export interface RunSummary {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  command?: string[];
  repo?: string;
  tracker?: { kind: string; ref: string };
  actions: string[];
  latest: Record<string, MetricValue | null>;
}

export interface RunDetail extends Omit<RunSummary, "latest"> {
  metrics: Record<string, { step: number; value: MetricValue | null }[]>;
  params: Record<string, string>;
  notes: { at: string; text: string }[];
  exitCode?: number | null;
  log?: string;
}

export interface RunComparison {
  runs: { id: string; name: string; status: string; seconds: number | null; params: Record<string, string> }[];
  metrics: { name: string; runs: { id: string; last: number | null; min: number | null; max: number | null; points: number }[] }[];
  paramsDiffer: string[];
}

export interface AlertEntry {
  at: string;
  source: string;
  text: string;
  sent: string[];
  failed: string[];
  held?: boolean;
}

export interface WatcherView {
  name: string;
  kind: string;
  every: number;
  actions: string[];
  state: "ok" | "bad" | "unknown";
  detail: string;
  lastCheck: string | null;
  error: string | null;
  notes: { at: string; text: string }[];
}

const LATEST_SHOWN = 4;
const LOG_LINES_SHOWN = 20;
const shown = (value: MetricValue | null | undefined): string => (value === null || value === undefined ? "-" : typeof value === "string" ? value : String(Number(value.toPrecision(6))));
const when = (iso: string): string => iso.slice(0, 16).replace("T", " ");

export function renderRuns(runs: RunSummary[]): string {
  if (!runs.length) return "No runs. Start one with: annex run start <name> -- <program> [<arg>...]";
  return runs
    .map((r) => {
      const latest = Object.entries(r.latest).slice(0, LATEST_SHOWN).map(([name, value]) => `${name} ${shown(value)}`).join(", ");
      return `${r.id}  ${r.status.padEnd(8)} ${printable(r.name)}${r.tracker ? ` (${r.tracker.kind})` : ""}${latest ? `  ${latest}` : ""}`;
    })
    .join("\n");
}

export function renderRun(run: RunDetail): string {
  const lines = [`${run.id}  ${printable(run.name)}  ${run.status}${run.exitCode === undefined || run.exitCode === null ? "" : ` (exit ${run.exitCode})`}`];
  if (run.command) lines.push(`command: ${printable(run.command.join(" "))}${run.repo ? `  in ${printable(run.repo)}` : ""}`);
  if (run.tracker) lines.push(`tracker: ${run.tracker.kind} ${printable(run.tracker.ref)}`);
  lines.push(`may: ${run.actions.length ? run.actions.join(", ") : "alert only"}`);
  for (const [name, points] of Object.entries(run.metrics)) lines.push(`  ${printable(name)}: ${points.slice(-5).map((p) => `${p.step}=${shown(p.value)}`).join("  ")}`);
  const params = Object.entries(run.params);
  if (params.length) lines.push(`params: ${params.map(([k, v]) => `${printable(k)}=${printable(v)}`).join(" ")}`);
  for (const note of run.notes) lines.push(`${when(note.at)}  ${printable(note.text)}`);
  const log = run.log?.trimEnd().split("\n").slice(-LOG_LINES_SHOWN).join("\n");
  if (log) lines.push("--- end of log ---", printable(log));
  return lines.join("\n");
}

export function renderComparison(c: RunComparison): string {
  const lines = [c.runs.map((r) => `${r.id}  ${printable(r.name)}  ${r.status}${r.seconds === null ? "" : `  ${r.seconds}s`}`).join("\n")];
  for (const metric of c.metrics) lines.push(`${printable(metric.name)}: ${metric.runs.map((r) => `${r.id.slice(0, 8)} last ${shown(r.last)} min ${shown(r.min)} max ${shown(r.max)}`).join("  |  ")}`);
  if (c.paramsDiffer.length) lines.push(`params that differ: ${c.paramsDiffer.map((key) => `${printable(key)} (${c.runs.map((r) => printable(r.params[key] ?? "-")).join(" / ")})`).join(", ")}`);
  return lines.join("\n");
}

export function renderAlerts(alerts: AlertEntry[]): string {
  if (!alerts.length) return "No alerts.";
  return alerts.map((a) => `${when(a.at)}  ${printable(a.source)}: ${printable(a.text)}${a.held ? "  (held for quiet hours)" : ""}${a.failed.length ? `  (not delivered: ${a.failed.map(printable).join("; ")})` : ""}`).join("\n");
}

export function renderWatcher(w: WatcherView): string {
  const head = `${w.name.padEnd(16)} ${w.kind.padEnd(9)} ${(w.error ? "error" : w.state).padEnd(7)} every ${w.every} min, ${w.actions.length ? `may ${w.actions.join(", ")} when you say yes` : "alert only"}`;
  const lines = [head, `  ${printable(w.error ?? w.detail)}${w.lastCheck ? ` (checked ${when(w.lastCheck)})` : ""}`];
  const last = w.notes.at(-1);
  if (last) lines.push(`  ${when(last.at)}  ${printable(last.text)}`);
  return lines.join("\n");
}

export function renderWatchers(watchers: WatcherView[]): string {
  return watchers.length ? watchers.map(renderWatcher).join("\n") : "No watchers. Set them up under watchers in config.yaml.";
}

async function runId(client: Client, given: string): Promise<string> {
  const matches = (await client.runs()).runs.filter((r) => r.id.startsWith(given));
  if (matches.length === 1) return matches[0]!.id;
  throw new RequestError(matches.length ? `"${given}" matches ${matches.length} runs. Give more of the id.` : `No run id starts with "${given}". See annex runs.`);
}

export async function runCommand(client: Client, command: RunCommand, print: (text: string) => void, json: boolean): Promise<void> {
  const out = (value: object, text: string) => print(json ? JSON.stringify(value, null, 2) : text);
  switch (command.name) {
    case "runList": {
      const { runs } = await client.runs();
      return out({ runs }, renderRuns(runs));
    }
    case "runStart": {
      const run = await client.startRun({ name: command.runName, command: command.command, ...(command.repo ? { repo: command.repo } : {}), ...(command.rules ? { rules: command.rules } : {}), ...(command.actions ? { actions: command.actions } : {}) });
      return out(run, `Started run ${run.id}. Follow it with: annex run show ${run.id}`);
    }
    case "runTrack": {
      const run = await client.trackRun({ name: command.runName, tracker: { kind: command.tracker, ref: command.ref }, ...(command.rules ? { rules: command.rules } : {}), ...(command.actions ? { actions: command.actions } : {}) });
      return out(run, `Following run ${run.id} in ${command.tracker}.`);
    }
    case "runShow": {
      const run = await client.run(await runId(client, command.id));
      return out(run, renderRun(run));
    }
    case "runStop": {
      const run = await client.runAction(await runId(client, command.id), "stop");
      return out(run, `Stopping run ${run.id}.`);
    }
    case "runRestart": {
      const run = await client.runAction(await runId(client, command.id), "restart");
      return out(run, `Started it again as run ${run.id}.`);
    }
    case "runCompare": {
      const ids = await Promise.all(command.ids.map((id) => runId(client, id)));
      const comparison = await client.compareRuns(ids);
      return out(comparison, renderComparison(comparison));
    }
    case "watchers": {
      const { watchers } = await client.watchers();
      return out({ watchers }, renderWatchers(watchers));
    }
    case "watcherCheck": {
      const watcher = await client.checkWatcher(command.watcher);
      return out(watcher, renderWatcher(watcher));
    }
    case "alerts": {
      const { alerts } = await client.alerts();
      return out({ alerts }, renderAlerts(alerts));
    }
  }
}
