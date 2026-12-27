import { DEFAULT_DATA_LEVEL, type DataLevel } from "./data-policy.js";
import { ROLES, SKILLS, type ModelSettings, type Price, type ProviderConfig, type Role, type Skill, type SubscriptionUsage } from "./models.js";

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
  scoreSource?: "config" | "default";
  scoreSources?: Record<Skill, ScoreSource>;
  routeLabel?: string;
  usage?: SubscriptionUsage;
  data: DataLevel;
  price?: Price;
  vision?: boolean;
  /** What its maker calls it, when the name alone doesn't say which version it is. */
  title?: string;
  /** How hard it can be told to think, least first. Missing when that can't be set. */
  efforts?: Effort[];
  /** A version that a newer one has replaced. */
  isOlder?: true;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export type ScoreSource = "config" | "eval" | "default";

/** A model's score for a skill: its per-skill score if set, else its overall score. */
export function scoreFor(m: Model, skill?: Skill): number {
  return (skill && m.scores[skill]) ?? m.score;
}

const isEvalScored = (m: Model, skill?: Skill) => skill !== undefined && m.scoreSources?.[skill] === "eval";

const ownerScore = (m: Model, skill?: Skill) => (isEvalScored(m, skill) ? m.score : scoreFor(m, skill));

export function configScoreSources(settings: ModelSettings): Record<Skill, ScoreSource> {
  const configured = (skill: Skill) => settings.scores?.[skill] !== undefined || typeof settings.score === "number";
  return Object.fromEntries(SKILLS.map((skill) => [skill, configured(skill) ? "config" : "default"])) as Record<Skill, ScoreSource>;
}

function evalTiebreak(m: Model, skill?: Skill): number {
  if (skill === undefined) return 0;
  if (m.scoreSources?.[skill] === "config") return Number.POSITIVE_INFINITY;
  return scoreFor(m, skill);
}

export interface ProviderStatus {
  id: string;
  baseUrl: string;
  online: boolean;
  error?: string;
  models: number;
  route?: string;
}

export type Lister = (provider: ProviderConfig) => Promise<string[]>;

export interface RegistrySettings {
  providers: ProviderConfig[];
  models: Record<string, ModelSettings>;
  slots: Partial<Record<Role, string>>;
}

export type EvalScores = Map<string, Partial<Record<Skill, number>>>;

export interface RegistrySources {
  listModels: Lister;
  evalScores?: () => EvalScores;
  subscriptionModels?: () => Model[];
}

const DEFAULT_ROLES: Role[] = ["worker", "overseer"];

/** Keeps the list of models from every provider and fills slots by score. */
export class Registry {
  private models = new Map<string, Model>();
  private evalScores: EvalScores = new Map();
  private status = new Map<string, ProviderStatus>();

  constructor(
    private settings: RegistrySettings,
    private sources: RegistrySources,
  ) {}

  provider(id: string): ProviderConfig | undefined {
    return this.settings.providers.find((p) => p.id === id);
  }

  /** Asks every provider for its models. Providers that fail are marked offline. */
  async refresh(): Promise<void> {
    this.loadEvalScores();
    await Promise.all(
      this.settings.providers.map(async (p) => {
        try {
          let names = await this.sources.listModels(p);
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

  /** Takes a provider that is no longer in the settings, and its models, off the lists. */
  forget(provider: string): void {
    this.status.delete(provider);
    for (const [id, m] of this.models) if (m.provider === provider) this.models.delete(id);
  }

  private upsert(provider: string, name: string, online: boolean): void {
    const id = `${provider}/${name}`;
    const s = this.settings.models[id] ?? {};
    const from = this.provider(provider);
    const price = s.price ?? from?.price;
    const evaluated = this.evalScores.get(id) ?? {};
    const overallScore = typeof s.score === "number" ? s.score : undefined;
    const hasOverallScore = overallScore !== undefined;
    const scores: Partial<Record<Skill, number>> = {};
    const scoreSources = {} as Record<Skill, ScoreSource>;
    for (const skill of SKILLS) {
      const configured = s.scores?.[skill];
      const fromEval = hasOverallScore ? undefined : evaluated[skill];
      const value = configured ?? fromEval;
      if (value !== undefined) scores[skill] = value;
      scoreSources[skill] = configured !== undefined || hasOverallScore ? "config" : fromEval !== undefined ? "eval" : "default";
    }
    this.models.set(id, {
      id,
      provider,
      name,
      roles: (s.roles ?? DEFAULT_ROLES).filter((r) => ROLES.includes(r)),
      skills: (s.skills ?? SKILLS).filter((k) => SKILLS.includes(k)),
      score: overallScore ?? 0.5,
      scores,
      scoreSources,
      scoreSource: hasOverallScore ? "config" : "default",
      online,
      data: s.data ?? from?.data ?? DEFAULT_DATA_LEVEL,
      ...(price ? { price } : {}),
      ...((s.vision ?? from?.vision) === true ? { vision: true } : {}),
    });
  }

  private loadEvalScores(): void {
    try {
      this.evalScores = this.sources.evalScores?.() ?? new Map();
    } catch (e) {
      console.warn(`Eval scores unavailable, using config and defaults: ${(e as Error).message}`);
      this.evalScores = new Map();
    }
  }

  reloadEvalScores(): void {
    this.loadEvalScores();
    for (const model of this.models.values()) this.upsert(model.provider, model.name, model.online);
  }

  list(): Model[] {
    const subscriptions = this.sources.subscriptionModels?.() ?? [];
    return [...this.models.values(), ...subscriptions].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }

  providers(): ProviderStatus[] {
    return this.settings.providers.map(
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
    const pinned = this.settings.slots[role];
    if (pinned) {
      const m = this.list().find((m) => m.id === pinned);
      if (m?.online && eligible(m) && !exclude.includes(m.id)) return m;
    }
    const candidates = this.list().filter(
      (m) => m.online && eligible(m) && m.roles.includes(role) && !exclude.includes(m.id),
    );
    const pool = skill ? candidates.filter((m) => m.skills.includes(skill)) : [];
    const ranked = (pool.length ? pool : candidates).sort(
      (a, b) => ownerScore(b, skill) - ownerScore(a, skill) || evalTiebreak(b, skill) - evalTiebreak(a, skill) || a.id.localeCompare(b.id),
    );
    return ranked[0];
  }

  pickTaskWorker(skill: Skill, withSubscriptions: boolean, exclude: string[] = []): Model | undefined {
    return this.pick("worker", skill, exclude, withSubscriptions);
  }

  subscriptionPin(): string | undefined {
    const pin = this.settings.slots.worker;
    return pin?.startsWith("subscription/") ? pin : undefined;
  }

  pinned(role: Role): Model | undefined {
    const id = this.settings.slots[role];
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
