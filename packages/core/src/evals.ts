import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { SKILLS, type Skill } from "./config.js";
import { EVAL_VERSION, evalTasks, grade, type EvalTask } from "./eval-tasks.js";
import { EvalStore, type EvalResult, type EvalRun } from "./eval-store.js";
import { StoppedError } from "./gate.js";
import { GuardRefusal, OWNER_NAME, type Guard, type Job } from "./guard.js";
import type { ChatFn, Turn, TurnFn, Usage } from "./llm.js";
import type { Model, Registry } from "./registry.js";
import type { JobQueue } from "./queue.js";

const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_EVAL_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_EVAL_MODELS = 10;
const SUBSCRIPTION_PROVIDER = "subscription";
const DEFAULT_CREATOR = "owner";
const SETTLE_GRACE_MS = 250;
const SYSTEM = "Solve the supplied task using only its material. Follow the requested output format. You have no tools. Do not execute code, commands or network requests.";
const USAGE_KEYS = ["inputTokens", "outputTokens", "cost"] as const;

class EvalInterrupted extends Error {
  constructor(readonly pending: boolean) {
    super("Eval task interrupted");
  }
}

export class EvalStorageError extends Error {}

export interface EvalOptions {
  models?: string[];
  all?: boolean;
  max?: number;
  skill?: Skill;
  timeoutMs?: number;
  createdBy?: string;
}

export interface EvalPlan {
  models: string[];
  skills: Skill[];
  requests: number;
}

interface ModelRun {
  run: EvalRun;
  model: string;
  timeoutMs: number;
  stop: AbortSignal;
  unavailable: AbortController;
  fail: (reason: string) => void;
}

const now = () => new Date().toISOString();

const tasksFor = (skills: Skill[]) => evalTasks.filter((task) => skills.includes(task.skill));

function storageFailure(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return `Eval results could not be saved${typeof code === "string" ? ` (${code})` : ""}; check the data folder`;
}

function addUsage(result: EvalResult, usage: Usage | undefined): void {
  for (const key of USAGE_KEYS) {
    const value = usage?.[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) result[key] = (result[key] ?? 0) + value;
  }
}

async function settlesWithin(response: Promise<unknown>, ms: number): Promise<void> {
  await Promise.race([response.then(() => undefined, () => undefined), delay(ms, undefined, { ref: false })]);
}

export class EvalRunner {
  private active = new Map<string, { run: EvalRun; abort: AbortController; done: Promise<void> }>();
  private unsaved = new Map<string, EvalRun>();

  constructor(
    private registry: Registry,
    readonly store: EvalStore,
    private queue: JobQueue,
    private chat?: ChatFn,
    private turn?: TurnFn,
    private guard?: Guard,
  ) {}

  plan(options: EvalOptions): EvalPlan {
    if (options.skill !== undefined && !SKILLS.includes(options.skill)) throw new Error("Unknown eval skill");
    const skills = options.skill ? [options.skill] : [...SKILLS];
    const perModel = tasksFor(skills).length;
    const max = options.max ?? DEFAULT_MAX_EVAL_MODELS;
    if (options.max !== undefined && options.all !== true) throw new Error('"max" applies only with "all"');
    if (!Number.isInteger(max) || max < 1) throw new Error('"max" must be a whole number of at least 1');
    const models = this.selectModels(options);
    if (options.all && models.length > max) throw new Error(`"all" would evaluate ${models.length} models with ${models.length * perModel} requests, over the limit of ${max} models; pass "max": ${models.length} to allow it`);
    return { models, skills, requests: models.length * perModel };
  }

