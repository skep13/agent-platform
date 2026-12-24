#!/usr/bin/env node
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { runChat } from "./chat.js";
import { adoptLegacy } from "./legacy.js";

adoptLegacy();

let muted = false;
const output = new Writable({
  write(chunk, _enc, cb) {
    if (!muted) process.stdout.write(chunk);
    cb();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
const queue: string[] = [];
let waiting: ((l: string | null) => void) | undefined;
let closed = false;
rl.on("line", (l) => (waiting ? ((w) => ((waiting = undefined), w(l)))(waiting) : queue.push(l)));
rl.on("close", () => {
  closed = true;
  waiting?.(null);
});

const read = (prompt: string): Promise<string | null> =>
  new Promise((resolve) => {
    process.stdout.write(prompt);
    if (queue.length) return resolve(queue.shift()!);
    if (closed) return resolve(null);
    waiting = resolve;
  });
/** A person's typing: a line typed ahead never answers a question that came later. Piped input has no "later", so it is read in order. */
const typing = Boolean(process.stdin.isTTY);
const readFresh = (prompt: string): Promise<string | null> => {
  if (!typing) return read(prompt);
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    if (closed) return resolve(null);
    waiting = resolve;
  });
};
const typed = (): string[] => {
  const lines: string[] = [];
  while (queue.length && !queue[0]!.trim().startsWith("/")) lines.push(queue.shift()!);
  return lines.filter((l) => l.trim());
};
const readSecret = async (prompt: string): Promise<string | null> => {
  muted = true;
  const v = await readFresh(prompt);
  muted = false;
  process.stdout.write("\n");
  return v;
};

let controller = new AbortController();
const interrupt = () => {
  if (!controller.signal.aborted) {
    controller.abort();
    process.stdout.write("\n(stopped. Press Ctrl-C again to quit)\n");
  } else process.exit(130);
};
process.on("SIGINT", interrupt);
rl.on("SIGINT", interrupt); // a terminal sends Ctrl-C to readline, not to the process

process.exitCode = await runChat(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  write: (t) => process.stdout.write(t),
  line: (t) => process.stdout.write(`${t}\n`),
  read,
  readFresh,
  ...(typing ? { typed } : {}),
  readSecret,
  banner: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  turnSignal: () => (controller = new AbortController()).signal,
});
rl.close();
