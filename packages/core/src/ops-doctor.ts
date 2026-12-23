import type { Alerts } from "./alerts.js";
import type { Bottleneck } from "./bottlenecks.js";
import { isQuietAt, type QuietHours } from "./ops-config.js";
import type { RunStore } from "./runs.js";
import type { TrackerSet } from "./trackers.js";
import type { Watchers } from "./watchers.js";

export interface DoctorCheck {
  name: string;
  ok: boolean | null;
  detail: string;
}

export interface OpsDoctorDeps {
  alerts: Alerts;
  runs: RunStore;
  watchers: Watchers;
  trackers: TrackerSet;
  trackerProblems: string[];
  quietHours: QuietHours | null;
  bottlenecks: () => Bottleneck[];
  now?: () => Date;
}

const RECENT_FAILURES = 5;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");

async function trackerChecks(trackers: TrackerSet, problems: string[]): Promise<DoctorCheck[]> {
  const checks = await Promise.all(
    Object.values(trackers).map(async (tracker): Promise<DoctorCheck> => {
      try {
        return { name: `Tracker ${tracker.kind}`, ok: true, detail: await tracker.ping() };
      } catch (e) {
        return { name: `Tracker ${tracker.kind}`, ok: false, detail: message(e) };
      }
    }),
  );
  return [...checks, ...problems.map((problem) => ({ name: "Trackers", ok: false, detail: problem }))];
}

function runsCheck(runs: RunStore): DoctorCheck {
  try {
    const all = runs.list();
    const running = all.filter((r) => r.status === "running").length;
    const lost = all.filter((r) => r.status === "lost").length;
    return { name: "Runs", ok: null, detail: `${running} running, ${all.length} kept${lost ? `; ${lost} lost when the core stopped` : ""}.` };
  } catch (e) {
    return { name: "Runs", ok: false, detail: message(e) };
  }
}

function watchersCheck(watchers: Watchers): DoctorCheck {
  const all = watchers.list();
  if (!all.length) return { name: "Watchers", ok: null, detail: "None set up (optional): see watchers in config.yaml." };
  const wrong = all.filter((w) => w.error || w.state === "bad");
  const detail = wrong.length ? wrong.map((w) => `${w.name}: ${w.error ?? w.detail}`).join("; ") : `${all.length} watching, nothing wrong.`;
  return { name: "Watchers", ok: wrong.length === 0 && !watchers.loadProblem, detail: watchers.loadProblem ? `${watchers.loadProblem} ${detail}` : detail };
}

function alertsCheck(alerts: Alerts): DoctorCheck {
  const channels = alerts.channelNames();
  const failures = alerts.recent().slice(-RECENT_FAILURES).flatMap((a) => a.failed);
  if (failures.length) return { name: "Alerts", ok: false, detail: `Recent alerts could not be sent: ${failures.join("; ")}` };
  if (!channels.length) return { name: "Alerts", ok: null, detail: "Kept for annex alerts only: set up Discord, Telegram, Slack with a channel, Matrix or the webhook connector to receive them (docs/CONNECTORS.md)." };
  return { name: "Alerts", ok: true, detail: `Sent to ${channels.join(", ")}.` };
}

function quietCheck(hours: QuietHours | null, alerts: Alerts, now: Date): DoctorCheck {
  if (!hours) return { name: "Quiet hours", ok: null, detail: "None set (optional): quietHours in config.yaml holds alerts and questions overnight." };
  const quiet = isQuietAt(hours, now);
  return { name: "Quiet hours", ok: null, detail: `${hours.from} to ${hours.to}, server time; ${quiet ? `quiet now, ${alerts.heldCount()} alerts held` : "not quiet now"}.` };
}

function bottleneckCheck(found: Bottleneck[]): DoctorCheck {
  return { name: "Bottlenecks", ok: found.length === 0, detail: found.length ? found.map((b) => b.text).join(" ") : "None: nothing is held up." };
}

export async function opsDoctorChecks(deps: OpsDoctorDeps): Promise<DoctorCheck[]> {
  const now = (deps.now ?? (() => new Date()))();
  return [
    bottleneckCheck(deps.bottlenecks()),
    alertsCheck(deps.alerts),
    quietCheck(deps.quietHours, deps.alerts, now),
    watchersCheck(deps.watchers),
    runsCheck(deps.runs),
    ...(await trackerChecks(deps.trackers, deps.trackerProblems)),
  ];
}
