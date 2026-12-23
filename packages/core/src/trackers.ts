export type TrackerKind = "mlflow" | "wandb" | "tensorboard";

export const TRACKER_KINDS: TrackerKind[] = ["mlflow", "wandb", "tensorboard"];

export type RunState = "running" | "finished" | "failed" | "stopped" | "unknown";

export interface MetricPoint {
  step: number;
  value: number;
}

export interface RunSnapshot {
  state: RunState;
  metrics: Record<string, MetricPoint[]>;
  params: Record<string, string>;
}

export interface TrackerSettings {
  mlflow: { url: string; tokenEnv: string | null } | null;
  wandb: { url: string; apiKeyEnv: string } | null;
  tensorboard: { url: string } | null;
}

export const NO_TRACKERS: TrackerSettings = { mlflow: null, wandb: null, tensorboard: null };

export interface Tracker {
  readonly kind: TrackerKind;
  read(ref: string): Promise<RunSnapshot>;
  ping(): Promise<string>;
}

export class TrackerError extends Error {}

export const emptyMap = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

export const MAX_METRICS = 20;
export const MAX_POINTS = 500;
const REQUEST_TIMEOUT_MS = 15_000;
const ERROR_CHARS = 200;
const WANDB_DEFAULT_URL = "https://api.wandb.ai";
const WANDB_SAMPLES = MAX_POINTS;
const MLFLOW_STATES: Record<string, RunState> = { RUNNING: "running", SCHEDULED: "running", FINISHED: "finished", FAILED: "failed", KILLED: "stopped" };
const WANDB_STATES: Record<string, RunState> = { running: "running", pending: "running", finished: "finished", crashed: "failed", failed: "failed", killed: "stopped" };
const WANDB_REF = /^([\w.-]+)\/([\w.-]+)\/([\w.-]+)$/;
const WANDB_RUN_QUERY = `query AnnexRun($entity: String!, $project: String!, $name: String!, $samples: Int!) {
  project(name: $project, entityName: $entity) {
    run(name: $name) { name state config summaryMetrics history(samples: $samples) }
  }
}`;
const WANDB_VIEWER_QUERY = "query AnnexViewer { viewer { username } }";

type Fetch = typeof fetch;

const trimmed = (url: string): string => url.replace(/\/+$/, "");

const hidden = (text: string, secret: string | null): string => (secret ? text.split(secret).join("***") : text);

