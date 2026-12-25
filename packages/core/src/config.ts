import { randomBytes } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readlinkSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isMap, isSeq, parse, parseDocument } from "yaml";
import { PROVIDER_KINDS, ROLES, SKILLS, type ModelSettings, type ProviderConfig, type ProviderKind, type Role, type Skill } from "@agent-platform/registry";
import { CONTAINER_LIMITS, DEFAULT_CONTAINER, IMAGE_NAME, MEMORY_SIZE, RUNTIME_CHOICES, type ContainerSettings, type RuntimeChoice } from "./containers.js";
import { DEFAULT_GITHUB, ENV_NAME, REMOTE_NAME, REPO_SLUG, type GitHubSettings } from "./github.js";
import { AGING_LIMITS, DEFAULT_QUEUE, OVERFLOW_LIMITS, SLOT_LIMITS, type OverflowSettings, type QueueSettings } from "./queue.js";
import { replaceFile } from "./replace-file.js";
import { DEFAULT_STORAGE_BACKEND, STORAGE_BACKENDS, storageBackendFromEnvironment, type StorageBackend } from "./task-storage.js";
import { normalizeConnectors, type ConnectorSettings } from "./connector-config.js";
import { DEFAULT_SUBSCRIPTIONS, normalizeSubscriptions, unknownWorkerProblems, type SubscriptionConfig } from "./subscription-config.js";
import { NO_BUDGETS, normalizeBudgets, readPrice, type BudgetSettings } from "./budgets.js";
import { DEFAULT_DATA_LEVEL, readDataLevel, type DataLevel } from "./data-policy.js";
import { DEFAULT_UPLOAD_LIMITS, type UploadLimits } from "./uploads.js";
import { NO_TRACKERS, normalizeTrackers, type TrackerSettings } from "./trackers.js";
import { isCloudKind, normalizeCloudProvider } from "./cloud-providers.js";
import { DEFAULT_JOB_BROWSER, JOB_BROWSER_LIMITS, type JobBrowserSettings } from "./job-browser-policy.js";
import { DEFAULT_RUNS, normalizeQuietHours, normalizeRuns, normalizeWatchers, type QuietHours, type RunSettings, type WatcherSettings } from "./ops-config.js";

export { PROVIDER_KINDS, ROLES, SKILLS, type ModelSettings, type ProviderConfig, type ProviderKind, type Role, type Skill };

export const GOOGLE_DEFAULT_URL = "https://generativelanguage.googleapis.com";

export const ANTHROPIC_DEFAULT_URL = "https://api.anthropic.com";

const ANTHROPIC_PATH_ADDED_BY_SDK = /\/v1$/;

export interface SplitSettings {
  enabled: boolean;
  maxSubtasks: number;
  maxConcurrency: number;
}

export const SPLIT_LIMITS = {
  maxSubtasks: { min: 2, max: 12 },
  maxConcurrency: { min: 1, max: 16 },
};

export type AuthMode = "token" | "off";

export const AUTH_MODES: AuthMode[] = ["token", "off"];

export interface Config {
  connectors: ConnectorSettings;
  brand: { name: string };
  server: { host: string; port: number; allowedHosts: string[]; auth: AuthMode };
  tasks: {
    split: SplitSettings;
    /** A git repository that coding jobs work on in their own worktree. Unset: no coding agent. */
    workspace: string | null;
    /** More repositories a client may choose by name. The workspace is always allowed. */
    repos: string[];
    container: ContainerSettings;
    github: GitHubSettings;
    queue: QueueSettings;
    uploads: UploadLimits;
  };
  dataDir: string;
  storage: { backend: StorageBackend };
  providers: ProviderConfig[];
  subscriptions: SubscriptionConfig;
  unknownWorkerProblems: string[];
  /** Keyed "provider/model". */
  models: Record<string, ModelSettings>;
  /** Pins: slot role -> "provider/model". */
  slots: Partial<Record<Role, string>>;
  dataPolicy: DataLevel;
  budgets: BudgetSettings;
  browser: BrowserSettings;
  trackers: TrackerSettings;
  runs: RunSettings;
  watchers: WatcherSettings[];
  quietHours: QuietHours | null;
}

export interface BrowserSettings {
  tokens: boolean;
  jobs: JobBrowserSettings;
}

