import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SKILLS, type Skill } from "./config.js";
import { EVAL_VERSION, evalTasks } from "./eval-tasks.js";
import { replaceFile } from "./replace-file.js";
import type { TaskEvent } from "./tasks.js";

export interface EvalResult {
  model: string;
  skill: Skill;
  score: number;
  passed: number;
  total: number;
  errors: number;
  errored: boolean;
  timeMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
}

export interface EvalRun {
  id: string;
  version: string;
  status: "running" | "completed" | "stopped" | "failed";
  createdAt: string;
  createdBy: string;
  finishedAt?: string;
  models: string[];
  skills: Skill[];
  completed: number;
  total: number;
  results: EvalResult[];
  events: TaskEvent[];
}

const SAFE_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function refuseLink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error("Eval storage refuses symbolic links");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

export class EvalStore {
  constructor(readonly dataDir: string) {}

  save(run: EvalRun): void {
    if (!SAFE_NAME.test(run.version) || !SAFE_NAME.test(run.id)) throw new Error("Invalid eval storage id or version");
    const root = join(this.dataDir, "evals");
    const dir = join(root, run.version);
    for (const path of [root, dir]) refuseLink(path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${run.id}.json`);
    refuseLink(path);
    const temp = join(dir, `${run.id}.${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(run, null, 2), { flag: "wx", mode: 0o600 });
    replaceFile(temp, path);
  }

  runs(): (EvalRun & { stale: boolean })[] {
    const root = join(this.dataDir, "evals");
    refuseLink(root);
    if (!existsSync(root)) return [];
    const runs: (EvalRun & { stale: boolean })[] = [];
    for (const version of readdirSync(root, { withFileTypes: true })) {
      if (!version.isDirectory() || !SAFE_NAME.test(version.name)) continue;
      const dir = join(root, version.name);
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".json")) continue;
        const run = readStoredRun(join(dir, file.name), version.name);
        if (run) runs.push({ ...run, stale: run.version !== EVAL_VERSION });
      }
    }
    return runs.sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt) || b.id.localeCompare(a.id));
  }

  recoverInterrupted(): void {
    try {
      for (const run of this.runs()) {
        if (run.status !== "running") continue;
        run.status = "failed";
        run.finishedAt = new Date().toISOString();
        run.events.push({ type: "failed", at: run.finishedAt, error: "Eval interrupted by service restart; start a new run" });
        this.save(run);
      }
    } catch (e) {
      console.warn(`Interrupted eval runs not recovered: ${(e as Error).message}`);
    }
  }

  scores(model: string): Partial<Record<Skill, number>> {
    return this.allScores().get(model) ?? {};
  }

  allScores(): Map<string, Partial<Record<Skill, number>>> {
    const byModel = new Map<string, Partial<Record<Skill, number>>>();
    for (const run of this.runs()) {
      if (run.stale || run.status !== "completed") continue;
      for (const result of run.results) {
        if (!isCurrentResult(result) || result.errored !== false) continue;
        const scores = byModel.get(result.model) ?? {};
        if (scores[result.skill] === undefined) scores[result.skill] = result.score;
        byModel.set(result.model, scores);
      }
    }
    return byModel;
  }
}

function isCurrentResult(result: EvalResult): boolean {
  if (typeof result?.model !== "string" || !SKILLS.includes(result.skill)) return false;
  const expected = evalTasks.filter((task) => task.skill === result.skill).length;
  return result.total === expected && Number.isInteger(result.passed) && result.passed >= 0 && result.passed <= expected && result.score === result.passed / expected;
}

const RUN_STATUSES: EvalRun["status"][] = ["running", "completed", "stopped", "failed"];

function isStoredRun(value: unknown, version: string, fileName: string): value is EvalRun {
  const run = value as EvalRun | null;
  return typeof run === "object" && run !== null && run.version === version && SAFE_NAME.test(run.id) && fileName === `${run.id}.json`
    && RUN_STATUSES.includes(run.status) && typeof run.createdAt === "string" && (run.finishedAt === undefined || typeof run.finishedAt === "string")
    && Array.isArray(run.results) && Array.isArray(run.events);
}

function readStoredRun(path: string, version: string): EvalRun | undefined {
  try {
    const run: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isStoredRun(run, version, basename(path))) return run;
    console.warn(`Ignoring eval run ${path}: not a valid stored run`);
  } catch (e) {
    console.warn(`Ignoring eval run ${path}: ${(e as Error).message}`);
  }
  return undefined;
}
