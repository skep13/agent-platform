// Gives a model the tasks through Oriel's own chat service and grades what it leaves. See README.md.
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accounts, widePath } from "../../packages/core/src/accounts.js";
import { ChatService, type ChatEvent } from "../../packages/core/src/chat-service.js";
import { normalizeConfig } from "../../packages/core/src/config.js";
import { chatTurn, type TurnFn } from "../../packages/core/src/llm.js";
import { EFFORTS, Registry } from "../../packages/core/src/registry.js";
import { setSecondLook } from "../../packages/core/src/second-look.js";
import { SessionStore } from "../../packages/core/src/sessions.js";
import { failedChecks, writeProject } from "./check.mjs";
import { hard } from "./hard.mjs";
import { heldOut } from "./held-out.mjs";
import { tasks } from "./tasks.mjs";

const option = (name: string, or: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? or : (process.argv[at + 1] ?? or);
};
const url = option("url", "http://127.0.0.1:11434/v1");
const model = option("model", "");
const label = option("label", "run");
const out = option("out", "");
const times = Number(option("times", "1"));
const only = option("only", "").split(",").filter(Boolean);
// With --account the model is one of your own Claude or ChatGPT sign-in, and the runs use your plan.
const isAccount = process.argv.includes("--account");
const effort = EFFORTS.find((e) => e === option("effort", ""));
const accounts = isAccount ? new Accounts() : undefined;
if (isAccount) process.env.PATH = widePath();
await accounts?.check();
if (isAccount && !accounts!.models().some((m) => m.name === model)) throw new Error(`Models of your accounts: ${accounts!.models().map((m) => `${m.name} (${(m.efforts ?? []).join(" ")})`).join(", ")}`);
if (!model) throw new Error("Say which model: --model NAME");

let tokensIn = 0;
let tokensOut = 0;
let calls = 0;
const counting: TurnFn = async (req) => {
  calls++;
  return chatTurn({
    ...req,
    onUsage: (usage) => {
      tokensIn += usage.inputTokens ?? 0;
      tokensOut += usage.outputTokens ?? 0;
      req.onUsage?.(usage);
    },
  });
};

const totals = { solved: 0, passed: 0, checks: 0, ran: 0, errors: 0, seconds: 0 };
for (let round = 1; round <= times; round++) {
  for (const task of (process.argv.includes("--hard") ? hard : process.argv.includes("--held-out") ? heldOut : tasks).filter((t) => !only.length || only.includes(t.id))) {
    const repo = writeProject(task);
    const home = mkdtempSync(join(tmpdir(), "oriel-bench-home-"));
    if (process.argv.includes("--second-look")) setSecondLook(home, true);
    const registry = new Registry(normalizeConfig({ providers: [{ id: "bench", baseUrl: url }], models: { [`bench/${model}`]: { roles: ["worker"], skills: ["code"], score: 0.9 } } }), async () => [model], ...(accounts ? [() => accounts.models()] : []));
    await registry.refresh();
    const chats = new ChatService({ registry, turn: counting, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => repo, ...(accounts ? { accounts } : {}) });
    const { id } = await chats.create({ repo });
    if (accounts) await chats.setModel(id, model);
    // Claude and ChatGPT look around with shell lines, which Allow asks about. In Auto the safety check decides.
    if (accounts) await chats.setMode(id, "build", true);
    if (effort) await chats.setEffort(id, effort);
    const steps: string[] = [];
    chats.subscribe(id, 0, (_seq: number, e: ChatEvent) => {
      // Nobody is there to ask, so what needs a yes is refused, as when the owner is away.
      if (e.type === "approval") queueMicrotask(() => chats.answerApproval(id, e.id, "deny"));
      if (e.type === "step") steps.push(`${e.ok ? "" : "FAILED "}${e.call}`);
    });
    [tokensIn, tokensOut, calls] = [0, 0, 0];
    const started = Date.now();
    let said = "";
    let error = "";
    try {
      said = await chats.ask(id, task.request);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const failed = failedChecks(task, new SessionStore(home).load(id)!.sandboxPath);
    const proof = (await chats.diff(id)).proof?.state;
    const line = { label, round, task: task.id, solved: !error && !failed.length, failed, checks: task.checks.length, seconds, calls, tokensIn, tokensOut, proof, error, said, steps };
    if (out) appendFileSync(out, `${JSON.stringify(line)}\n`);
    if (error) totals.errors++;
    else {
      totals.ran++;
      totals.solved += Number(!failed.length);
      totals.checks += task.checks.length;
      totals.passed += task.checks.length - failed.length;
      totals.seconds += seconds;
    }
    console.log(`${label} ${round} ${task.id}: ${error ? `no result (${error})` : failed.length ? `missed ${failed.join(", ")}` : "solved"} · ${seconds} s, ${calls} calls, ${tokensIn} in, ${tokensOut} out, proof ${proof ?? "none"}`);
  }
}
console.log(`${label}: solved ${totals.solved} of ${totals.ran}, ${totals.passed} of ${totals.checks} checks, ${totals.seconds} s${totals.errors ? `, ${totals.errors} without a result` : ""}`);
process.exit(0);
