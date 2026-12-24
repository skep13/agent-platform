import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Principal } from "./auth.js";
import { LIMIT_KEYS, readLimits, type Limits } from "./budgets.js";
import { dataView, readDataLevel, readProviderRule, type DataLevel, type DataView, type ProviderRule } from "./data-policy.js";
import { notesPrompt, type ProjectMemory } from "./knowledge.js";
import { replaceFile } from "./replace-file.js";

export const PROJECTS_FILE = "projects.json";
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const APPROVAL_ACTIONS = ["apply", "pullRequest", "commands"] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

export const APPROVERS = ["owner", "granted"] as const;
export type WhoApproves = (typeof APPROVERS)[number];

export type ApprovalRules = Record<ApprovalAction, WhoApproves>;

export const DEFAULT_APPROVALS: ApprovalRules = { apply: "owner", pullRequest: "owner", commands: "granted" };

const OWNER_ONLY_APPROVALS: ApprovalRules = { apply: "owner", pullRequest: "owner", commands: "owner" };
export const DATA_LEVEL_OF_REMOVED_PROJECT: DataLevel = "local-only";
const PROJECTS_FOLDER = "projects";
const NAME_MAX = 80;
const REPO_MAX = 500;
const MAX_PROJECTS = 100;
const MAX_GRANTS = 100;
const TOKEN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const OWNER_NAME = "owner";
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const SETTING_KEYS = ["name", "repo", "data", "providers", "budget", "approvals", "tokens"];
const CREATE_KEYS = ["id", ...SETTING_KEYS];

export interface Project {
  id: string;
  name: string;
  repo?: string;
  data?: DataLevel;
  providers?: ProviderRule;
  budget?: Limits;
  approvals: ApprovalRules;
  tokens: string[];
  createdBy: string;
  createdAt: string;
}

export type ProjectView = Pick<Project, "id" | "name" | "repo" | "data" | "providers" | "approvals">;

interface ProjectFile {
  projects: Project[];
  removed: string[];
  removedRules?: Record<string, ProviderRule>;
}

export class ProjectError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "not_found" | "conflict",
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

