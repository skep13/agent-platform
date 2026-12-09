#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./cli.js";
import { exitOnBrokenPipe } from "./pipes.js";

exitOnBrokenPipe(process.stdout, process.exit);
exitOnBrokenPipe(process.stderr, process.exit);

// Only `annex code` asks questions, so only it needs a prompt on the terminal.
const interactive = process.argv[2] === "code" && Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const abort = new AbortController();
process.on("SIGINT", () => {
  if (abort.signal.aborted) process.exit(130);
  abort.abort();
  console.log("\nStopping the task on the server. Press Ctrl-C again to quit now.");
});

process.exitCode = await run(process.argv.slice(2), {
  ask: rl ? (q) => rl.question(q) : undefined,
  signal: abort.signal,
  env: process.env,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
rl?.close();
