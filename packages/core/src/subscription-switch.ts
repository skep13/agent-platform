import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { dirname } from "node:path";
import { parse } from "yaml";
import { normalizeConfig } from "./config.js";
import { SUBSCRIPTION_IDS } from "./subscription-config.js";
import type { SubscriptionWorkers } from "./subscriptions.js";

const SWITCH_INTERVAL_MS = 100;

export function watchSubscriptionSwitch(path: string, workers: SubscriptionWorkers, onError: () => void): () => void {
  const reload = () => {
    try {
      const next = normalizeConfig(parse(readFileSync(path, "utf8")), dirname(path));
      for (const id of SUBSCRIPTION_IDS) workers.setEnabled(id, next.subscriptions[id].enabled);
    } catch {
      for (const id of SUBSCRIPTION_IDS) workers.setEnabled(id, false);
      onError();
    }
  };
  watchFile(path, { interval: SWITCH_INTERVAL_MS, persistent: false }, reload);
  const initial = setTimeout(reload, SWITCH_INTERVAL_MS).unref();
  return () => {
    clearTimeout(initial);
    unwatchFile(path, reload);
  };
}
