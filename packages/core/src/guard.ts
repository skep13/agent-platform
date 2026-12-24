import { dayStart, EVERY_LIMIT_KEY, isFreePrice, isMonthlyLimit, isSpendLimit, isTaskLimit, LIMIT_KEYS, monthStart, NO_BUDGETS, pricedCost, totalsOf, UsageLedger, type BudgetSettings, type CostSource, type LimitKey, type Limits, type TaskBudget, type Totals, type UsageEntry } from "./budgets.js";
import { consentCovers, consentTo, type CloudConsent } from "./cloud-consent.js";
import { dataView, DEFAULT_DATA_LEVEL, jobDataLevel, mayReceive, providerRefusal, type DataLevel, type DataView, type ProviderRule } from "./data-policy.js";
import { estimateFailedCall, type EstimatedUse } from "./failed-calls.js";
import { CHAT_MAX_TOKENS, TURN_MAX_TOKENS, type AgentMessage, type ChatFn, type ChatRequest, type TurnFn, type TurnRequest, type Usage } from "./llm.js";
import { outgoingMessages } from "./outgoing.js";
import type { ModelSettings, ProviderConfig, Role } from "./config.js";
import type { Model } from "./registry.js";

export const OWNER_NAME = "owner";

export interface BudgetNotice {
  scope: string;
  limit: LimitKey;
  phase: "warning" | "reached";
  used: number;
  of: number;
}

export interface Job {
  data: DataLevel;
  by: string;
  ref: string;
  onBudget?: (notice: BudgetNotice) => void;
  project?: string;
  providers?: ProviderRule;
  budget?: TaskBudget;
  cloudModel?: CloudConsent;
}

export type JobSource = Job | (() => Job);

const currentJob = (source: JobSource): Job => (typeof source === "function" ? source() : source);

export interface GuardSettings {
  dataPolicy: DataLevel;
  budgets: BudgetSettings;
}

export const OPEN_GUARD: GuardSettings = { dataPolicy: DEFAULT_DATA_LEVEL, budgets: NO_BUDGETS };

export type BudgetState = "ok" | "warning" | "over";

export interface ScopeStatus {
  limits: Limits;
  month: Totals;
  day: Totals;
  state: BudgetState;
}

export interface BudgetStatus {
  dataPolicy: DataLevel;
  warnAt: number;
  onLimit: BudgetSettings["onLimit"];
  overall: ScopeStatus;
  providers: Record<string, ScopeStatus>;
  tokens: Record<string, ScopeStatus>;
  ledgerProblem: string | null;
}

export class GuardRefusal extends Error {
  constructor(
    message: string,
    readonly kind: "data" | "budget",
  ) {
    super(message);
    this.name = "GuardRefusal";
  }
}

type Destination = Pick<Model, "id" | "provider" | "data" | "price">;

type ScopeLimits = Partial<Record<LimitKey, number>>;

interface Scope {
  name: string;
  limits: ScopeLimits;
  match: (entry: UsageEntry) => boolean;
  job?: string;
}

const SMALLEST_SHOWN_SPEND = 0.01;

const THIS_TASK = "this task";

const SUBSCRIPTION_PROVIDER = "subscription";

const LIMIT_WORDS: Record<LimitKey, string> = {
  monthly: "monthly budget",
  daily: "daily budget",
  monthlyTokens: "monthly token limit",
  dailyTokens: "daily token limit",
  taskSpend: "spend budget",
  taskTokens: "token budget",
};

const hasLimits = (limits: ScopeLimits | undefined): limits is ScopeLimits => limits !== undefined && EVERY_LIMIT_KEY.some((key) => limits[key] !== undefined);

const amount = (key: LimitKey, value: number) => (isSpendLimit(key) ? value.toFixed(2) : String(value));

export function isFree(model: Destination): boolean {
  if (model.price !== undefined) return isFreePrice(model.price);
  return model.provider === SUBSCRIPTION_PROVIDER || model.data === "local-only";
}

const ADAPTERS_WITHOUT_COST: ProviderConfig["kind"][] = ["anthropic", "google", "bedrock", "vertex", "foundry"];

