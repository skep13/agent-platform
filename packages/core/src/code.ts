import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { runAgent, type AgentStep } from "./agent.js";
import { describeChecks } from "./harness.js";
import { loadConfig, DEFAULT_CONFIG, type ProviderConfig } from "./config.js";
import { chatTurn, type TurnFn } from "./llm.js";
import { Registry } from "./registry.js";
import { keepStoredSecretsFromCommands } from "./secret-store.js";
import { applySandbox, commitSandbox, createSandbox, diffSandbox, removeSandbox, type Sandbox } from "./sandbox.js";

/**
 * `annex-code`: give a task, watch the agent work in its own worktree, then apply, revise or
 * reject the result. Output is plain lines: no colour, no cursor movement, nothing that depends
 * on a screen being redrawn, so it reads well with a screen reader and over a slow ssh link.
 */
export interface CodeIo {
  env: Record<string, string | undefined>;
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Asks one question and returns the answer. Absent when there is no one to ask. */
  ask?: (question: string) => Promise<string>;
  turn?: TurnFn;
  signal?: AbortSignal;
}

export const CODE_USAGE = `Usage: annex-code [options] "what you want done"

Runs a coding agent on a copy of your repository (a git worktree on a new branch). Your
checkout is not touched until you apply the result.

Options:
  --repo DIR        the repository to work on (default: the current folder)
  --base-url URL    an OpenAI-compatible API, ending in /v1 (default: from config.yaml,
                    else a local Ollama at http://127.0.0.1:11434/v1)
  --model NAME      the model to use (default: the worker chosen from your providers)
  --api-key-env VAR the environment variable holding the API key
  --no-ask          refuse commands outside the allowed list instead of asking
  --max-turns N     stop after N model turns (default 24)
  -h, --help        show this text

Plain output. Set NO_COLOR or pipe the output and nothing changes: it is always plain.`;

interface Parsed {
  task: string;
  repo?: string;
  baseUrl?: string;
  model?: string;
  apiKeyEnv?: string;
  noAsk: boolean;
  maxTurns?: number;
  help: boolean;
}

