import { configScoreSources, DEFAULT_DATA_LEVEL, Registry as ModelRegistry, type Lister, type Model, type ProviderStatus } from "@agent-platform/registry";
import { cloudRoute, isCloudProvider } from "./cloud-providers.js";
import type { Config } from "./config.js";
import { EvalStore } from "./eval-store.js";
import { listModels } from "./llm.js";
import { SUBSCRIPTION_IDS } from "./subscription-config.js";
import { subscriptionId, SubscriptionWorkers } from "./subscriptions.js";

export { EFFORTS, scoreFor, type Effort, type Lister, type Model, type ProviderStatus, type ScoreSource } from "@agent-platform/registry";

function subscriptionModels(config: Config, workers: SubscriptionWorkers): Model[] {
  return SUBSCRIPTION_IDS.map((name) => {
    const id = `subscription/${name}`;
    const settings = config.models[id] ?? {};
    const usage = workers.status(name);
    return { id, provider: "subscription", name, roles: ["worker"], skills: ["code"], score: settings.score ?? 0.5, scores: settings.scores ?? {}, scoreSources: configScoreSources(settings), online: usage.available, routeLabel: config.subscriptions[name].routeLabel, usage, data: settings.data ?? DEFAULT_DATA_LEVEL };
  });
}

export class Registry extends ModelRegistry {
  readonly subscriptions: SubscriptionWorkers;

  constructor(config: Config, lister: Lister = (p) => listModels(p), accountModels: () => Model[] = () => []) {
    const evals = new EvalStore(config.dataDir);
    const subscriptions = new SubscriptionWorkers(config.subscriptions, config.dataDir, undefined, undefined, config.unknownWorkerProblems);
    super(config, { listModels: lister, evalScores: () => evals.allScores(), subscriptionModels: () => [...subscriptionModels(config, subscriptions), ...accountModels()] });
    this.subscriptions = subscriptions;
  }

  providers(): ProviderStatus[] {
    return super.providers().map((status) => {
      const provider = this.provider(status.id);
      return provider && isCloudProvider(provider) ? { ...status, route: cloudRoute(provider) } : status;
    });
  }

  namesProvider(name: string): boolean {
    return this.provider(name) !== undefined || name === "subscription" || subscriptionId(name) !== undefined;
  }
}