export function unmeteredSpendLimits(providers: ProviderConfig[], budgets: BudgetSettings, models: Record<string, ModelSettings> = {}): string[] {
  const hasPricedModel = (p: ProviderConfig) => Object.entries(models).some(([id, settings]) => id.startsWith(`${p.id}/`) && settings?.price !== undefined);
  const unmetered = providers.filter((p) => ADAPTERS_WITHOUT_COST.includes(p.kind) && p.price === undefined && !hasPricedModel(p));
  const hasSpendLimit = (limits: Limits | undefined) => limits !== undefined && LIMIT_KEYS.some((key) => isSpendLimit(key) && limits[key] !== undefined);
  const notice = (p: ProviderConfig, where: string) => `budgets: ${where} cannot count the spend of provider ${p.id}: its ${p.kind} adapter reports tokens but no cost and no price is set, so its calls count as unknown cost and a spend limit does not stop them. Set price on the provider or its models`;
  return unmetered.flatMap((p) => [
    ...(hasSpendLimit(budgets.providers[p.id]) ? [notice(p, `the spend limit on providers.${p.id}`)] : []),
    ...(hasSpendLimit(budgets) ? [notice(p, "the overall spend limit")] : []),
  ]);
}

const tokenKey = (name: string): string => name.toLowerCase();

function costOf(model: Destination, usage: Usage | undefined, inputTokens: number | null, outputTokens: number | null): { cost: number | null; costFrom: CostSource | null } {
  const reported = usage?.cost;
  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) return { cost: reported, costFrom: "provider" };
  if (isFree(model)) return { cost: 0, costFrom: "free" };
  const priced = pricedCost(model.price, inputTokens, outputTokens, { read: tokenCount(usage?.cacheReadTokens) ?? 0, write: tokenCount(usage?.cacheWriteTokens) ?? 0 });
  return priced === null ? { cost: null, costFrom: null } : { cost: priced, costFrom: "price" };
}

const tokenCount = (value: number | undefined): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

export type ProjectBudgets = (project: string) => Limits | undefined;
export type ProjectProviders = (project: string) => ProviderRule | undefined;

export class Guard {
  readonly ledger: UsageLedger;
  private projectBudgets: ProjectBudgets = () => undefined;
  private projectProviders: ProjectProviders = () => undefined;
  private hide: ((text: string) => string) | undefined;

  constructor(
    private models: () => Model[],
    private settings: GuardSettings = OPEN_GUARD,
    ledgerFile: string | null = null,
    private now: () => number = Date.now,
  ) {
    this.ledger = new UsageLedger(ledgerFile, now);
  }

  viewFor(level: DataLevel, providers?: ProviderRule): DataView {
    return dataView(level, this.settings.dataPolicy, providers);
  }

  jobLevel(requested: DataLevel | undefined, byOwner: boolean, base: DataLevel = this.settings.dataPolicy): DataLevel {
    return jobDataLevel(base, requested, byOwner);
  }

  get installLevel(): DataLevel {
    return this.settings.dataPolicy;
  }

  useProjectBudgets(budgets: ProjectBudgets): void {
    this.projectBudgets = budgets;
  }

  useProjectProviders(providers: ProjectProviders): void {
    this.projectProviders = providers;
  }

  private providerRefusal(model: Destination, job: Job): string | null {
    const own = providerRefusal(job.providers, model);
    if (own) return `this job has a provider rule, and ${own}`;
    const inProject = job.project === undefined ? null : providerRefusal(this.projectProviders(job.project), model);
    return inProject ? `the project ${job.project} has a provider rule, and ${inProject}` : null;
  }

  private destination(provider: string, name: string): Destination {
    return this.models().find((m) => m.provider === provider && m.name === name) ?? { id: `${provider}/${name}`, provider, data: DEFAULT_DATA_LEVEL };
  }

