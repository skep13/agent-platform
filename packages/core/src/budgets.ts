import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

const PRICE_KEYS = ["input", "output", "cacheRead", "cacheWrite"];

export const LIMIT_KEYS = ["monthly", "daily", "monthlyTokens", "dailyTokens"] as const;

type PeriodLimitKey = (typeof LIMIT_KEYS)[number];

export const TASK_LIMIT_KEYS = ["taskSpend", "taskTokens"] as const;

export type TaskLimitKey = (typeof TASK_LIMIT_KEYS)[number];

export type LimitKey = PeriodLimitKey | TaskLimitKey;

export const EVERY_LIMIT_KEY: LimitKey[] = [...LIMIT_KEYS, ...TASK_LIMIT_KEYS];

export interface TaskBudget {
  spend?: number;
  tokens?: number;
}

export type Limits = Partial<Record<PeriodLimitKey, number>>;

export type OnLimit = "fallback" | "refuse";

export const ON_LIMIT: OnLimit[] = ["fallback", "refuse"];

export interface BudgetSettings extends Limits {
  warnAt: number;
  onLimit: OnLimit;
  providers: Record<string, Limits>;
  tokens: Record<string, Limits>;
}

export const DEFAULT_WARN_AT = 0.8;

export const NO_BUDGETS: BudgetSettings = { warnAt: DEFAULT_WARN_AT, onLimit: "fallback", providers: {}, tokens: {} };

const SPEND_KEYS: LimitKey[] = ["monthly", "daily", "taskSpend"];
const BUDGET_KEYS = [...LIMIT_KEYS, "warnAt", "onLimit", "providers", "tokens"];
const TOKENS_PER_PRICE_UNIT = 1_000_000;
const TOKEN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const isSpendLimit = (key: LimitKey): boolean => SPEND_KEYS.includes(key);

export const isMonthlyLimit = (key: LimitKey): boolean => key === "monthly" || key === "monthlyTokens";

