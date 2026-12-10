#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./cli.js";
import { exitOnBrokenPipe } from "./pipes.js";

// Tether was called Annex: still accept ANNEX_* settings.
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("ANNEX_") && process.env[`TETHER_${k.slice(6)}`] === undefined) process.env[`TETHER_${k.slice(6)}`] = v;

exitOnBrokenPipe(process.stdout, process.exit);
exitOnBrokenPipe(process.stderr, process.exit);

// Only `tether code` asks questions, so only it needs a prompt on the terminal.
const VALUE_OPTIONS = new Set(["--server", "--token", "--timeout", "--repo", "--model", "--resume"]);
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
const interactive = (command === "code" || command === "chat") && Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const abort = new AbortController();
let turn = new AbortController();
const interrupt = () => {
  if (command === "chat") {
    if (turn.signal.aborted) process.exit(130);
    turn.abort();
    console.log("\n(stopping. Press Ctrl-C again to quit)");
    return;
  }
  if (abort.signal.aborted) process.exit(130);
  abort.abort();
  console.log("\nStopping the task on the server. Press Ctrl-C again to quit now.");
};
process.on("SIGINT", interrupt);
rl?.on("SIGINT", interrupt); // a terminal sends Ctrl-C to readline, not to the process

process.exitCode = await run(process.argv.slice(2), {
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
