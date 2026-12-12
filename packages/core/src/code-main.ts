#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { runCode } from "./code.js";
import { adoptLegacy } from "./legacy.js";

adoptLegacy();

const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const abort = new AbortController();
process.on("SIGINT", () => {
  if (abort.signal.aborted) process.exit(130);
  abort.abort();
  console.log("\nStopping. Press Ctrl-C again to quit now.");
});

process.exitCode = await runCode(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  ask: rl ? (q) => rl.question(q) : undefined,
  signal: abort.signal,
});
rl?.close();