  private scopes(provider: string, { by, project, ref, budget }: Job): Scope[] {
    const budgets = this.settings.budgets;
    const scopes: Scope[] = [{ name: "overall", limits: budgets, match: () => true }];
    const forProvider = this.limitsOf(budgets.providers, provider);
    if (hasLimits(forProvider)) scopes.push({ name: `provider ${provider}`, limits: forProvider, match: (e) => e.provider === provider });
    const forToken = by === OWNER_NAME ? undefined : this.limitsOf(budgets.tokens, tokenKey(by));
    if (hasLimits(forToken)) scopes.push({ name: `token ${by}`, limits: forToken, match: (e) => tokenKey(e.by) === tokenKey(by) });
    const forProject = project === undefined ? undefined : this.projectBudgets(project);
    if (hasLimits(forProject)) scopes.push({ name: `project ${project}`, limits: forProject, match: (e) => e.project === project });
    if (budget) scopes.push({ name: THIS_TASK, limits: { taskSpend: budget.spend, taskTokens: budget.tokens }, match: (e) => e.job === ref, job: ref });
    return scopes;
  }

  private totals(scope: Scope, key: LimitKey): Totals {
    if (scope.job !== undefined && isTaskLimit(key)) return this.ledger.ofJob(scope.job);
    const at = this.now();
    return totalsOf(this.ledger.since(isMonthlyLimit(key) ? monthStart(at) : dayStart(at), scope.match));
  }

  private used(scope: Scope, key: LimitKey): number {
    const totals = this.totals(scope, key);
    return isSpendLimit(key) ? totals.spend : totals.tokens;
  }

  private uncountedCalls(scope: Scope, key: LimitKey): string | null {
    if (!isTaskLimit(key)) return null;
    const totals = this.totals(scope, key);
    const calls = isSpendLimit(key) ? totals.unknownCost : totals.unknownTokens;
    return calls ? `${calls} earlier call${calls === 1 ? "" : "s"} had no known ${isSpendLimit(key) ? "cost" : "tokens"}` : null;
  }

  private budgetRefusal(model: Destination, job: Job): string | null {
    const by = job.by;
    const freeStillRuns = this.settings.budgets.onLimit === "fallback" && isFree(model);
    for (const scope of this.scopes(model.provider, job)) {
      for (const key of EVERY_LIMIT_KEY) {
        const limit = scope.limits[key];
        if (limit === undefined || (isSpendLimit(key) && freeStillRuns)) continue;
        const uncounted = this.uncountedCalls(scope, key);
        if (uncounted) return `the ${LIMIT_WORDS[key]} for ${scope.name} (${amount(key, limit)}) cannot be kept: ${uncounted}`;
        const used = this.used(scope, key);
        if (used < limit) continue;
        if (!this.shownTo(scope, by)) return `the ${LIMIT_WORDS[key]} for ${scope.name} is used up`;
        return `the ${LIMIT_WORDS[key]} for ${scope.name} (${amount(key, limit)}) is used up (${amount(key, used)} used)`;
      }
    }
    return null;
  }

  private shownTo(scope: Scope, by: string): boolean {
    return by === OWNER_NAME || scope.name === `token ${by}` || scope.job !== undefined;
  }

  refusal(model: Destination, job: Job): { kind: GuardRefusal["kind"]; reason: string } | null {
    if (!mayReceive(model.data, job.data) && !consentCovers(job.cloudModel, model)) return { kind: "data", reason: `this job's data policy is ${job.data}, and ${model.id} is marked ${model.data}` };
    const provider = this.providerRefusal(model, job);
    if (provider) return { kind: "data", reason: provider };
    const budget = this.budgetRefusal(model, job);
    return budget ? { kind: "budget", reason: budget } : null;
  }

  refusedForLevelOnly(model: Destination, job: Job): boolean {
    return !mayReceive(model.data, job.data) && this.refusal(model, { ...job, cloudModel: consentTo(model, "task") }) === null;
  }

  barred(job: Job): string[] {
    return this.models().filter((m) => this.refusal(m, job)).map((m) => m.id);
  }

  check(model: Destination, job: Job): void {
    const refused = this.refusal(model, job);
    if (refused) throw new GuardRefusal(`Not sent to ${model.id}: ${refused.reason}.`, refused.kind);
  }

