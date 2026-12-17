#!/usr/bin/env node
import { constants } from "node:os";
import { createInterface } from "node:readline/promises";
import { runAcp } from "./acp.js";
import { run } from "./cli.js";
import { exitOnBrokenPipe } from "./pipes.js";

const ACP_HALT_CAP_MS = 3000;

// Only `annex code` asks questions, so only it needs a prompt on the terminal.
const VALUE_OPTIONS = new Set(["--server", "--token", "--timeout", "--repo", "--model", "--resume", "--skill", "--max"]);
/** The first word that is not an option or an option's value: the command, wherever the options sit. */
const commandName = (argv: string[]): string | undefined => {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") return argv[i + 1];
    if (VALUE_OPTIONS.has(a)) i++;
    else if (!a.startsWith("-")) return a;
  }
  return undefined;
};
const command = commandName(process.argv.slice(2));
const ASKING_COMMANDS = new Set(["code", "chat", "reviews", "setup", "eval"]);
const interactive = ASKING_COMMANDS.has(command ?? "") && Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const abort = new AbortController();
let turn = new AbortController();
const haltAcpThenExit = (code: number) => {
  abort.abort();
  setTimeout(() => process.exit(code), ACP_HALT_CAP_MS).unref();
};
const onBrokenPipe = command === "acp" ? haltAcpThenExit : process.exit;
exitOnBrokenPipe(process.stdout, onBrokenPipe);
exitOnBrokenPipe(process.stderr, onBrokenPipe);
if (command === "acp") {
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => haltAcpThenExit(128 + constants.signals[signal]));
}
const interrupt = () => {
  if (command === "chat") {
    if (turn.signal.aborted) process.exit(130);
    turn.abort();
    console.log("\n(stopping. Press Ctrl-C again to quit)");
    return;
  }
  if (abort.signal.aborted) process.exit(130);
  abort.abort();
  if (command === "acp") return;
  console.log("\nStopping the task on the server. Press Ctrl-C again to quit now.");
};
process.on("SIGINT", interrupt);
rl?.on("SIGINT", interrupt); // a terminal sends Ctrl-C to readline, not to the process

process.exitCode = command === "acp" && !process.argv.includes("--help") && !process.argv.includes("-h")
  ? await runAcp(process.argv.slice(2), process.env, process.stdin, process.stdout, abort.signal)
  : await run(process.argv.slice(2), {
  ask: rl ? (q) => rl.question(q) : undefined,
  signal: abort.signal,
  turnSignal: () => (turn = new AbortController()).signal,
  write: (text) => process.stdout.write(text),
  env: process.env,
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
rl?.close();