function settingsMap(raw: unknown, name: string): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${name} must be a settings map`);
  return raw as Record<string, unknown>;
}

export const isTaskLimit = (key: LimitKey): key is TaskLimitKey => (TASK_LIMIT_KEYS as readonly string[]).includes(key);

const isLimitAmount = (key: LimitKey, value: unknown): value is number =>
  isSpendLimit(key) ? typeof value === "number" && Number.isFinite(value) && value >= 0 : Number.isSafeInteger(value) && (value as number) >= 0;

const amountWords = (key: LimitKey): string => (isSpendLimit(key) ? "an amount of 0 or more" : "a whole number of tokens, 0 or more");

export function readTaskBudget(raw: unknown, name: string): TaskBudget | undefined {
  if (raw === undefined) return undefined;
  const isMap = typeof raw === "object" && raw !== null && !Array.isArray(raw);
  const given = Object.entries(isMap ? raw : {});
  if (!given.length || given.some(([key]) => key !== "spend" && key !== "tokens")) throw new Error(`${name} must be { "spend": 0.5 }, { "tokens": 200000 } or both`);
  for (const [key, value] of given) {
    const limit = key === "spend" ? "taskSpend" : "taskTokens";
    if (!isLimitAmount(limit, value)) throw new Error(`${name}.${key} must be ${amountWords(limit)}`);
  }
  return Object.fromEntries(given) as TaskBudget;
}

export function readLimits(raw: unknown, name: string, extraKeys: string[] = []): Limits {
  const given = settingsMap(raw, name);
  const allowed = [...LIMIT_KEYS, ...extraKeys];
  const unknown = Object.keys(given).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new Error(`${name}.${unknown} is not a known setting (expected ${allowed.join(", ")})`);
  const limits: Limits = {};
  for (const key of LIMIT_KEYS) {
    const value = given[key];
    if (value === undefined || value === null) continue;
    if (!isLimitAmount(key, value)) throw new Error(`${name}.${key} must be ${amountWords(key)}`);
    limits[key] = value;
  }
  return limits;
}

function readNamedLimits(raw: unknown, name: string, isKnown: (key: string) => string | null, keyOf: (key: string) => string = (key) => key): Record<string, Limits> {
  const given = settingsMap(raw, name);
  const read: Record<string, Limits> = {};
  for (const [key, value] of Object.entries(given)) {
    const problem = isKnown(key);
    if (problem) throw new Error(`${name}.${key} ${problem}`);
    if (Object.hasOwn(read, keyOf(key))) throw new Error(`${name}.${key} is given twice (names are not case-sensitive)`);
    read[keyOf(key)] = readLimits(value, `${name}.${key}`);
  }
  return read;
}

export function normalizeBudgets(raw: unknown, providerIds: string[]): BudgetSettings {
  const given = settingsMap(raw, "budgets");
  const limits = readLimits(given, "budgets", BUDGET_KEYS.filter((key) => !LIMIT_KEYS.includes(key as PeriodLimitKey)));
  const warnAt = given.warnAt ?? DEFAULT_WARN_AT;
  if (typeof warnAt !== "number" || !(warnAt > 0 && warnAt <= 1)) throw new Error("budgets.warnAt must be a fraction above 0 and up to 1, such as 0.8");
  const onLimit = given.onLimit ?? NO_BUDGETS.onLimit;
  if (!ON_LIMIT.includes(onLimit as OnLimit)) throw new Error(`budgets.onLimit must be ${ON_LIMIT.map((o) => `"${o}"`).join(" or ")}`);
  return {
    ...limits,
    warnAt,
    onLimit: onLimit as OnLimit,
    providers: readNamedLimits(given.providers, "budgets.providers", (id) => (providerIds.includes(id) ? null : `names no provider in providers (known: ${providerIds.join(", ") || "none"})`)),
    tokens: readNamedLimits(given.tokens, "budgets.tokens", (token) => (TOKEN_NAME.test(token) && token.toLowerCase() !== "owner" ? null : "is not a token name (letters, digits, . _ and -, not owner)"), (token) => token.toLowerCase()),
  };
}

export function readPrice(raw: unknown, name: string): Price | undefined {
  if (raw === undefined || raw === null) return undefined;
  const given = settingsMap(raw, name);
  const isAmount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const isOptionalAmount = (value: unknown) => value === undefined || isAmount(value);
  if (Object.keys(given).some((key) => !PRICE_KEYS.includes(key)) || !isAmount(given.input) || !isAmount(given.output) || !isOptionalAmount(given.cacheRead) || !isOptionalAmount(given.cacheWrite)) {
    throw new Error(`${name} must be { input, output }: the price per million input and output tokens, 0 or more, with cacheRead and cacheWrite when cached input has its own price`);
  }
  return { ...given } as unknown as Price;
}

export const isFreePrice = (price: Price | undefined): boolean => price !== undefined && [price.input, price.output, price.cacheRead ?? 0, price.cacheWrite ?? 0].every((amount) => amount === 0);

export interface CachedInput {
  read: number;
  write: number;
}

export function pricedCost(price: Price | undefined, inputTokens: number | null, outputTokens: number | null, cached: CachedInput = { read: 0, write: 0 }): number | null {
  if (!price || inputTokens === null || outputTokens === null) return null;
  const uncached = Math.max(0, inputTokens - cached.read - cached.write);
  const input = uncached * price.input + cached.read * (price.cacheRead ?? price.input) + cached.write * (price.cacheWrite ?? price.input);
  return (input + outputTokens * price.output) / TOKENS_PER_PRICE_UNIT;
}

export type CostSource = "provider" | "price" | "free";

export interface UsageEntry {
  at: string;
  provider: string;
  model: string;
  by: string;
  job: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cost: number | null;
  costFrom: CostSource | null;
  project?: string;
  estimate?: { tokens: number; cost: number | null };
}

export interface Totals {
  calls: number;
  spend: number;
  unknownCost: number;
  tokens: number;
  unknownTokens: number;
}

export function monthStart(at: number): number {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function dayStart(at: number): number {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

const isCount = (value: unknown) => value === null || (Number.isSafeInteger(value) && (value as number) >= 0);
const isCost = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);

function isEstimate(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { tokens, cost } = value as Record<string, unknown>;
  return tokens !== null && isCount(tokens) && isCost(cost);
}

function isEntry(value: unknown): value is UsageEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.at === "string" && Number.isFinite(Date.parse(e.at)) &&
    typeof e.provider === "string" && typeof e.model === "string" && typeof e.by === "string" && typeof e.job === "string" &&
    isCount(e.inputTokens) && isCount(e.outputTokens) && isCost(e.cost) &&
    (e.costFrom === null || e.costFrom === "provider" || e.costFrom === "price" || e.costFrom === "free") &&
    (e.project === undefined || typeof e.project === "string") &&
    (e.estimate === undefined || isEstimate(e.estimate))
  );
}

const noTotals = (): Totals => ({ calls: 0, spend: 0, unknownCost: 0, tokens: 0, unknownTokens: 0 });

function count(totals: Totals, e: UsageEntry): Totals {
  totals.calls++;
  if (e.estimate) {
    totals.tokens += e.estimate.tokens;
    if (e.estimate.cost === null) totals.unknownCost++;
    else totals.spend += e.estimate.cost;
    return totals;
  }
  if (e.cost === null) totals.unknownCost++;
  else totals.spend += e.cost;
  if (e.inputTokens === null && e.outputTokens === null) totals.unknownTokens++;
  else totals.tokens += (e.inputTokens ?? 0) + (e.outputTokens ?? 0);
  return totals;
}

export function totalsOf(entries: UsageEntry[]): Totals {
  return entries.reduce(count, noTotals());
}

const LEDGER_MODE = 0o600;

export class UsageLedger {
  private entries: UsageEntry[] = [];
  private jobs = new Map<string, Totals>();
  private endsMidLine = false;
  problem: string | null = null;

  constructor(private file: string | null, private now: () => number = Date.now) {
    if (!file || !existsSync(file)) return;
    this.makePrivate(file);
    this.load(file);
  }

  private makePrivate(file: string): void {
    try {
      chmodSync(file, LEDGER_MODE);
    } catch (e) {
      this.problem = `${file} could not be made private (${e instanceof Error ? e.message : String(e)})`;
      console.warn(this.problem);
    }
  }

  private load(file: string): void {
    const from = monthStart(this.now());
    let unreadable = 0;
    const text = readFileSync(file, "utf8");
    this.endsMidLine = text.length > 0 && !text.endsWith("\n");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
      if (!isEntry(parsed)) {
        unreadable++;
        continue;
      }
      this.countForJob(parsed);
      if (!parsed.estimate && Date.parse(parsed.at) >= from) this.entries.push(parsed);
    }
    if (unreadable) this.problem = `${unreadable} line${unreadable === 1 ? "" : "s"} of ${file} could not be read, so ${unreadable === 1 ? "it is" : "they are"} not counted in spend and usage`;
  }

  private countForJob(entry: UsageEntry): void {
    this.jobs.set(entry.job, count(this.jobs.get(entry.job) ?? noTotals(), entry));
  }

  ofJob(job: string): Totals {
    return this.jobs.get(job) ?? noTotals();
  }

  add(entry: UsageEntry): void {
    this.countForJob(entry);
    const from = monthStart(this.now());
    if (this.entries.length && Date.parse(this.entries[0]!.at) < from) this.entries = this.entries.filter((e) => Date.parse(e.at) >= from);
    if (!entry.estimate) this.entries.push(entry);
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, `${this.endsMidLine ? "\n" : ""}${JSON.stringify(entry)}\n`, { mode: LEDGER_MODE });
      this.endsMidLine = false;
    } catch (e) {
      this.problem = `Usage could not be saved to ${this.file} (${e instanceof Error ? e.message : String(e)}); it is counted until the core restarts`;
      console.warn(this.problem);
    }
  }

  averageCostOfJobs(match: (entry: UsageEntry) => boolean): { cost: number; jobs: number } | null {
    const byJob = new Map<string, Totals>();
    for (const e of this.since(monthStart(this.now()), match)) byJob.set(e.job, count(byJob.get(e.job) ?? noTotals(), e));
    const known = [...byJob.values()].filter((t) => t.unknownCost === 0);
    return known.length ? { cost: known.reduce((sum, t) => sum + t.spend, 0) / known.length, jobs: known.length } : null;
  }

  costPerToken(model: string): number | null {
    const known = this.since(monthStart(this.now()), (e) => e.model === model && e.cost !== null && e.inputTokens !== null && e.outputTokens !== null);
    const { spend, tokens } = totalsOf(known);
    return tokens > 0 ? spend / tokens : null;
  }

  since(at: number, match: (entry: UsageEntry) => boolean = () => true): UsageEntry[] {
    return this.entries.filter((e) => Date.parse(e.at) >= at && match(e));
  }
}
