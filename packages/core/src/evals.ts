import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { SKILLS, type Skill } from "./config.js";
import { EVAL_VERSION, evalTasks, grade, type EvalTask } from "./eval-tasks.js";
import { EvalStore, type EvalResult, type EvalRun } from "./eval-store.js";
import { StoppedError } from "./gate.js";
import type { ChatFn, Turn, TurnFn, Usage } from "./llm.js";
import type { Registry } from "./registry.js";
import type { JobQueue } from "./queue.js";

const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_EVAL_TIMEOUT_MS = 300_000;
const SETTLE_GRACE_MS = 250;
const SYSTEM = "Solve the supplied task using only its material. Follow the requested output format. You have no tools. Do not execute code, commands or network requests.";
const USAGE_KEYS = ["inputTokens", "outputTokens", "cost"] as const;

class EvalInterrupted extends Error {
  constructor(readonly pending: boolean) {
    super("Eval task interrupted");
  }
}

interface ModelRun {
  run: EvalRun;
  model: string;
  timeoutMs: number;
  stop: AbortSignal;
  unavailable: AbortController;
}

const now = () => new Date().toISOString();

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

  constructor(
    private registry: Registry,
    readonly store: EvalStore,
    private queue: JobQueue,
    private chat?: ChatFn,
    private turn?: TurnFn,
  ) {}

  start(options: { model?: string; skill?: Skill; timeoutMs?: number } = {}): EvalRun {
    if (this.active.size) throw new Error("An eval is already running");
    if (options.skill !== undefined && !SKILLS.includes(options.skill)) throw new Error("Unknown eval skill");
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_EVAL_TIMEOUT_MS) throw new Error(`Eval timeout must be 1 to ${MAX_EVAL_TIMEOUT_MS} ms`);
    const models = this.registry.list().filter((m) => m.online && (options.model === undefined || m.id === options.model));
    if (!models.length) throw new Error("No matching online model");
    if (!this.chat && !this.turn) throw new Error("No eval model transport configured");
    const skills = options.skill ? [options.skill] : [...SKILLS];
    const tasks = evalTasks.filter((task) => skills.includes(task.skill));
    const run: EvalRun = {
      id: randomUUID(), version: EVAL_VERSION, status: "running", createdAt: now(),
      models: models.map((m) => m.id), skills, completed: 0, total: tasks.length * models.length, results: [],
      events: [{ type: "created", at: now(), prompt: "Model evaluation" }],
    };
    this.store.save(run);
    const abort = new AbortController();
    const done = Promise.resolve().then(() => this.execute(run, tasks, timeoutMs, abort.signal));
    this.active.set(run.id, { run, abort, done });
    return run;
  }

  get(id: string): EvalRun | undefined {
    return this.active.get(id)?.run ?? this.store.runs().find((run) => run.id === id);
  }

  stop(id: string): EvalRun | undefined {
    this.active.get(id)?.abort.abort();
    return this.get(id);
  }

  stopAll(): void {
    for (const entry of this.active.values()) entry.abort.abort();
  }

  async wait(id: string): Promise<void> {
    await this.active.get(id)?.done;
  }

  private async execute(run: EvalRun, tasks: EvalTask[], timeoutMs: number, stop: AbortSignal): Promise<void> {
    try {
      const outcomes = await Promise.allSettled(run.models.map((model) => this.evaluateModel({ run, model, timeoutMs, stop, unavailable: new AbortController() }, tasks)));
      const failed = outcomes.some((outcome) => outcome.status === "rejected");
      run.status = stop.aborted ? "stopped" : failed ? "failed" : "completed";
      if (failed && !stop.aborted) run.events.push({ type: "failed", at: now(), error: "Eval run did not complete" });
    } finally {
      run.finishedAt = now();
      run.events.push({ type: "tool", at: run.finishedAt, model: "", call: "eval:finished", ok: run.status === "completed", output: run.status });
      this.active.delete(run.id);
      this.store.save(run);
      this.registry.reloadEvalScores();
    }
  }

  private async evaluateModel(context: ModelRun, tasks: EvalTask[]): Promise<void> {
    const results = new Map<Skill, EvalResult>();
    for (const skill of context.run.skills) {
      const result: EvalResult = { model: context.model, skill, score: 0, passed: 0, total: tasks.filter((t) => t.skill === skill).length, timeMs: 0 };
      context.run.results.push(result);
      results.set(skill, result);
    }
    const outcomes = await Promise.allSettled(tasks.map((task) => this.evaluateTask(context, task, results.get(task.skill)!)));
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    if (rejected) throw rejected.reason;
  }

  private async evaluateTask(context: ModelRun, task: EvalTask, result: EvalResult): Promise<void> {
    const { run, model, stop, unavailable } = context;
    let release: () => void;
    try {
      release = await this.queue.take(`${run.id}:${task.id}:${model}`, model, "low", AbortSignal.any([stop, unavailable.signal]));
    } catch (e) {
      if (stop.aborted) return;
      if (!(e instanceof StoppedError)) throw e;
      run.events.push({ type: "failed", at: now(), error: `Eval task ${model}/${task.id} skipped: transport has not settled after cancellation` });
      this.countDone(run);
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
      run.events.push({ type: "failed", at: now(), error: stop.aborted ? "Eval stopped" : `Eval task ${model}/${task.id} failed or timed out` });
      if (stop.aborted) return;
    } finally {
      result.timeMs += Date.now() - started;
      result.score = result.passed / result.total;
    }
    this.countDone(run);
  }

  private countDone(run: EvalRun): void {
    run.completed++;
    this.store.save(run);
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
      response = Promise.resolve().then(() => this.turn ? this.turn(req) : this.chat!(req).then((content) => ({ content, toolCalls: [], usage }))).finally(() => {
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
