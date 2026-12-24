import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { dirname } from "node:path";
import { parse } from "yaml";
import { normalizeConfig } from "./config.js";
import { SUBSCRIPTION_IDS } from "./subscription-config.js";
import type { SubscriptionWorkers } from "./subscriptions.js";

const SWITCH_INTERVAL_MS = 100;

export function watchSubscriptionSwitch(path: string, workers: SubscriptionWorkers, onError: () => void, onProblem: (problem: string) => void = () => undefined): () => void {
  let reported = workers.problems();
  const reload = () => {
    try {
      const next = normalizeConfig(parse(readFileSync(path, "utf8")), dirname(path));
      workers.switchTo(next.subscriptions, next.unknownWorkerProblems);
      const problems = workers.problems();
      for (const problem of problems) if (!reported.includes(problem)) onProblem(problem);
      reported = problems;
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
