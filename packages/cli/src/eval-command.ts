import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printable } from "./printable.js";

export type EvalSkill = "answer" | "code" | "research" | "ops";

export interface EvalView {
  id: string;
  version: string;
  status: "running" | "completed" | "stopped" | "failed";
  completed: number;
  total: number;
  results: { model: string; skill: EvalSkill; score: number; passed: number; total: number; timeMs: number; inputTokens?: number; outputTokens?: number; cost?: number }[];
}

export async function evalCommand(client: Client, options: { model?: string; skill?: EvalSkill }, print: (text: string) => void, json: boolean, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new RequestError("Eval stopped before starting");
  let run = await client.startEval(options);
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
    print("MODEL  SKILL  SCORE  PASSED  TIME(ms)  INPUT  OUTPUT  COST");
    for (const result of run.results) print(`${printable(result.model)}  ${result.skill}  ${result.score.toFixed(3)}  ${result.passed}/${result.total}  ${result.timeMs}  ${result.inputTokens ?? "?"}  ${result.outputTokens ?? "?"}  ${result.cost ?? "?"}`);
    print(`Eval ${run.status} (${run.version}): ${run.completed}/${run.total}`);
  }
  if (run.status !== "completed") throw new RequestError(`Eval ${run.status}`);
}
