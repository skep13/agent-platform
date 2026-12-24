import type { Interface } from "node:readline/promises";

/** Lines typed when no question was waiting for one: while the agent works, or the rest of several lines pasted at once. */
export interface TypedLines {
  /** The oldest line nobody has taken. */
  next: () => string | undefined;
  /** Hands over what is there and every later line, until the returned function is called. */
  listen: (take: (line: string) => void) => () => void;
}

/** Keeps the lines readline would otherwise drop. An answer to a question never lands here, and a line here never answers one. */
export function typedOn(rl: Interface): TypedLines {
  const kept: string[] = [];
  let taker: ((line: string) => void) | undefined;
  rl.on("line", (line) => (taker ? taker(line) : kept.push(line)));
  return {
    next: () => kept.shift(),
    listen: (take) => {
      taker = take;
      for (const line of kept.splice(0)) take(line);
      return () => {
        if (taker === take) taker = undefined;
      };
    },
  };
}

/** Asks on the terminal. The question fails when the input ends (Ctrl-D), which readline alone leaves waiting for ever, or when `signal` gives up on it. */
export function askOn(rl: Interface): (question: string, signal?: AbortSignal) => Promise<string> {
  return (question, signal) => {
    const ended = new AbortController();
    const onClose = () => ended.abort();
    rl.once("close", onClose);
    return rl.question(question, { signal: signal ? AbortSignal.any([signal, ended.signal]) : ended.signal }).finally(() => rl.off("close", onClose));
  };
}