export interface ProjectChecks {
  knownRepo?: (given: string) => boolean;
  listedRepo?: (given: string) => string | null;
  knownToken?: (name: string) => boolean;
  knownProvider?: (name: string) => boolean;
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export interface ItemOwner {
  by: string;
  byToken?: string;
}

export function ownsItem(principal: Principal, owner: ItemOwner, tokenStamp: string | undefined): boolean {
  if (principal.kind === "owner") return sameName(owner.by, OWNER_NAME);
  return sameName(owner.by, principal.name) && owner.byToken !== undefined && owner.byToken === tokenStamp;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readName(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.trim().length > NAME_MAX) throw new ProjectError(`name must be text of 1 to ${NAME_MAX} characters`, "invalid");
  return raw.trim();
}

function readApprovals(raw: unknown, current: ApprovalRules): ApprovalRules {
  if (!isRecord(raw)) throw new ProjectError("approvals must be a map such as { \"apply\": \"owner\" }", "invalid");
  const next = { ...current };
  for (const [action, who] of Object.entries(raw)) {
    if (!APPROVAL_ACTIONS.includes(action as ApprovalAction)) throw new ProjectError(`approvals.${action} is not a known action (expected ${APPROVAL_ACTIONS.join(", ")})`, "invalid");
    if (!APPROVERS.includes(who as WhoApproves)) throw new ProjectError(`approvals.${action} must be ${APPROVERS.map((a) => `"${a}"`).join(" or ")}`, "invalid");
    next[action as ApprovalAction] = who as WhoApproves;
  }
  return next;
}

function readBudget(raw: unknown): Limits | undefined {
  let limits: Limits;
  try {
    limits = readLimits(raw, "budget");
  } catch (e) {
    throw new ProjectError(e instanceof Error ? e.message : String(e), "invalid");
  }
  return LIMIT_KEYS.some((key) => limits[key] !== undefined) ? limits : undefined;
}

function isProject(value: unknown): value is Project {
  if (!isRecord(value)) return false;
  const approvals = value.approvals;
  return (
    typeof value.id === "string" && PROJECT_ID.test(value.id) &&
    typeof value.name === "string" &&
    (value.repo === undefined || typeof value.repo === "string") &&
    (value.data === undefined || typeof value.data === "string") &&
    isRecord(approvals) && APPROVAL_ACTIONS.every((action) => APPROVERS.includes(approvals[action] as WhoApproves)) &&
    Array.isArray(value.tokens) && value.tokens.every((t) => typeof t === "string" && TOKEN_NAME.test(t)) &&
    typeof value.createdBy === "string" && typeof value.createdAt === "string"
  );
}

function parseProjectFile(path: string): ProjectFile {
  if (!existsSync(path)) return { projects: [], removed: [] };
  const bad = (why: string) => new Error(`${path} is not a valid project list (${why}); fix or move it away and restart`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
  if (!isRecord(raw) || !Array.isArray(raw.projects) || !Array.isArray(raw.removed)) throw bad("expected { projects, removed }");
  if (!raw.projects.every(isProject)) throw bad("a project has a bad id, name, rules or token list");
  for (const project of raw.projects) {
    try {
      readDataLevel(project.data, `${project.id}.data`);
      readProviderRule(project.providers, `${project.id}.providers`);
      if (project.budget !== undefined) readLimits(project.budget, `${project.id}.budget`);
    } catch (e) {
      throw bad(e instanceof Error ? e.message : String(e));
    }
  }
  const removedRules = raw.removedRules;
  if (removedRules !== undefined) {
    if (!isRecord(removedRules)) throw bad("removedRules must be a map");
    try {
      for (const [id, rule] of Object.entries(removedRules)) readProviderRule(rule, `removedRules.${id}`);
    } catch (e) {
      throw bad(e instanceof Error ? e.message : String(e));
    }
  }
  if (!raw.removed.every((id) => typeof id === "string" && PROJECT_ID.test(id))) throw bad("a removed id is not a project id");
  return { projects: raw.projects, removed: raw.removed as string[], ...(removedRules === undefined ? {} : { removedRules: removedRules as Record<string, ProviderRule> }) };
}

export class ProjectStore {
  private file: ProjectFile;
  private readonly path: string | null;

  constructor(
    private dataDir: string | null,
    private installHome: string,
    private checks: ProjectChecks = {},
  ) {
    this.path = dataDir ? join(dataDir, PROJECTS_FILE) : null;
    this.file = this.path ? parseProjectFile(this.path) : { projects: [], removed: [] };
  }

  list(): Project[] {
    return [...this.file.projects].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string | undefined): Project | undefined {
    return id === undefined ? undefined : this.file.projects.find((p) => p.id === id);
  }

  require(id: string): Project {
    const project = this.get(id);
    if (!project) throw new ProjectError(`No project called "${id}".`, "not_found");
    return project;
  }

  create(input: unknown, by: string): Project {
    if (!isRecord(input)) throw new ProjectError("Expected a project settings object", "invalid");
    const unknown = Object.keys(input).find((key) => !CREATE_KEYS.includes(key));
    if (unknown !== undefined) throw new ProjectError(`${unknown} is not a project setting (expected ${CREATE_KEYS.join(", ")})`, "invalid");
    const id = input.id;
    if (typeof id !== "string" || !PROJECT_ID.test(id)) throw new ProjectError("id must be 1 to 40 lower-case letters, digits or dashes, starting with a letter or digit", "invalid");
    if (this.get(id)) throw new ProjectError(`A project called "${id}" already exists`, "conflict");
    if (this.file.removed.includes(id)) throw new ProjectError(`"${id}" belonged to a removed project, whose tasks and chats keep the name; choose another id`, "conflict");
    if (this.file.projects.length >= MAX_PROJECTS) throw new ProjectError(`There is a limit of ${MAX_PROJECTS} projects`, "conflict");
    const blank: Project = { id, name: id, approvals: { ...DEFAULT_APPROVALS }, tokens: [], createdBy: by, createdAt: new Date().toISOString() };
    const project = this.applySettings(blank, { ...input, name: input.name ?? id });
    this.save({ ...this.file, projects: [...this.file.projects, project] });
    return project;
  }

  update(id: string, input: unknown): Project {
    const current = this.require(id);
    if (!isRecord(input)) throw new ProjectError("Expected a project settings object", "invalid");
    const unknown = Object.keys(input).find((key) => !SETTING_KEYS.includes(key));
    if (unknown !== undefined) throw new ProjectError(`${unknown} is not a project setting that can change (expected ${SETTING_KEYS.join(", ")})`, "invalid");
    const project = this.applySettings(current, input);
    this.save({ ...this.file, projects: this.file.projects.map((p) => (p.id === id ? project : p)) });
    return project;
  }

  grant(id: string, token: string): Project {
    const project = this.require(id);
    if (project.tokens.some((t) => sameName(t, token))) return project;
    return this.update(id, { tokens: [...project.tokens, token] });
  }

  revoke(id: string, token: string): Project {
    const project = this.require(id);
    if (!project.tokens.some((t) => sameName(t, token))) throw new ProjectError(`Token "${token}" has no grant on project "${id}"`, "not_found");
    const next = { ...project, tokens: project.tokens.filter((t) => !sameName(t, token)) };
    this.save({ ...this.file, projects: this.file.projects.map((p) => (p.id === id ? next : p)) });
    return next;
  }

  dropToken(token: string): void {
    if (!this.file.projects.some((p) => p.tokens.some((t) => sameName(t, token)))) return;
    this.save({ ...this.file, projects: this.file.projects.map((p) => ({ ...p, tokens: p.tokens.filter((t) => !sameName(t, token)) })) });
  }

  remove(id: string): Project {
    const project = this.require(id);
    const removedRules = project.providers ? { ...this.file.removedRules, [id]: project.providers } : this.file.removedRules;
    this.save({ projects: this.file.projects.filter((p) => p.id !== id), removed: [...this.file.removed, id], ...(removedRules ? { removedRules } : {}) });
    return project;
  }

  memoryHome(id: string): string {
    if (!PROJECT_ID.test(id)) throw new ProjectError("Bad project id", "invalid");
    return join(this.dataDir ?? this.installHome, PROJECTS_FOLDER, id);
  }

  dataBase(id: string | undefined, installDefault: DataLevel): DataLevel {
    if (id === undefined) return installDefault;
    const project = this.get(id);
    if (!project) return DATA_LEVEL_OF_REMOVED_PROJECT;
    return project.data ?? installDefault;
  }

  providersOf(id: string): ProviderRule | undefined {
    return this.get(id)?.providers ?? this.file.removedRules?.[id];
  }

  budgetOf(id: string): Limits | undefined {
    return this.get(id)?.budget;
  }

  memory(id: string | undefined, level: DataLevel, installDefault: DataLevel): ProjectMemory | undefined {
    if (id === undefined || !this.get(id)) return undefined;
    return { id, home: this.memoryHome(id), view: dataView(level, this.dataBase(id, installDefault)) };
  }

  notes(id: string | undefined, installView: DataView, installDefault: DataLevel): string {
    const project = this.memory(id, installView.level, installDefault);
    if (!project) return "";
    return notesPrompt(this.installHome, installView, project);
  }

  ruleFor(id: string | undefined, action: ApprovalAction): WhoApproves {
    if (id === undefined) return DEFAULT_APPROVALS[action];
    return (this.get(id)?.approvals ?? OWNER_ONLY_APPROVALS)[action];
  }

  mayDo(principal: Principal, id: string | undefined, action: ApprovalAction): boolean {
    return principal.kind === "owner" || this.ruleFor(id, action) === "granted";
  }

  granted(principal: Principal, id: string): boolean {
    const project = this.get(id);
    if (!project) return false;
    return principal.kind === "owner" || project.tokens.some((t) => sameName(t, principal.name));
  }

  visible(principal: Principal, id: string | undefined, owner: ItemOwner, tokenStamp: string | undefined): boolean {
    if (id === undefined || principal.kind === "owner") return true;
    return ownsItem(principal, owner, tokenStamp) || this.granted(principal, id);
  }

  mayAct(principal: Principal, id: string | undefined): boolean {
    return id === undefined || principal.kind === "owner" || this.granted(principal, id);
  }

  actorGranted(by: string, id: string): boolean {
    return this.granted(sameName(by, OWNER_NAME) ? { kind: "owner" } : { kind: "named", name: by }, id);
  }

  visibleProjects(principal: Principal): Project[] {
    return this.list().filter((p) => this.granted(principal, p.id));
  }

  private applySettings(current: Project, input: Record<string, unknown>): Project {
    const next: Project = { ...current, approvals: { ...current.approvals }, tokens: [...current.tokens] };
    if (input.name !== undefined) next.name = readName(input.name);
    if (input.repo !== undefined) this.setRepo(next, input.repo);
    if (input.data !== undefined) this.setData(next, input.data);
    if (input.providers !== undefined) this.setProviders(next, input.providers);
    if (input.budget !== undefined) this.setBudget(next, input.budget);
    if (input.approvals !== undefined) next.approvals = readApprovals(input.approvals, next.approvals);
    if (input.tokens !== undefined) next.tokens = this.readTokens(input.tokens);
    return next;
  }

  private setRepo(project: Project, raw: unknown): void {
    if (raw === null) {
      delete project.repo;
      return;
    }
    if (typeof raw !== "string" || !raw.trim() || raw.length > REPO_MAX) throw new ProjectError("repo must be a repository name, or null for none", "invalid");
    if (this.checks.knownRepo && !this.checks.knownRepo(raw.trim())) throw new ProjectError(`"${raw.trim()}" is not on this server's list of repositories`, "invalid");
    project.repo = this.checks.listedRepo?.(raw.trim()) ?? raw.trim();
  }

  private setData(project: Project, raw: unknown): void {
    if (raw === null) {
      delete project.data;
      return;
    }
    try {
      project.data = readDataLevel(raw, "data");
    } catch (e) {
      throw new ProjectError(e instanceof Error ? e.message : String(e), "invalid");
    }
  }

  private setProviders(project: Project, raw: unknown): void {
    if (raw === null) {
      delete project.providers;
      return;
    }
    try {
      project.providers = readProviderRule(raw, "providers", this.checks.knownProvider);
    } catch (e) {
      throw new ProjectError(e instanceof Error ? e.message : String(e), "invalid");
    }
  }

  private setBudget(project: Project, raw: unknown): void {
    const budget = raw === null ? undefined : readBudget(raw);
    if (budget) project.budget = budget;
    else delete project.budget;
  }

  private readTokens(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length > MAX_GRANTS) throw new ProjectError(`tokens must be a list of up to ${MAX_GRANTS} token names`, "invalid");
    const names: string[] = [];
    for (const name of raw) {
      if (typeof name !== "string" || !TOKEN_NAME.test(name) || sameName(name, OWNER_NAME)) throw new ProjectError("tokens must list named tokens (letters, digits, . _ and -, not owner)", "invalid");
      if (this.checks.knownToken && !this.checks.knownToken(name)) throw new ProjectError(`There is no token named "${name}"`, "invalid");
      if (!names.some((n) => sameName(n, name))) names.push(name);
    }
    return names;
  }

  private save(next: ProjectFile): void {
    if (this.path) {
      mkdirSync(this.dataDir!, { recursive: true, mode: PRIVATE_DIR_MODE });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: PRIVATE_FILE_MODE });
      chmodSync(tmp, PRIVATE_FILE_MODE);
      replaceFile(tmp, this.path);
    }
    this.file = next;
  }
}

export function projectView(project: Project): ProjectView {
  return { id: project.id, name: project.name, ...(project.repo ? { repo: project.repo } : {}), ...(project.data ? { data: project.data } : {}), ...(project.providers ? { providers: project.providers } : {}), approvals: project.approvals };
}