export function parseCodeArgs(argv: string[]): Parsed {
  const out: Parsed = { task: "", noAsk: false, help: false };
  const rest: string[] = [];
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") out.help = true;
    else if (a === "--no-ask") out.noAsk = true;
    else if (a === "--repo") out.repo = value(i++, a);
    else if (a === "--base-url") out.baseUrl = value(i++, a);
    else if (a === "--model") out.model = value(i++, a);
    else if (a === "--api-key-env") out.apiKeyEnv = value(i++, a);
    else if (a === "--max-turns") {
      const n = Number(value(i++, a));
      if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error("--max-turns must be a whole number from 1 to 200.");
      out.maxTurns = n;
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}.`);
    else rest.push(a);
  }
  out.task = rest.join(" ").trim();
  return out;
}

const indent = (text: string, n = 4): string =>
  text
    .split("\n")
    .slice(0, 8)
    .map((l) => " ".repeat(n) + l)
    .join("\n");

/** One line per step, the first lines of its output underneath. */
export function formatStep(step: AgentStep): string {
  const head = `${step.ok ? "ok  " : "FAIL"} ${step.call}`;
  const body = step.output.trim();
  return body ? `${head}\n${indent(body)}` : head;
}

async function chooseModel(args: Parsed, io: CodeIo): Promise<{ provider: ProviderConfig; model: string }> {
  if (args.baseUrl) {
    if (!args.model) throw new Error("--base-url needs --model too.");
    return { provider: { id: "cli", baseUrl: args.baseUrl, apiKeyEnv: args.apiKeyEnv }, model: args.model };
  }
  const { config } = (() => {
    try {
      return loadConfig();
    } catch {
      return { config: DEFAULT_CONFIG };
    }
  })();
  if (config.providers.length) {
    const registry = new Registry(config);
    await registry.refresh();
    const worker = args.model ? registry.list().find((m) => m.online && (m.id === args.model || m.name === args.model)) : registry.pick("worker", "code");
    const provider = worker && registry.provider(worker.provider);
    if (worker && provider) return { provider, model: worker.name };
    throw new Error(args.model ? `No online model called "${args.model}" in your providers.` : "None of your providers has an online model. Start one, or pass --base-url and --model.");
  }
  // Nothing configured: try the usual local server.
  const provider: ProviderConfig = { id: "ollama", baseUrl: "http://127.0.0.1:11434/v1" };
  if (args.model) return { provider, model: args.model };
  const res = await fetch(`${provider.baseUrl}/models`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  const body = res?.ok ? ((await res.json().catch(() => null)) as { data?: { id: string }[] } | null) : null;
  const first = body?.data?.[0]?.id;
  if (!first) throw new Error("No model server found. Start Ollama, or pass --base-url and --model (or set providers in config.yaml).");
  io.out(`model server: Ollama at ${provider.baseUrl}`);
  return { provider, model: first };
}

/** Runs `annex-code`. Returns the process exit code. */
export async function runCode(argv: string[], io: CodeIo): Promise<number> {
  let args: Parsed;
  try {
    args = parseCodeArgs(argv);
  } catch (e) {
    io.err(`annex-code: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (args.help) {
    io.out(CODE_USAGE);
    return 0;
  }
  if (!args.task) {
    io.err(`annex-code: say what you want done.\n\n${CODE_USAGE}`);
    return 2;
  }

  keepStoredSecretsFromCommands();
  let sandbox: Sandbox | undefined;
  try {
    const { provider, model } = await chooseModel(args, io);
    const repo = resolve(io.cwd, args.repo ?? ".");
    const id = randomBytes(6).toString("hex");
    const dataDir = io.env.ANNEX_DATA_DIR ?? join(io.env.HOME ?? ".", ".annex");
    sandbox = await createSandbox(repo, id, join(dataDir, "sandboxes"), io.signal);
    io.out(`repo:   ${sandbox.repo}`);
    io.out(`branch: ${sandbox.branch}`);
    io.out(`model:  ${model}`);
    io.out("");

    const always = new Set<string>();
    const approve =
      args.noAsk || !io.ask
        ? undefined
        : async (req: { command: string; reason: string }): Promise<boolean> => {
            const program = req.command.trim().split(/\s+/)[0] ?? "";
            if (always.has(program)) return true;
            io.out(`approval needed: ${req.command}`);
            io.out(`  ${req.reason}`);
            const answer = (await io.ask!("  Run it? [y]es once, [a]lways for this program, [n]o: ")).trim().toLowerCase();
            if (answer === "a" || answer === "always") {
              always.add(program);
              return true;
            }
            return answer === "y" || answer === "yes";
          };

    let task = args.task;
    for (;;) {
      const result = await runAgent({
        provider,
        model,
        turn: io.turn ?? chatTurn,
        task,
        root: sandbox.path,
        signal: io.signal,
        maxTurns: args.maxTurns,
        approve,
        onStep: (step) => io.out(formatStep(step)),
      });
      io.out("");
      io.out(`finished: ${result.stopReason}, ${result.turns} turns, ${result.steps} tool calls`);
      if (result.checks) io.out(describeChecks(result.checks));
      if (result.summary) io.out(`\nThe model says:\n${indent(result.summary, 2)}`);

      const diff = await diffSandbox(sandbox, io.signal);
      io.out("");
      if (!diff.files.length) io.out("No files were changed.");
      else {
        io.out(`Files changed (${diff.files.length}):`);
        for (const f of diff.files) io.out(`  ${f}`);
        io.out("");
        io.out(diff.patch);
      }

      if (!io.ask) {
        const kept = diff.files.length ? await commitSandbox(sandbox, `Annex: ${args.task.slice(0, 60)}`) : false;
        io.out(
          kept
            ? `Nothing was applied. Review it with:\n  git -C ${sandbox.repo} diff HEAD...${sandbox.branch}\nApply it with:\n  git -C ${sandbox.repo} merge --no-ff ${sandbox.branch}\nDiscard it with:\n  git -C ${sandbox.repo} worktree remove --force ${sandbox.path} && git -C ${sandbox.repo} branch -D ${sandbox.branch}`
            : "Nothing to apply.",
        );
        if (!kept) await removeSandbox(sandbox);
        return 0;
      }

      const answer = (await io.ask("\n[a]pply, [r]evise with a note, [x] reject, [k]eep the branch: ")).trim();
      const key = answer.toLowerCase();
      if (key.startsWith("a")) {
        const done = await applySandbox(sandbox, `Annex: ${args.task.slice(0, 60)}`, io.signal);
        io.out(done.merged ? `Applied. ${sandbox.branch} was merged into your current branch and its worktree removed.` : "Nothing to apply.");
        return 0;
      }
      if (key.startsWith("x")) {
        await removeSandbox(sandbox);
        io.out("Rejected. The branch and worktree are removed.");
        return 0;
      }
      if (key.startsWith("k")) {
        await commitSandbox(sandbox, `Annex: ${args.task.slice(0, 60)}`);
        io.out(`Kept. The work is on ${sandbox.branch} in ${sandbox.path}.`);
        return 0;
      }
      if (key.startsWith("r")) {
        const note = answer.replace(/^r(evise)?\s*/i, "").trim() || (await io.ask("What should change? ")).trim();
        if (!note) continue;
        task = `${args.task}\n\nThe owner reviewed your work and asks for this change:\n${note}`;
        io.out("");
        continue;
      }
      io.out("Choose a, r, x or k.");
      task = `${args.task}\n\n(Continue from the current state of the files.)`;
      // Ask again without running the agent: loop back to the prompt.
      for (;;) {
        const again = (await io.ask("[a]pply, [r]evise, [x] reject, [k]eep: ")).trim().toLowerCase();
        if (again.startsWith("a")) {
          const done = await applySandbox(sandbox, `Annex: ${args.task.slice(0, 60)}`, io.signal);
          io.out(done.merged ? "Applied." : "Nothing to apply.");
          return 0;
        }
        if (again.startsWith("x")) {
          await removeSandbox(sandbox);
          io.out("Rejected.");
          return 0;
        }
        if (again.startsWith("k")) {
          await commitSandbox(sandbox, `Annex: ${args.task.slice(0, 60)}`);
          io.out(`Kept on ${sandbox.branch}.`);
          return 0;
        }
        if (again.startsWith("r")) break;
      }
    }
  } catch (e) {
    io.err(`annex-code: ${e instanceof Error ? e.message : String(e)}`);
    if (sandbox) io.err(`The worktree is still at ${sandbox.path} on ${sandbox.branch}.`);
    return 1;
  }
}
