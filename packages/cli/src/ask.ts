import type { Interface } from "node:readline/promises";

/** Asks on the terminal. The question fails when the input ends (Ctrl-D), which readline alone leaves waiting for ever, or when `signal` gives up on it. */
export function askOn(rl: Interface): (question: string, signal?: AbortSignal) => Promise<string> {
  return (question, signal) => {
    const ended = new AbortController();
    const onClose = () => ended.abort();
    rl.once("close", onClose);
    return rl.question(question, { signal: signal ? AbortSignal.any([signal, ended.signal]) : ended.signal }).finally(() => rl.off("close", onClose));
  };
}
