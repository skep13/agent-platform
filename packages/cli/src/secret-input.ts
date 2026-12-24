import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { askOn } from "./ask.js";

export interface TerminalInput extends NodeJS.ReadableStream {
  isTTY?: boolean;
}

async function readAll(input: TerminalInput): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

export async function readSecretFrom(input: TerminalInput, show: (text: string) => void, question: string): Promise<string> {
  if (!input.isTTY) return readAll(input);
  show(question);
  const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input, output: hidden, terminal: true, historySize: 0 });
  try {
    return await askOn(rl)("");
  } finally {
    rl.close();
    show("\n");
  }
}