export const DEFAULT_CONFIG: Config = {
  connectors: { slack: null, matrix: null, webhook: null },
  brand: { name: "Oriel" },
  server: { host: "127.0.0.1", port: 4400, allowedHosts: [], auth: "token" },
  tasks: { split: { enabled: true, maxSubtasks: 5, maxConcurrency: 2 }, workspace: null, repos: [], container: DEFAULT_CONTAINER, github: DEFAULT_GITHUB, queue: DEFAULT_QUEUE, uploads: DEFAULT_UPLOAD_LIMITS },
  dataDir: "./data",
  storage: { backend: DEFAULT_STORAGE_BACKEND },
  providers: [],
  subscriptions: DEFAULT_SUBSCRIPTIONS,
  unknownWorkerProblems: [],
  models: {},
  slots: {},
  dataPolicy: DEFAULT_DATA_LEVEL,
  budgets: NO_BUDGETS,
  browser: { tokens: false, jobs: DEFAULT_JOB_BROWSER },
  trackers: NO_TRACKERS,
  runs: DEFAULT_RUNS,
  watchers: [],
  quietHours: null,
};

const TASKS_KEYS = ["split", "workspace", "repos", "container", "github", "queue", "uploads"];
const UPLOAD_LIMIT_KEYS = Object.keys(DEFAULT_UPLOAD_LIMITS);
const MAX_UPLOAD_LIMIT_MB = 1_048_576;

function normalizeUploadLimits(raw: unknown): UploadLimits {
  const limits = { ...DEFAULT_UPLOAD_LIMITS, ...readSection(raw, "tasks.uploads", UPLOAD_LIMIT_KEYS) };
  for (const key of UPLOAD_LIMIT_KEYS as (keyof UploadLimits)[]) {
    const value = limits[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_UPLOAD_LIMIT_MB) {
      throw new Error(`tasks.uploads.${key} must be a whole number of megabytes from 1 to ${MAX_UPLOAD_LIMIT_MB}`);
    }
  }
  return limits;
}
const GITHUB_KEYS = Object.keys(DEFAULT_GITHUB);
const CONTAINER_KEYS = Object.keys(DEFAULT_CONTAINER);
const SPLIT_KEYS = ["enabled", "maxSubtasks", "maxConcurrency"];

