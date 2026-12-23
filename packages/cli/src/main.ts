#!/usr/bin/env node
import { constants } from "node:os";
import { createInterface } from "node:readline/promises";
import { runAcp } from "./acp.js";
import { words } from "./args.js";
import { askOn, typedOn } from "./ask.js";
import { run } from "./cli.js";
import { exitOnBrokenPipe } from "./pipes.js";
import { readSecretFrom } from "./secret-input.js";

const ACP_HALT_CAP_MS = 3000;

const given = words(process.argv.slice(2));
const command = given[0];
/** `annex chat`, or `annex code` with no request: a session where Ctrl-C stops the turn, not the program. */
const session = command === "chat" || (command === "code" && given.length === 1);
const ASKING_COMMANDS = new Set(["code", "chat", "reviews", "setup", "eval", "share"]);
const interactive = ASKING_COMMANDS.has(command ?? "") && Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const askOnce = async (question: string): Promise<string> => {
  const once = createInterface({ input: process.stdin, output: process.stdout });
  return askOn(once)(question).finally(() => once.close());
};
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
  if (session) {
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
  ask: rl ? askOn(rl) : undefined,
  typed: rl && session ? typedOn(rl) : undefined,
  askOnce: process.stdin.isTTY && process.stdout.isTTY ? askOnce : undefined,
  readSecret: (question) => readSecretFrom(process.stdin, (text) => process.stderr.write(text), question),
  signal: abort.signal,
  turnSignal: () => (turn = new AbortController()).signal,
  write: (text) => process.stdout.write(text),
  env: process.env,
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
rl?.close();