  explain(job: Job, role: Role): string {
    const reasons = [...new Set(this.models().filter((m) => m.online && m.roles.includes(role)).flatMap((m) => {
      const refused = this.refusal(m, job);
      return refused ? [refused.reason] : [];
    }))];
    if (!reasons.length) return `No ${role} model is online. Check the providers in config.yaml.`;
    return `No ${role} model may take this job: ${reasons.join("; ")}.`;
  }

  record(model: Destination, job: Job, usage: Usage | undefined): void {
    const inputTokens = tokenCount(usage?.inputTokens);
    const outputTokens = tokenCount(usage?.outputTokens);
    this.addEntry(model, job, { inputTokens, outputTokens, ...costOf(model, usage, inputTokens, outputTokens) });
  }

  private recordFailed(model: Destination, job: Job, used: EstimatedUse | null): void {
    if (!job.budget || !used) return;
    const tokens = used.inputTokens + used.outputTokens;
    const rate = this.ledger.costPerToken(model.id);
    const cost = costOf(model, undefined, used.inputTokens, used.outputTokens).cost ?? (rate === null ? null : rate * tokens);
    this.addEntry(model, job, { inputTokens: null, outputTokens: null, cost: null, costFrom: null, estimate: { tokens, cost } });
  }

  private addEntry(model: Destination, job: Job, used: Pick<UsageEntry, "inputTokens" | "outputTokens" | "cost" | "costFrom" | "estimate">): void {
    const entry: UsageEntry = { at: new Date(this.now()).toISOString(), provider: model.provider, model: model.id, by: job.by, job: job.ref, ...used, ...(job.project === undefined ? {} : { project: job.project }) };
    const scopes = this.scopes(model.provider, job);
    const before = scopes.map((scope) => EVERY_LIMIT_KEY.map((key) => this.used(scope, key)));
    this.ledger.add(entry);
    if (!job.onBudget) return;
    scopes.forEach((scope, i) => {
      if (!this.shownTo(scope, job.by)) return;
      EVERY_LIMIT_KEY.forEach((key, k) => {
        const limit = scope.limits[key];
        if (limit === undefined) return;
        const was = before[i]![k]!;
        const now = this.used(scope, key);
        const crossed = (line: number) => was < line && now >= line;
        const phase = crossed(limit) ? "reached" : crossed(limit * this.settings.budgets.warnAt) ? "warning" : null;
        if (phase) job.onBudget!({ scope: scope.name, limit: key, phase, used: now, of: limit });
      });
    });
  }

  likelyCost(model: Destination, job: Job): string {
    if (isFree(model)) return "none, this model is free";
    const earlier = this.ledger.averageCostOfJobs((e) => e.model === model.id && e.by === job.by && e.job !== job.ref);
    if (earlier) return `${earlier.cost < SMALLEST_SHOWN_SPEND ? `under ${SMALLEST_SHOWN_SPEND}` : `about ${amount("monthly", earlier.cost)}`}, the average of ${earlier.jobs} earlier job${earlier.jobs === 1 ? "" : "s"} on it this month, in the provider's billing currency`;
    if (model.price) return `no earlier job on it this month to go by; the price is ${model.price.input} per million input tokens and ${model.price.output} per million output tokens, in the provider's billing currency`;
    return "unknown, this model has no price set";
  }

  useSecretMask(hide: (text: string) => string): void {
    this.hide = hide;
  }

  private masked(messages: AgentMessage[]): AgentMessage[] {
    const { hide } = this;
    if (!hide) return messages;
    return messages.map((message) => ({
      ...message,
      ...(typeof message.content === "string" ? { content: hide(message.content) } : {}),
      ...("toolCalls" in message ? { toolCalls: message.toolCalls.map((call) => ({ ...call, arguments: hide(call.arguments) })) } : {}),
      ...("notes" in message && message.notes ? { notes: { ...message.notes, text: hide(message.notes.text) } } : {}),
    }) as AgentMessage);
  }

