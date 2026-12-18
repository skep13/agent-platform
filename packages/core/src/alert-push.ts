import type { AlertChannel, AlertContext } from "./alerts.js";
import type { AlertKind, PushService } from "./push.js";
import type { WatcherKind } from "./ops-config.js";

const RUN_SOURCE = /^Runs?(?: |$)/;
const WATCHER_PREFIX = "Watcher ";

type AlertPush = Pick<PushService, "subscriptionCount" | "notifyAlert">;

export function alertKindOf(source: string, watcherKind: (name: string) => WatcherKind | undefined): AlertKind | null {
  if (RUN_SOURCE.test(source)) return "runs";
  if (!source.startsWith(WATCHER_PREFIX)) return null;
  return watcherKind(source.slice(WATCHER_PREFIX.length)) === "queue" ? "bottlenecks" : "watchers";
}

function kindsToSend(context: AlertContext | undefined, watcherKind: (name: string) => WatcherKind | undefined): AlertKind[] {
  if (!context) return [];
  if (context.digest) return ["held"];
  const kinds = context.entries.map((entry) => alertKindOf(entry.source, watcherKind));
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
        for (const kind of kindsToSend(context, watcherKind)) {
          const { sent, failed } = await push.notifyAlert(kind, subject());
          if (sent === 0 && failed > 0) throw new Error(`Web Push reached none of ${failed} devices`);
        }
      },
    },
  ];
}