async function getJson<T>(fetchFn: Fetch, kind: TrackerKind, url: string, init: RequestInit, secret: string | null): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (e) {
    throw new TrackerError(`${kind} could not be reached: ${hidden(e instanceof Error ? e.message : String(e), secret)}`);
  }
  if (!res.ok) throw new TrackerError(`${kind} answered HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (check the key or token)" : ""}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new TrackerError(`${kind} sent something that is not JSON`);
  }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function tail(points: MetricPoint[]): MetricPoint[] {
  return points.sort((a, b) => a.step - b.step).slice(-MAX_POINTS);
}

function paramText(value: unknown): string {
  return (typeof value === "string" ? value : JSON.stringify(value) ?? "").slice(0, ERROR_CHARS);
}

function mlflowValue(stored: unknown): number {
  const value = Number(stored);
  return Math.abs(value) === Number.MAX_VALUE ? Math.sign(value) * Number.POSITIVE_INFINITY : value;
}

export class MlflowTracker implements Tracker {
  readonly kind = "mlflow";

  constructor(
    private readonly url: string,
    private readonly token: string | null,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private get<T>(path: string): Promise<T> {
    const headers: Record<string, string> = this.token ? { authorization: `Bearer ${this.token}` } : {};
    return getJson<T>(this.fetchFn, this.kind, `${trimmed(this.url)}${path}`, { headers }, this.token);
  }

  async ping(): Promise<string> {
    await this.get("/api/2.0/mlflow/experiments/search?max_results=1");
    return `MLflow answers at ${this.url}`;
  }

  async read(runId: string): Promise<RunSnapshot> {
    type MlflowRun = { run?: { info?: { status?: string }; data?: { metrics?: { key: string }[]; params?: { key: string; value: string }[] } } };
    const found = await this.get<MlflowRun>(`/api/2.0/mlflow/runs/get?run_id=${encodeURIComponent(runId)}`);
    if (!found.run) throw new TrackerError(`MLflow has no run ${runId}`);
    const keys = [...new Set((found.run.data?.metrics ?? []).map((m) => m.key))].slice(0, MAX_METRICS);
    const metrics = emptyMap<MetricPoint[]>();
    for (const key of keys) {
      const history = await this.get<{ metrics?: { value: unknown; step?: unknown }[] }>(`/api/2.0/mlflow/metrics/get-history?run_id=${encodeURIComponent(runId)}&metric_key=${encodeURIComponent(key)}`);
      metrics[key] = tail((history.metrics ?? []).map((m) => ({ step: Number(m.step ?? 0), value: mlflowValue(m.value) })));
    }
    const params = emptyMap<string>();
    for (const p of found.run.data?.params ?? []) params[p.key] = paramText(p.value);
    return { state: MLFLOW_STATES[found.run.info?.status ?? ""] ?? "unknown", metrics, params };
  }
}

export class WandbTracker implements Tracker {
  readonly kind = "wandb";

  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private query<T>(query: string, variables: Record<string, unknown>): Promise<{ data?: T; errors?: { message?: string }[] }> {
    const auth = Buffer.from(`api:${this.apiKey}`).toString("base64");
    return getJson(this.fetchFn, this.kind, `${trimmed(this.url)}/graphql`, { method: "POST", headers: { authorization: `Basic ${auth}`, "content-type": "application/json" }, body: JSON.stringify({ query, variables }) }, this.apiKey);
  }

  private refused(errors: { message?: string }[] | undefined): void {
    if (errors?.length) throw new TrackerError(`Weights & Biases refused the query: ${hidden(errors[0]!.message ?? "unknown error", this.apiKey).slice(0, ERROR_CHARS)}`);
  }

  async ping(): Promise<string> {
    const answer = await this.query<{ viewer?: { username?: string } }>(WANDB_VIEWER_QUERY, {});
    this.refused(answer.errors);
    if (!answer.data?.viewer) throw new TrackerError("Weights & Biases did not accept the API key");
    return `Weights & Biases answers at ${this.url}`;
  }

  async read(ref: string): Promise<RunSnapshot> {
    const parts = WANDB_REF.exec(ref);
    if (!parts) throw new TrackerError(`A Weights & Biases run is named entity/project/run-id, not "${ref}"`);
    type WandbRun = { project?: { run?: { state?: string; config?: string; summaryMetrics?: string; history?: string[] } | null } | null };
    const answer = await this.query<WandbRun>(WANDB_RUN_QUERY, { entity: parts[1], project: parts[2], name: parts[3], samples: WANDB_SAMPLES });
    this.refused(answer.errors);
    const run = answer.data?.project?.run;
    if (!run) throw new TrackerError(`Weights & Biases has no run ${ref}`);
    return { state: WANDB_STATES[run.state ?? ""] ?? "unknown", metrics: wandbMetrics(run.history ?? []), params: wandbParams(run.config) };
  }
}

function parsedObject(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const NON_FINITE_WORDS = /(?<=[:,\[]\s*)(-?Infinity|NaN)(?=\s*[,}\]])/g;
const NON_FINITE: Record<string, number> = { NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY, "-Infinity": Number.NEGATIVE_INFINITY };

function historyRow(raw: string): Record<string, unknown> {
  const row = parsedObject(raw.replace(NON_FINITE_WORDS, '"$1"'));
  for (const [key, value] of Object.entries(row)) if (typeof value === "string" && value in NON_FINITE) row[key] = NON_FINITE[value];
  return row;
}

export function wandbMetrics(rows: string[]): Record<string, MetricPoint[]> {
  const metrics = emptyMap<MetricPoint[]>();
  for (const [index, raw] of rows.entries()) {
    const row = historyRow(raw);
    const step = finite(row._step) ? row._step : index;
    for (const [key, value] of Object.entries(row)) {
      if (key.startsWith("_") || typeof value !== "number") continue;
      if (!Object.hasOwn(metrics, key) && Object.keys(metrics).length >= MAX_METRICS) continue;
      (metrics[key] ??= []).push({ step, value });
    }
  }
  for (const key of Object.keys(metrics)) metrics[key] = tail(metrics[key]!);
  return metrics;
}

function wandbParams(config: string | undefined): Record<string, string> {
  const params = emptyMap<string>();
  for (const [key, entry] of Object.entries(parsedObject(config))) {
    if (key.startsWith("_")) continue;
    const value = entry && typeof entry === "object" && "value" in entry ? (entry as { value: unknown }).value : entry;
    params[key] = paramText(value);
  }
  return params;
}

export class TensorboardTracker implements Tracker {
  readonly kind = "tensorboard";

  constructor(
    private readonly url: string,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private get<T>(path: string): Promise<T> {
    return getJson<T>(this.fetchFn, this.kind, `${trimmed(this.url)}${path}`, {}, null);
  }

  async ping(): Promise<string> {
    await this.get("/data/runs");
    return `TensorBoard answers at ${this.url}`;
  }

  async read(run: string): Promise<RunSnapshot> {
    const tags = await this.get<Record<string, Record<string, unknown>>>("/data/plugin/scalars/tags");
    const ofRun = Object.hasOwn(tags, run) ? tags[run] : undefined;
    if (!ofRun) throw new TrackerError(`TensorBoard has no run "${run}"`);
    const metrics = emptyMap<MetricPoint[]>();
    for (const tag of Object.keys(ofRun).slice(0, MAX_METRICS)) {
      const rows = await this.get<unknown[]>(`/data/plugin/scalars/scalars?run=${encodeURIComponent(run)}&tag=${encodeURIComponent(tag)}`);
      metrics[tag] = tail(rows.filter((r): r is [number, number, number] => Array.isArray(r) && r.length >= 3).map(([, step, value]) => ({ step: Number(step), value: Number(value) })));
    }
    return { state: "unknown", metrics, params: emptyMap<string>() };
  }
}

export type TrackerSet = Partial<Record<TrackerKind, Tracker>>;

export function trackersFrom(settings: TrackerSettings, env: Record<string, string | undefined> = process.env, fetchFn: Fetch = fetch): { trackers: TrackerSet; problems: string[] } {
  const trackers: TrackerSet = {};
  const problems: string[] = [];
  if (settings.mlflow) trackers.mlflow = new MlflowTracker(settings.mlflow.url, settings.mlflow.tokenEnv ? env[settings.mlflow.tokenEnv]?.trim() || null : null, fetchFn);
  if (settings.wandb) {
    const key = env[settings.wandb.apiKeyEnv]?.trim();
    if (key) trackers.wandb = new WandbTracker(settings.wandb.url, key, fetchFn);
    else problems.push(`trackers.wandb: the environment variable ${settings.wandb.apiKeyEnv} is empty, so Weights & Biases runs cannot be read`);
  }
  if (settings.tensorboard) trackers.tensorboard = new TensorboardTracker(settings.tensorboard.url, fetchFn);
  return { trackers, problems };
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function readUrl(raw: unknown, where: string, fallback?: string): string {
  const value = raw === undefined ? fallback : raw;
  if (typeof value !== "string") throw new Error(`${where}.url must be an http or https address`);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${where}.url must be an http or https address`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${where}.url must be an http or https address`);
  if (parsed.username || parsed.password) throw new Error(`${where}.url must not hold a user name or password; use the key setting`);
  return trimmed(value);
}

function readEnvName(raw: unknown, where: string): string {
  if (typeof raw !== "string" || !ENV_NAME.test(raw)) throw new Error(`${where} must name an environment variable, like WANDB_API_KEY`);
  return raw;
}

function section(raw: unknown, where: string, keys: string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${where} must be a mapping`);
  const unknown = Object.keys(raw).filter((k) => !keys.includes(k));
  if (unknown.length) throw new Error(`${where} has unknown keys: ${unknown.join(", ")}`);
  return raw as Record<string, unknown>;
}

