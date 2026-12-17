import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printable } from "./printable.js";

export type EvalSkill = "answer" | "code" | "research" | "ops";

export interface EvalSelection {
  models?: string[];
  all?: true;
  max?: number;
  skill?: EvalSkill;
}

export interface EvalPlan {
  models: string[];
  skills: EvalSkill[];
  requests: number;
}

export interface EvalView {
  id: string;
  version: string;
  status: "running" | "completed" | "stopped" | "failed";
  completed: number;
  total: number;
  results: { model: string; skill: EvalSkill; score: number; passed: number; total: number; errors: number; errored: boolean; timeMs: number; inputTokens?: number; outputTokens?: number; cost?: number }[];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function planLines(plan: EvalPlan): string[] {
  return [`Eval plan: ${plural(plan.models.length, "model")}, ${plural(plan.requests, "request")} (${plan.skills.join(", ")})`, ...plan.models.map((model) => `  ${printable(model)}`)];
}

async function confirmed(ask: ((question: string) => Promise<string>) | undefined): Promise<boolean> {
  if (!ask) throw new RequestError("Nothing started: run annex eval in a terminal to confirm, or add --yes");
  const answer = (await ask("Start this eval? Paid providers may charge for these requests. [y/N] ")).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

export async function evalCommand(client: Client, selection: EvalSelection, yes: boolean, print: (text: string) => void, json: boolean, io: { ask?: (question: string) => Promise<string>; signal?: AbortSignal }): Promise<void> {
  const signal = io.signal;
  const plan = await client.planEval(selection);
  if (json) print(JSON.stringify({ plan }));
  else planLines(plan).forEach(print);
  if (!yes && !(await confirmed(io.ask))) {
    print("Nothing started.");
    return;
  }
  if (signal?.aborted) throw new RequestError("Eval stopped before starting");
  let run = await client.startEval(selection);
  let shown = -1;
  while (run.status === "running") {
    if (run.completed !== shown) {
      print(json ? JSON.stringify({ id: run.id, completed: run.completed, total: run.total }) : `Eval ${run.id}: ${run.completed}/${run.total}`);
      shown = run.completed;
    }
    if (signal?.aborted) {
      await client.stopEval(run.id);
    } else {
      try {
        await delay(250, undefined, { signal });
      } catch (e) {
        if (!signal?.aborted) throw e;
        await client.stopEval(run.id);
      }
    }
    run = await client.eval(run.id);
    if (signal?.aborted && run.status === "running") await delay(50);
  }
  if (json) print(JSON.stringify(run, null, 2));
  else {
    print("MODEL  SKILL  SCORE  PASSED  ERRORS  TIME(ms)  INPUT  OUTPUT  COST");
    for (const result of run.results) print(`${printable(result.model)}  ${result.skill}  ${result.errored ? "errored" : result.score.toFixed(3)}  ${result.passed}/${result.total}  ${result.errors}  ${result.timeMs}  ${result.inputTokens ?? "?"}  ${result.outputTokens ?? "?"}  ${result.cost ?? "?"}`);
    if (run.results.some((result) => result.errored)) print("Errored models had provider errors or timeouts; their scores are not used for routing.");
    print(`Eval ${run.status} (${run.version}): ${run.completed}/${run.total}`);
  }
  if (run.status !== "completed") throw new RequestError(`Eval ${run.status}`);
}
