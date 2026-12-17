import { ROLES, SKILLS, type Config, type ProviderConfig, type Role, type Skill } from "./config.js";
import { EvalStore } from "./eval-store.js";
import { listModels } from "./llm.js";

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
}

export type ScoreSource = "config" | "eval" | "default";

/** A model's score for a skill: its per-skill score if set, else its overall score. */
export function scoreFor(m: Model, skill?: Skill): number {
  return (skill && m.scores[skill]) ?? m.score;
}

const isEvalScored = (m: Model, skill?: Skill) => skill !== undefined && m.scoreSources?.[skill] === "eval";

const ownerScore = (m: Model, skill?: Skill) => (isEvalScored(m, skill) ? m.score : scoreFor(m, skill));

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
}

export type Lister = (provider: ProviderConfig) => Promise<string[]>;

const DEFAULT_ROLES: Role[] = ["worker", "overseer"];

/** Keeps the list of models from every provider and fills slots by score. */
export class Registry {
  private models = new Map<string, Model>();
  private evals: EvalStore;
  private evalScores = new Map<string, Partial<Record<Skill, number>>>();
  private status = new Map<string, ProviderStatus>();

  constructor(
    private config: Config,
    private lister: Lister = (p) => listModels(p),
  ) {
    this.evals = new EvalStore(config.dataDir);
  }

  provider(id: string): ProviderConfig | undefined {
    return this.config.providers.find((p) => p.id === id);
  }

  /** Asks every provider for its models. Providers that fail are marked offline. */
  async refresh(): Promise<void> {
    this.loadEvalScores();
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
    });
  }

  private loadEvalScores(): void {
    try {
      this.evalScores = this.evals.allScores();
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
    return [...this.models.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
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
  pick(role: Role, skill?: Skill, exclude: string[] = []): Model | undefined {
    const pinned = this.config.slots[role];
    if (pinned) {
      const m = this.models.get(pinned);
      if (m?.online && !exclude.includes(m.id)) return m;
    }
    const candidates = this.list().filter(
      (m) => m.online && m.roles.includes(role) && !exclude.includes(m.id),
    );
    const pool = skill ? candidates.filter((m) => m.skills.includes(skill)) : [];
    const ranked = (pool.length ? pool : candidates).sort(
      (a, b) => ownerScore(b, skill) - ownerScore(a, skill) || evalTiebreak(b, skill) - evalTiebreak(a, skill) || a.id.localeCompare(b.id),
    );
    return ranked[0];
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