function readSection(raw: unknown, name: string, allowedKeys: string[]): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${name} must be a map with the keys ${allowedKeys.join(", ")}`);
  }
  const section = raw as Record<string, unknown>;
  const unknown = Object.keys(section).find((key) => !allowedKeys.includes(key));
  if (unknown !== undefined) throw new Error(`${name}.${unknown} is not a known setting (expected ${allowedKeys.join(", ")})`);
  return section;
}

function normalizeSplit(raw: unknown): SplitSettings {
  const given = readSection(raw, "tasks.split", SPLIT_KEYS);
  const split = { ...DEFAULT_CONFIG.tasks.split, ...given };
  if (typeof split.enabled !== "boolean") throw new Error("tasks.split.enabled must be true or false");
  for (const key of ["maxSubtasks", "maxConcurrency"] as const) {
    const { min, max } = SPLIT_LIMITS[key];
    const value = split[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`tasks.split.${key} must be a whole number from ${min} to ${max}`);
    }
  }
  return split as SplitSettings;
}

function normalizeContainer(raw: unknown): ContainerSettings {
  const given = readSection(raw, "tasks.container", CONTAINER_KEYS);
  const container = { ...DEFAULT_CONTAINER, ...given };
  if (typeof container.enabled !== "boolean") throw new Error("tasks.container.enabled must be true or false");
  if (typeof container.network !== "boolean") throw new Error("tasks.container.network must be true or false");
  if (!Array.isArray(container.repos) || container.repos.some((r) => typeof r !== "string" || !r.trim())) {
    throw new Error("tasks.container.repos must be a list of repository names or paths");
  }
  if (!RUNTIME_CHOICES.includes(container.runtime as RuntimeChoice)) throw new Error(`tasks.container.runtime must be ${RUNTIME_CHOICES.join(", ")}`);
  if (typeof container.image !== "string" || !IMAGE_NAME.test(container.image)) throw new Error("tasks.container.image must be an image name such as node:22-bookworm-slim");
  const { min, max } = CONTAINER_LIMITS.cpus;
  if (typeof container.cpus !== "number" || !(container.cpus >= min && container.cpus <= max)) throw new Error(`tasks.container.cpus must be a number from ${min} to ${max}`);
  if (typeof container.memory !== "string" || !MEMORY_SIZE.test(container.memory)) throw new Error('tasks.container.memory must be a size such as "2g" or "512m"');
  return { ...container, repos: container.repos.map((r: string) => r.trim()) } as ContainerSettings;
}

function normalizeGitHub(raw: unknown): GitHubSettings {
  const github = { ...DEFAULT_GITHUB, ...readSection(raw, "tasks.github", GITHUB_KEYS) };
  if (typeof github.remote !== "string" || !REMOTE_NAME.test(github.remote)) throw new Error("tasks.github.remote must be the name of a git remote, such as origin");
  if (github.repo !== null && (typeof github.repo !== "string" || !REPO_SLUG.test(github.repo))) throw new Error("tasks.github.repo must be owner/name");
  if (typeof github.apiUrl !== "string" || !/^https?:\/\/[^\s]+$/.test(github.apiUrl)) throw new Error("tasks.github.apiUrl must be an http or https address");
  if (typeof github.tokenEnv !== "string" || !ENV_NAME.test(github.tokenEnv)) throw new Error("tasks.github.tokenEnv must be the name of an environment variable");
  if (typeof github.gh !== "boolean") throw new Error("tasks.github.gh must be true or false");
  return github as GitHubSettings;
}

function normalizeOverflow(raw: unknown): OverflowSettings | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { afterMinutes, models } = readSection(raw, "tasks.queue.overflow", ["afterMinutes", "models"]);
  const { min, max } = OVERFLOW_LIMITS;
  if (typeof afterMinutes !== "number" || !Number.isInteger(afterMinutes) || afterMinutes < min || afterMinutes > max) {
    throw new Error(`tasks.queue.overflow.afterMinutes must be a whole number from ${min} to ${max}`);
  }
  const isModelId = (id: unknown): id is string => typeof id === "string" && id.includes("/");
  if (!Array.isArray(models) || !models.length || !models.every(isModelId)) {
    throw new Error("tasks.queue.overflow.models must list the models a waiting task may move to, as provider/name");
  }
  return { afterMinutes, models };
}

function normalizeQueue(raw: unknown): QueueSettings {
  const queue = { ...DEFAULT_QUEUE, ...readSection(raw, "tasks.queue", [...Object.keys(DEFAULT_QUEUE), "overflow"]) };
  const { min, max } = SLOT_LIMITS;
  const isSlotCount = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
  if (!isSlotCount(queue.perModel)) throw new Error(`tasks.queue.perModel must be a whole number from ${min} to ${max}`);
  const models = queue.models ?? {};
  if (typeof models !== "object" || Array.isArray(models)) throw new Error("tasks.queue.models must map a model id to its number of slots");
  for (const [model, slots] of Object.entries(models)) {
    if (!isSlotCount(slots)) throw new Error(`tasks.queue.models["${model}"] must be a whole number from ${min} to ${max}`);
  }
  const aging = queue.agingMinutes;
  if (typeof aging !== "number" || !Number.isInteger(aging) || aging < AGING_LIMITS.min || aging > AGING_LIMITS.max) {
    throw new Error(`tasks.queue.agingMinutes must be a whole number from ${AGING_LIMITS.min} (off) to ${AGING_LIMITS.max}`);
  }
  const overflow = normalizeOverflow(queue.overflow);
  return { perModel: queue.perModel as number, models: { ...(models as Record<string, number>) }, agingMinutes: aging, ...(overflow ? { overflow } : {}) };
}

function repositoryPath(baseDir: string, given: string): string {
  return resolve(baseDir, given.trim().replace(/^~(?=$|[\\/])/, homedir));
}

function normalizeTasks(section: Record<string, unknown>, baseDir: string): Config["tasks"] {
  const workspace = section.workspace;
  if (workspace !== undefined && workspace !== null && (typeof workspace !== "string" || !workspace.trim())) {
    throw new Error("tasks.workspace must be the path of a git repository");
  }
  const repos = section.repos ?? [];
  if (!Array.isArray(repos) || repos.some((r) => typeof r !== "string" || !r.trim())) {
    throw new Error("tasks.repos must be a list of git repository paths");
  }
  return {
    split: normalizeSplit(section.split),
    workspace: typeof workspace === "string" ? repositoryPath(baseDir, workspace) : null,
    repos: (repos as string[]).map((r) => repositoryPath(baseDir, r)),
    container: normalizeContainer(section.container),
    github: normalizeGitHub(section.github),
    queue: normalizeQueue(section.queue),
    uploads: normalizeUploadLimits(section.uploads),
  };
}

/** A host as a socket wants it: an IPv6 address without the brackets it has in a URL. */
export const bareHost = (host: string): string => host.trim().replace(/^\[|\]$/g, "");

export function isLoopbackHost(host: string): boolean {
  const bare = bareHost(host).toLowerCase();
  return bare === "localhost" || bare === "::1" || bare === "::ffff:127.0.0.1" || /^127(\.\d{1,3}){3}$/.test(bare);
}

const REACHED_ON_127 = ["0.0.0.0", "[::]", "[::ffff:0:0]", "[::ffff:7f00:1]"];

/**
 * The address to open for a core on this machine: one that listens everywhere is reached on
 * 127.0.0.1. Null for an address no page can be opened at, such as fe80::1%eth0.
 */
export function pageUrl(host: string, port: number): string | null {
  const bare = bareHost(host);
  const address = `http://${bare.includes(":") ? `[${bare}]` : bare}`;
  if (!URL.canParse(address)) return null;
  const { hostname } = new URL(address);
  return `http://${REACHED_ON_127.includes(hostname) ? "127.0.0.1" : hostname}:${port}`;
}