  private async metered<R extends ChatRequest | TurnRequest, T>(model: Destination, job: Job, req: R, defaultMaxTokens: number, call: (req: R) => Promise<T>, usageIn: (result: T) => Usage | undefined): Promise<T> {
    let reported: Usage | undefined;
    const onUsage = (usage: Usage) => {
      reported = usage;
      req.onUsage?.(usage);
    };
    const sent = { ...req, messages: this.masked(outgoingMessages<AgentMessage>(model, job.data, req.messages)), onUsage } as R;
    let result: T;
    try {
      result = await call(sent);
    } catch (e) {
      if (reported) this.record(model, job, reported);
      else this.recordFailed(model, job, estimateFailedCall(e, sent, defaultMaxTokens));
      throw e;
    }
    this.record(model, job, usageIn(result) ?? reported);
    return result;
  }

  chatFn(chat: ChatFn, jobSource: JobSource): ChatFn {
    return async (req) => {
      const job = currentJob(jobSource);
      const model = this.destination(req.provider.id, req.model);
      this.check(model, job);
      return this.metered(model, job, req, CHAT_MAX_TOKENS, chat, () => undefined);
    };
  }

  turnFn(turn: TurnFn, jobSource: JobSource): TurnFn {
    return async (req) => {
      const job = currentJob(jobSource);
      const model = this.destination(req.provider.id, req.model);
      this.check(model, job);
      return this.metered(model, job, req, TURN_MAX_TOKENS, turn, (result) => result.usage);
    };
  }

  private scopeStatus(limits: Limits, match: (entry: UsageEntry) => boolean): ScopeStatus {
    const at = this.now();
    const month = totalsOf(this.ledger.since(monthStart(at), match));
    const day = totalsOf(this.ledger.since(dayStart(at), match));
    const usedFor = (key: LimitKey) => {
      const totals = isMonthlyLimit(key) ? month : day;
      return isSpendLimit(key) ? totals.spend : totals.tokens;
    };
    let state: BudgetState = "ok";
    for (const key of LIMIT_KEYS) {
      const limit = limits[key];
      if (limit === undefined) continue;
      if (usedFor(key) >= limit) return { limits, month, day, state: "over" };
      if (usedFor(key) >= limit * this.settings.budgets.warnAt) state = "warning";
    }
    return { limits, month, day, state };
  }

  private limitsOf(record: Record<string, Limits>, name: string): Limits {
    return Object.hasOwn(record, name) ? record[name]! : {};
  }

  status(): BudgetStatus {
    const budgets = this.settings.budgets;
    const month = this.ledger.since(monthStart(this.now()));
    const providerNames = new Set([...Object.keys(budgets.providers), ...month.map((e) => e.provider)]);
    const tokenNames = new Set([...Object.keys(budgets.tokens), ...month.map((e) => tokenKey(e.by)).filter((by) => by !== OWNER_NAME)]);
    const { providers: _providers, tokens: _tokens, warnAt, onLimit, ...overall } = budgets;
    return {
      dataPolicy: this.settings.dataPolicy,
      warnAt,
      onLimit,
      overall: this.scopeStatus(overall, () => true),
      providers: Object.fromEntries([...providerNames].sort().map((id) => [id, this.scopeStatus(this.limitsOf(budgets.providers, id), (e) => e.provider === id)])),
      tokens: Object.fromEntries([...tokenNames].sort().map((name) => [name, this.scopeStatus(this.limitsOf(budgets.tokens, name), (e) => tokenKey(e.by) === name)])),
      ledgerProblem: this.ledger.problem,
    };
  }

  usageOfProject(project: string): ScopeStatus {
    return this.scopeStatus(this.projectBudgets(project) ?? {}, (e) => e.project === project);
  }

  usageOf(by: string): ScopeStatus & { token: string } {
    if (by === OWNER_NAME) return { token: by, ...this.scopeStatus({}, (e) => e.by === OWNER_NAME) };
    return { token: by, ...this.scopeStatus(this.limitsOf(this.settings.budgets.tokens, tokenKey(by)), (e) => tokenKey(e.by) === tokenKey(by)) };
  }
}