export function normalizeTrackers(raw: unknown): TrackerSettings {
  if (raw === undefined || raw === null) return NO_TRACKERS;
  const all = section(raw, "trackers", TRACKER_KINDS);
  const mlflow = all.mlflow === undefined ? null : section(all.mlflow, "trackers.mlflow", ["url", "tokenEnv"]);
  const wandb = all.wandb === undefined ? null : section(all.wandb, "trackers.wandb", ["url", "apiKeyEnv"]);
  const tensorboard = all.tensorboard === undefined ? null : section(all.tensorboard, "trackers.tensorboard", ["url"]);
  return {
    mlflow: mlflow ? { url: readUrl(mlflow.url, "trackers.mlflow"), tokenEnv: mlflow.tokenEnv === undefined ? null : readEnvName(mlflow.tokenEnv, "trackers.mlflow.tokenEnv") } : null,
    wandb: wandb ? { url: readUrl(wandb.url, "trackers.wandb", WANDB_DEFAULT_URL), apiKeyEnv: wandb.apiKeyEnv === undefined ? "WANDB_API_KEY" : readEnvName(wandb.apiKeyEnv, "trackers.wandb.apiKeyEnv") } : null,
    tensorboard: tensorboard ? { url: readUrl(tensorboard.url, "trackers.tensorboard") } : null,
  };
}