function normalizeAuth(raw: unknown, host: string, allowedHosts: string[]): AuthMode {
  const auth = raw ?? DEFAULT_CONFIG.server.auth;
  if (auth !== "token" && auth !== "off") {
    throw new Error(`server.auth must be "token" or "off", got ${JSON.stringify(auth)}`);
  }
  if (auth === "off" && !isLoopbackHost(host)) {
    throw new Error(
      `server.auth is "off" but server.host is "${host}". With auth off, Annex only listens on loopback (127.0.0.1, ::1 or localhost). Set server.host to 127.0.0.1, or set server.auth to "token".`,
    );
  }
  if (auth === "off" && allowedHosts.length > 0) {
    throw new Error(
      `server.auth is "off" but server.allowedHosts lists ${allowedHosts.join(", ")}. With auth off, Annex answers only loopback Host names, so a tunnel or reverse proxy cannot reach it safely. Empty server.allowedHosts, or set server.auth to "token".`,
    );
  }
  return auth;
}

function checkVision(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== "boolean") throw new Error(`${name} must be true or false`);
}

function normalizeProvider(p: Partial<ProviderConfig> | undefined, index: number): ProviderConfig {
  const kind = p?.kind ?? "openai";
  if (!PROVIDER_KINDS.includes(kind)) throw new Error(`providers[${index}].kind must be ${PROVIDER_KINDS.join(" or ")}`);
  const cloud = isCloudKind(kind) ? normalizeCloudProvider({ ...p, kind }, `providers[${index}]`) : undefined;
  const baseUrl = cloud?.baseUrl ?? p?.baseUrl ?? (kind === "anthropic" ? ANTHROPIC_DEFAULT_URL : kind === "google" ? GOOGLE_DEFAULT_URL : undefined);
  if (!p?.id || !baseUrl) {
    throw new Error(`providers[${index}] needs an id and a baseUrl`);
  }
  if (p.id === "subscription") throw new Error("provider id subscription is reserved for CLI workers");
  if (p.id.includes("/")) throw new Error(`provider id "${p.id}" can't contain "/"`);
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (kind === "anthropic" && ANTHROPIC_PATH_ADDED_BY_SDK.test(trimmed)) {
    throw new Error(`providers[${index}].baseUrl is "${trimmed}": for kind anthropic give the address without /v1 (such as ${ANTHROPIC_DEFAULT_URL}), since the SDK adds it`);
  }
  checkVision(p.vision, `providers[${index}].vision`);
  const data = readDataLevel(p.data, `providers[${index}].data`);
  const price = readPrice(p.price, `providers[${index}].price`);
  return { ...p, ...cloud, id: p.id, baseUrl: trimmed, ...(data ? { data } : {}), ...(price ? { price } : {}) };
}

