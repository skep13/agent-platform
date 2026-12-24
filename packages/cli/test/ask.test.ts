import { createInterface } from "node:readline/promises";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { askOn, typedOn } from "../src/ask.js";

function terminal() {
  const input = new PassThrough();
  const rl = createInterface({ input, output: new PassThrough() });
  return { input, rl, ask: askOn(rl) };
}

it("a waiting question fails when the input ends, and so does the next one", async () => {
  const { input, ask } = terminal();
  const waiting = ask("you> ");
  input.end();
  await expect(waiting).rejects.toThrow();
  await expect(ask("keep? ")).rejects.toThrow();
});

it("a question given up on leaves the terminal free for the next one", async () => {
  const { input, rl, ask } = terminal();
  const listeners = rl.listenerCount("close");
  const stop = new AbortController();
  const waiting = ask("Allow? ", stop.signal);
  stop.abort();
  await expect(waiting).rejects.toThrow();
  const next = ask("you> ");
  input.write("hello\n");
  expect(await next).toBe("hello");
  await new Promise((r) => setImmediate(r));
  expect(rl.listenerCount("close")).toBe(listeners);
});

it("lines typed with no question waiting are kept, and never answer a later question", async () => {
  const { input, rl, ask } = terminal();
  const typed = typedOn(rl);
  input.write("yes\nsecond\n");
  await new Promise((r) => setImmediate(r));
  const question = ask("Allow? ");
  input.write("no\n");
  expect(await question).toBe("no");
  expect(typed.next()).toBe("yes");
  const heard: string[] = [];
  const stop = typed.listen((line) => heard.push(line));
  input.write("third\n");
  await new Promise((r) => setImmediate(r));
  stop();
  input.write("fourth\n");
  await new Promise((r) => setImmediate(r));
  expect(heard).toEqual(["second", "third"]);
  expect(typed.next()).toBe("fourth");
  expect(typed.next()).toBeUndefined();
});
