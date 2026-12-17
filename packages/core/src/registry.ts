import type { Price } from "./budgets.js";
import { ROLES, SKILLS, type Config, type ProviderConfig, type Role, type Skill } from "./config.js";
import { DEFAULT_DATA_LEVEL, type DataLevel } from "./data-policy.js";
import { listModels } from "./llm.js";
import { SUBSCRIPTION_IDS } from "./subscription-config.js";
import { SubscriptionWorkers, type SubscriptionUsage } from "./subscriptions.js";

export interface Model {
  /** "provider/name" */
  id: string;
  provider: string;
  name: string;
  roles: Role[];
  skills: Skill[];
  score: number;
  /** Per-skill scores that override score for that skill. */
  scores: Partial<Record<Skill, number>>;
  online: boolean;
  routeLabel?: string;
  usage?: SubscriptionUsage;
  data: DataLevel;
  price?: Price;
}

/** A model's score for a skill: its per-skill score if set, else its overall score. */
export function scoreFor(m: Model, skill?: Skill): number {
  return (skill && m.scores[skill]) ?? m.score;
}

export interface ProviderStatus {
  id: string;
  baseUrl: string;
  online: boolean;
  error?: string;
  models: number;
}

export type Lister = (provider: ProviderConfig) => Promise<string[]>;

const DEFAULT_ROLES: Role[] = ["worker", "overseer"];

/** Keeps the list of models from every provider and fills slots by score. */
export class Registry {
  private models = new Map<string, Model>();
  private status = new Map<string, ProviderStatus>();
  readonly subscriptions: SubscriptionWorkers;

  constructor(
    private config: Config,
    private lister: Lister = (p) => listModels(p),
  ) {
    this.subscriptions = new SubscriptionWorkers(config.subscriptions, config.dataDir);
  }

  provider(id: string): ProviderConfig | undefined {
    return this.config.providers.find((p) => p.id === id);
  }

  /** Asks every provider for its models. Providers that fail are marked offline. */
  async refresh(): Promise<void> {
    await Promise.all(
      this.config.providers.map(async (p) => {
        try {
          let names = await this.lister(p);
          if (p.include?.length) names = names.filter((n) => p.include!.includes(n));
          for (const m of this.models.values()) if (m.provider === p.id) m.online = false;
          for (const name of names) this.upsert(p.id, name, true);
          this.status.set(p.id, { id: p.id, baseUrl: p.baseUrl, online: true, models: names.length });
        } catch (e) {
          for (const m of this.models.values()) if (m.provider === p.id) m.online = false;
          this.status.set(p.id, {
            id: p.id,
            baseUrl: p.baseUrl,
            online: false,
            error: e instanceof Error ? e.message : String(e),
            models: 0,
          });
        }
      }),
    );
  }

  private upsert(provider: string, name: string, online: boolean): void {
    const id = `${provider}/${name}`;
    const s = this.config.models[id] ?? {};
    const from = this.provider(provider);
    const price = s.price ?? from?.price;
    this.models.set(id, {
      id,
      provider,
      name,
      roles: (s.roles ?? DEFAULT_ROLES).filter((r) => ROLES.includes(r)),
      skills: (s.skills ?? SKILLS).filter((k) => SKILLS.includes(k)),
      score: typeof s.score === "number" ? s.score : 0.5,
      scores: s.scores ?? {},
      online,
      data: s.data ?? from?.data ?? DEFAULT_DATA_LEVEL,
      ...(price ? { price } : {}),
    });
  }

  list(): Model[] {
    const subscriptions: Model[] = SUBSCRIPTION_IDS.map((name) => {
      const id = `subscription/${name}`;
      const settings = this.config.models[id] ?? {};
      const usage = this.subscriptions.status(name);
      return { id, provider: "subscription", name, roles: ["worker"], skills: ["code"], score: settings.score ?? 0.5, scores: settings.scores ?? {}, online: usage.available, routeLabel: this.config.subscriptions[name].routeLabel, usage, data: settings.data ?? DEFAULT_DATA_LEVEL };
    });
    return [...this.models.values(), ...subscriptions].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }

  providers(): ProviderStatus[] {
    return this.config.providers.map(
      (p) => this.status.get(p.id) ?? { id: p.id, baseUrl: p.baseUrl, online: false, models: 0 },
    );
  }

  /**
   * The model for a slot: a pinned model if it is online, otherwise the
   * online model allowed in the role with the best score for the skill
   * (per-skill score if set). Models that can do the skill win over ones that
   * can't.
   */
  pick(role: Role, skill?: Skill, exclude: string[] = [], taskWorker = false): Model | undefined {
    const eligible = (m: Model) => m.provider !== "subscription" || (taskWorker && role === "worker" && (skill === undefined || skill === "code"));
    const pinned = this.config.slots[role];
    if (pinned) {
      const m = this.list().find((m) => m.id === pinned);
      if (m?.online && eligible(m) && !exclude.includes(m.id)) return m;
    }
    const candidates = this.list().filter(
      (m) => m.online && eligible(m) && m.roles.includes(role) && !exclude.includes(m.id),
    );
    const pool = skill ? candidates.filter((m) => m.skills.includes(skill)) : [];
    const ranked = (pool.length ? pool : candidates).sort(
      (a, b) => scoreFor(b, skill) - scoreFor(a, skill) || a.id.localeCompare(b.id),
    );
    return ranked[0];
  }

  pickTaskWorker(skill: Skill, withSubscriptions: boolean, exclude: string[] = []): Model | undefined {
    return this.pick("worker", skill, exclude, withSubscriptions);
  }

  subscriptionPin(): string | undefined {
    const pin = this.config.slots.worker;
    return pin?.startsWith("subscription/") ? pin : undefined;
  }

  pinned(role: Role): Model | undefined {
    const id = this.config.slots[role];
    const model = id ? this.models.get(id) : undefined;
    return model?.online ? model : undefined;
  }

  slots(): Record<Role, string | null> {
    return {
      router: this.pick("router")?.id ?? null,
      worker: this.pick("worker")?.id ?? null,
      overseer: this.pick("overseer")?.id ?? null,
    };
  }
}