function normalizeModels(raw: Config["models"] | undefined): Config["models"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw ?? {};
  return Object.fromEntries(Object.entries(raw as Record<string, ModelSettings>).map(([id, settings]) => {
    checkVision(settings?.vision, `models["${id}"].vision`);
    const data = readDataLevel(settings?.data, `models["${id}"].data`);
    const price = readPrice(settings?.price, `models["${id}"].price`);
    return [id, data || price ? { ...settings, ...(data ? { data } : {}), ...(price ? { price } : {}) } : settings];
  }));
}

function normalizeStorage(raw: unknown): { backend: StorageBackend } {
  const section = readSection(raw, "storage", ["backend"]);
  if (section.backend === undefined) return { backend: storageBackendFromEnvironment() };
  const named = typeof section.backend === "string" ? section.backend.trim().toLowerCase() : section.backend;
  const backend = STORAGE_BACKENDS.find((known) => known === named);
  if (!backend) throw new Error(`storage.backend must be one of ${STORAGE_BACKENDS.join(", ")}`);
  return { backend };
}

function normalizeBrowser(raw: unknown): BrowserSettings {
  const browser = { ...DEFAULT_CONFIG.browser, ...readSection(raw, "browser", Object.keys(DEFAULT_CONFIG.browser)) };
  if (typeof browser.tokens !== "boolean") throw new Error("browser.tokens must be true or false");
  return { tokens: browser.tokens, jobs: normalizeJobBrowser(browser.jobs) };
}

function normalizeJobBrowser(raw: unknown): JobBrowserSettings {
  const jobs = { ...DEFAULT_JOB_BROWSER, ...readSection(raw, "browser.jobs", Object.keys(DEFAULT_JOB_BROWSER)) };
  if (typeof jobs.enabled !== "boolean") throw new Error("browser.jobs.enabled must be true or false");
  for (const [key, { min, max }] of Object.entries(JOB_BROWSER_LIMITS) as [keyof typeof JOB_BROWSER_LIMITS, { min: number; max: number }][]) {
    const value = jobs[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error(`browser.jobs.${key} must be a whole number from ${min} to ${max}`);
  }
  return jobs;
}

/** Builds a full config from parsed YAML, filling defaults and checking shape. */
export function normalizeConfig(raw: unknown, baseDir = process.cwd()): Config {
  const r = (raw ?? {}) as Partial<Config>;
  const providers = (r.providers ?? []).map((p, i) => normalizeProvider(p, i));
  const ids = new Set<string>();
  for (const p of providers) {
    if (ids.has(p.id)) throw new Error(`provider id "${p.id}" is used twice`);
    ids.add(p.id);
  }
  const allowedHosts = (r.server as { allowedHosts?: unknown } | undefined)?.allowedHosts ?? [];
  if (!Array.isArray(allowedHosts) || !allowedHosts.every((h) => typeof h === "string" && h.trim())) {
    throw new Error("server.allowedHosts must be a list of host names");
  }
  const server = { ...DEFAULT_CONFIG.server, ...r.server };
  const listedHosts = allowedHosts.map((h: string) => h.trim().toLowerCase());
  return {
    connectors: normalizeConnectors(r.connectors),
    brand: { ...DEFAULT_CONFIG.brand, ...r.brand },
    server: {
      ...server,
      allowedHosts: listedHosts,
      auth: normalizeAuth((r.server as { auth?: unknown } | undefined)?.auth, String(server.host), listedHosts),
    },
    tasks: normalizeTasks(readSection(r.tasks, "tasks", TASKS_KEYS), baseDir),
    dataDir: resolve(baseDir, r.dataDir ?? DEFAULT_CONFIG.dataDir),
    storage: normalizeStorage(r.storage),
    providers,
    subscriptions: normalizeSubscriptions(r.subscriptions),
    unknownWorkerProblems: unknownWorkerProblems(r.subscriptions),
    models: normalizeModels(r.models),
    slots: r.slots ?? {},
    dataPolicy: readDataLevel(r.dataPolicy, "dataPolicy") ?? DEFAULT_DATA_LEVEL,
    budgets: normalizeBudgets(r.budgets, providers.map((p) => p.id)),
    browser: normalizeBrowser(r.browser),
    trackers: normalizeTrackers((r as { trackers?: unknown }).trackers),
    runs: normalizeRuns((r as { runs?: unknown }).runs),
    watchers: normalizeWatchers((r as { watchers?: unknown }).watchers),
    quietHours: normalizeQuietHours((r as { quietHours?: unknown }).quietHours),
  };
}

export const HOST_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export interface AllowedHostChange {
  path: string;
  before: string[];
  after: string[];
  added: boolean;
}

export class AllowedHostError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "conflict",
  ) {
    super(message);
    this.name = "AllowedHostError";
  }
}