  start(options: EvalOptions): EvalRun {
    if (this.active.size) throw new Error("An eval is already running");
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_EVAL_TIMEOUT_MS) throw new Error(`Eval timeout must be 1 to ${MAX_EVAL_TIMEOUT_MS} ms`);
    if (!this.chat && !this.turn) throw new Error("No eval model transport configured");
    const plan = this.plan(options);
    const run: EvalRun = {
      id: randomUUID(), version: EVAL_VERSION, status: "running", createdAt: now(), createdBy: options.createdBy ?? DEFAULT_CREATOR,
      models: plan.models, skills: plan.skills, completed: 0, total: plan.requests, results: [],
      events: [{ type: "created", at: now(), prompt: "Model evaluation" }],
    };
    try {
      this.store.save(run);
    } catch (e) {
      console.warn(`Eval run not started: ${storageFailure(e)}`);
      throw new EvalStorageError(storageFailure(e));
    }
    const abort = new AbortController();
    const done = Promise.resolve().then(() => this.execute(run, tasksFor(plan.skills), timeoutMs, abort)).catch((e) => this.abandon(run, e));
    this.active.set(run.id, { run, abort, done });
    return run;
  }

  get(id: string): EvalRun | undefined {
    return this.active.get(id)?.run ?? this.unsaved.get(id) ?? this.store.runs().find((run) => run.id === id);
  }

  stop(id: string): EvalRun | undefined {
    this.active.get(id)?.abort.abort();
    return this.get(id);
  }

  get isRunning(): boolean {
    return this.active.size > 0;
  }

  stopAll(): void {
    for (const entry of this.active.values()) entry.abort.abort();
  }

  async wait(id: string): Promise<void> {
    await this.active.get(id)?.done;
  }

  private selectModels(options: EvalOptions): string[] {
    const listed = options.models !== undefined;
    if (listed && options.all !== undefined) throw new Error('Give either "models" or "all", not both');
    if (!listed && options.all !== true) throw new Error('Choose what to evaluate: give "models" (a list of model ids) or "all": true');
    const eligible = this.registry.list().filter((m) => this.isEligible(m)).map((m) => m.id);
    if (!listed) {
      if (!eligible.length) throw new Error("No matching online model");
      return eligible;
    }
    if (!options.models!.length) throw new Error('"models" must list at least one model id');
    const chosen = [...new Set(options.models)];
    const missing = chosen.filter((id) => !eligible.includes(id));
    if (missing.length) throw new Error(`Not an online model from a configured provider: ${missing.join(", ")}`);
    return chosen;
  }

  private isEligible(model: Model): boolean {
    return model.online && model.provider !== SUBSCRIPTION_PROVIDER && this.registry.provider(model.provider) !== undefined;
  }

  private async execute(run: EvalRun, tasks: EvalTask[], timeoutMs: number, abort: AbortController): Promise<void> {
    const stop = abort.signal;
    let failure: string | undefined;
    const fail = (reason: string) => {
      failure ??= reason;
      abort.abort();
    };
    try {
      const outcomes = await Promise.allSettled(run.models.map((model) => this.evaluateModel({ run, model, timeoutMs, stop, unavailable: new AbortController(), fail }, tasks)));
      const failed = outcomes.some((outcome) => outcome.status === "rejected");
      run.status = failure !== undefined ? "failed" : stop.aborted ? "stopped" : failed ? "failed" : "completed";
      if (failure !== undefined) run.events.push({ type: "failed", at: now(), error: failure });
      else if (failed && !stop.aborted) run.events.push({ type: "failed", at: now(), error: "Eval run did not complete" });
    } finally {
      run.finishedAt = now();
      run.events.push({ type: "tool", at: run.finishedAt, model: "", call: "eval:finished", ok: run.status === "completed", output: run.status });
      this.active.delete(run.id);
      this.saveFinished(run);
      this.registry.reloadEvalScores();
    }
  }

  private saveFinished(run: EvalRun): void {
    try {
      this.store.save(run);
    } catch (e) {
      const reason = storageFailure(e);
      console.warn(`Eval run ${run.id}: ${reason}`);
      run.status = "failed";
      run.events.push({ type: "failed", at: now(), error: reason });
      this.unsaved.set(run.id, run);
    }
  }

  private abandon(run: EvalRun, e: unknown): void {
    console.error(`Eval run ${run.id} failed: ${e instanceof Error ? e.message : String(e)}`);
    run.status = "failed";
    run.finishedAt ??= now();
    run.events.push({ type: "failed", at: run.finishedAt, error: "Eval run failed unexpectedly; see the service log" });
    this.active.delete(run.id);
    this.unsaved.set(run.id, run);
  }

  private async evaluateModel(context: ModelRun, tasks: EvalTask[]): Promise<void> {
    const results = new Map<Skill, EvalResult>();
    for (const skill of context.run.skills) {
      const result: EvalResult = { model: context.model, skill, score: 0, passed: 0, total: tasks.filter((t) => t.skill === skill).length, errors: 0, errored: false, timeMs: 0 };
      context.run.results.push(result);
      results.set(skill, result);
    }
    const outcomes = await Promise.allSettled(tasks.map((task) => this.evaluateTask(context, task, results.get(task.skill)!)));
    const errored = [...results.values()].some((result) => result.errors > 0);
    for (const result of results.values()) result.errored = errored;
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    if (rejected) throw rejected.reason;
  }

  private async evaluateTask(context: ModelRun, task: EvalTask, result: EvalResult): Promise<void> {
    const { run, model, stop, unavailable } = context;
    let release: () => void;
    try {
      release = await this.queue.take(`${run.id}:${task.id}:${model}`, model, "low", AbortSignal.any([stop, unavailable.signal]), { ages: false });
    } catch (e) {
      if (stop.aborted) return;
      if (!(e instanceof StoppedError)) throw e;
      run.events.push({ type: "failed", at: now(), error: `Eval task ${model}/${task.id} skipped: transport has not settled after cancellation` });
      result.errors++;
      this.countDone(context);
      return;
    }
    const started = Date.now();
    try {
      const reply = await this.answer(context, task, release);
      const passed = grade(reply.content, task.grader);
      if (passed) result.passed++;
      addUsage(result, reply.usage);
      run.events.push({ type: "tool", at: now(), model, call: `eval:${task.id}`, ok: passed, output: passed ? "passed" : "failed" });
    } catch (e) {
      if (e instanceof EvalInterrupted && e.pending) unavailable.abort();
      const reason = e instanceof GuardRefusal ? `was not sent: ${e.message}` : "got no answer: provider error or timeout";
      run.events.push({ type: "failed", at: now(), error: stop.aborted ? "Eval stopped" : `Eval task ${model}/${task.id} ${reason}` });
      if (stop.aborted) return;
      result.errors++;
    } finally {
      result.timeMs += Date.now() - started;
      result.score = result.passed / result.total;
    }
    this.countDone(context);
  }

  private countDone(context: ModelRun): void {
    context.run.completed++;
    try {
      this.store.save(context.run);
    } catch (e) {
      const reason = storageFailure(e);
      console.warn(`Eval run ${context.run.id}: ${reason}`);
      context.fail(reason);
    }
  }

  private async answer(context: ModelRun, task: EvalTask, release: () => void): Promise<{ content: string; usage?: Usage }> {
    const model = this.registry.list().find((m) => m.id === context.model);
    const provider = model && this.registry.provider(model.provider);
    if (!model || !provider) {
      release();
      throw new Error(`Model ${context.model} is no longer registered`);
    }
    const timeout = new AbortController();
    const signal = AbortSignal.any([timeout.signal, context.stop]);
    const timer = setTimeout(() => timeout.abort(), context.timeoutMs);
    let onAbort: () => void = () => undefined;
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("Eval interrupted"));
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    interrupted.catch(() => undefined);
    let response: Promise<Turn> | undefined;
    let settled = false;
    try {
      signal.throwIfAborted();
      let usage: Usage | undefined;
      const req = { onUsage: (reported: Usage) => { usage = reported; }, provider, model: model.name, messages: [{ role: "system" as const, content: SYSTEM }, { role: "user" as const, content: task.prompt }], temperature: 0, maxTokens: 512, timeoutMs: context.timeoutMs, signal };
      const job: Job = { data: "allow", by: OWNER_NAME, ref: context.run.id };
      const turn = this.turn && this.guard ? this.guard.turnFn(this.turn, job) : this.turn;
      const chat = this.chat && this.guard ? this.guard.chatFn(this.chat, job) : this.chat;
      response = Promise.resolve().then(() => turn ? turn(req) : chat!(req).then((content) => ({ content, toolCalls: [], usage }))).finally(() => {
        settled = true;
        release();
      });
      const reply = await Promise.race([response, interrupted]);
      return { content: reply.toolCalls.length ? "" : reply.content, usage: reply.usage };
    } catch (e) {
      if (!signal.aborted) throw e;
      if (response && !settled) await settlesWithin(response, SETTLE_GRACE_MS);
      throw new EvalInterrupted(response !== undefined && !settled);
    } finally {
      if (!response) release();
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }
}
