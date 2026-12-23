import type { AlertChannel, AlertContext } from "./alerts.js";
import type { AlertKind, AlertSwitches, PushService } from "./push.js";
import type { WatcherKind } from "./ops-config.js";

const RUN_SOURCE = /^Runs?(?: |$)/;
const WATCHER_PREFIX = "Watcher ";

type AlertPush = Pick<PushService, "subscriptionCount" | "alertSwitches" | "notifyAlert">;

export function alertKindOf(source: string, watcherKind: (name: string) => WatcherKind | undefined): AlertKind | null {
  if (RUN_SOURCE.test(source)) return "runs";
  if (!source.startsWith(WATCHER_PREFIX)) return null;
  return watcherKind(source.slice(WATCHER_PREFIX.length)) === "queue" ? "bottlenecks" : "watchers";
}

function kindsToSend(context: AlertContext | undefined, switches: AlertSwitches, watcherKind: (name: string) => WatcherKind | undefined): AlertKind[] {
  if (!context) return [];
  const isOn = (kind: AlertKind | null) => kind === null || kind === "held" || switches[kind];
  const kinds = context.entries.map((entry) => alertKindOf(entry.source, watcherKind)).filter(isOn);
  if (context.digest) return kinds.length || !context.entries.length ? ["held"] : [];
  return [...new Set(kinds.filter((kind): kind is AlertKind => kind !== null))];
}

function subscribed(push: AlertPush): number {
  try {
    return push.subscriptionCount();
  } catch (e) {
    console.warn(`Web Push alerts are off: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

export function pushAlertChannels(push: AlertPush, subject: () => string, watcherKind: (name: string) => WatcherKind | undefined): AlertChannel[] {
  if (subscribed(push) === 0) return [];
  return [
    {
      name: "push",
      send: async (_text, context) => {
        const kinds = kindsToSend(context, push.alertSwitches(), watcherKind);
        if (!kinds.length) return "skipped";
        const results = await Promise.all(kinds.map((kind) => push.notifyAlert(kind, subject()).then(({ sent }) => sent > 0, () => false)));
        if (!results.some(Boolean)) throw new Error(`Web Push reached no device for ${kinds.join(", ")}`);
        return undefined;
      },
    },
  ];
}