const TEMP_NAME_BYTES = 6;

function writeBeside(path: string, text: string): void {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(TEMP_NAME_BYTES).toString("hex")}.tmp`);
  const fd = openSync(tmp, "wx", statSync(path).mode & 0o777);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  try {
    replaceFile(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function addAllowedHost(path: string, host: string): AllowedHostChange {
  if (!HOST_NAME.test(host)) throw new AllowedHostError(`"${host}" is not a full host name, such as annex.example.com.`, "invalid");
  if (lstatSync(path).isSymbolicLink()) {
    throw new AllowedHostError(`${path} is a symbolic link (to ${readlinkSync(path)}), so Annex will not replace it. Add ${host} under server.allowedHosts in the file it points to, and restart the core.`, "conflict");
  }
  const doc = parseDocument(readFileSync(path, "utf8"));
  if (doc.errors.length) throw new AllowedHostError(`${path} could not be read: ${doc.errors[0]!.message}`, "invalid");
  if (doc.has("server") && !isMap(doc.get("server"))) {
    throw new AllowedHostError(`server in ${path} has no settings under it. Give it settings (such as allowedHosts: [${host}]) or remove the empty server line, then try again.`, "invalid");
  }
  const listed = doc.getIn(["server", "allowedHosts"]);
  const before = isSeq(listed) ? listed.items.map((item) => String((item as { value?: unknown }).value ?? item)) : [];
  if (before.map((h) => h.toLowerCase()).includes(host)) return { path, before, after: before, added: false };
  if (isSeq(listed)) listed.add(host);
  else doc.setIn(["server", "allowedHosts"], [host]);
  const text = doc.toString();
  normalizeConfig(parse(text), resolve(path, ".."));
  writeConfigOrExplain(path, host, text);
  return { path, before, after: [...before, host], added: true };
}

const NOT_ALLOWED_TO_WRITE = new Set(["EACCES", "EPERM", "EROFS", "EBUSY"]);

function writeConfigOrExplain(path: string, host: string, text: string): void {
  try {
    writeBeside(path, text);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (!code || !NOT_ALLOWED_TO_WRITE.has(code)) throw e;
    throw new AllowedHostError(
      `The core cannot change ${path} (${code}): it is read-only to the core, as it is when annex install --system runs it. Add ${host} under server.allowedHosts in your own config, then run annex install --system again (or restart the core).`,
      "conflict",
    );
  }
}

/**
 * Adds the names in ANNEX_ALLOWED_HOSTS (split by commas or spaces) to server.allowedHosts, so a
 * container can be reached by its own name without a config file of its own.
 */
export function withEnvHosts(raw: unknown, names = process.env.ANNEX_ALLOWED_HOSTS): unknown {
  const added = (names ?? "").split(/[\s,]+/).filter(Boolean);
  if (added.length === 0) return raw;
  const config = (raw ?? {}) as { server?: { allowedHosts?: unknown } };
  const listed = config.server?.allowedHosts ?? [];
  // Anything but a list is left for normalizeConfig to refuse, with its own message.
  if (!Array.isArray(listed)) return raw;
  return { ...config, server: { ...config.server, allowedHosts: [...new Set([...listed, ...added])] } };
}

/**
 * Loads config from $AGENT_PLATFORM_CONFIG, else ./config.yaml, else
 * ../../config.yaml (the repo root when run from packages/core).
 */
export function dataDirIn(path: string): string {
  const raw = (parse(readFileSync(path, "utf8")) ?? {}) as { dataDir?: unknown };
  return resolve(path, "..", typeof raw.dataDir === "string" ? raw.dataDir : DEFAULT_CONFIG.dataDir);
}

export function loadConfig(): { config: Config; path: string | null } {
  const candidates = [
    process.env.AGENT_PLATFORM_CONFIG,
    resolve("config.yaml"),
    resolve("../../config.yaml"),
  ].filter((p): p is string => !!p);
  for (const path of candidates) {
    if (existsSync(path)) {
      const raw = parse(readFileSync(path, "utf8"));
      return { config: normalizeConfig(withEnvHosts(raw), resolve(path, "..")), path };
    }
  }
  return { config: normalizeConfig(withEnvHosts({})), path: null };
}
