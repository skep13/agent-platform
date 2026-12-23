import { createRequire } from "node:module";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { BYTES_PER_MB, cleanUploadName, UploadError, wellFormed, type UploadFile } from "./uploads.js";

export interface PdfLimits {
  pages: number;
  chars: number;
  milliseconds: number;
  memoryMB: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = { pages: 200, chars: 1_000_000, milliseconds: 20_000, memoryMB: 512 };

type Reply = { text: string } | { pages: number } | { overChars: true } | { locked: true } | { broken: true };

const PDF_EXTENSION = ".pdf";
const PDF_START = "%PDF-";
const MEMORY_CHECK_MS = 50;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const READER = pathToFileURL(createRequire(import.meta.url).resolve("unpdf")).href;

const READ_IN_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { bytes, pages, chars, reader } = workerData;
const read = async () => {
  const { getDocumentProxy } = await import(reader);
  const document = await getDocumentProxy(bytes, { verbosity: 0 });
  if (document.numPages > pages) return { pages: document.numPages };
  const found = [];
  let length = 0;
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const parts = page.streamTextContent().getReader();
    let text = "";
    for (let part = await parts.read(); !part.done; part = await parts.read()) {
      for (const item of part.value.items) if (typeof item.str === "string") text += item.str + (item.hasEOL ? "\\n" : "");
      if (length + text.length > chars) return { overChars: true };
    }
    length += text.length;
    if (text.trim()) found.push("[page " + number + "]\\n" + text.trim());
    page.cleanup();
  }
  return { text: found.join("\\n\\n") };
};
read().catch((e) => (e && e.name === "PasswordException" ? { locked: true } : { broken: true })).then((reply) => parentPort.postMessage(reply));
`;

function readInWorker(name: string, bytes: Uint8Array, limits: PdfLimits): Promise<Reply> {
  const { pages, chars, milliseconds, memoryMB } = limits;
  const tooLarge = (why: string) => new UploadError(`${name} was not read: it ${why}. Send the part you need as text`, "too_large");
  const outOfMemory = () => tooLarge(`needs more than ${memoryMB} MB of memory`);
  return new Promise<Reply>((resolve, reject) => {
    const memoryAtStart = process.memoryUsage.rss();
    const worker = new Worker(READ_IN_WORKER, {
      eval: true,
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      workerData: { bytes: Uint8Array.from(bytes), pages, chars, reader: READER },
      resourceLimits: { maxOldGenerationSizeMb: memoryMB },
    });
    let isFinished = false;
    const finish = (settle: () => void) => {
      if (isFinished) return;
      isFinished = true;
      clearTimeout(deadline);
      clearInterval(memory);
      void worker.terminate().then(settle, settle);
    };
    const deadline = setTimeout(() => finish(() => reject(tooLarge("took too long"))), milliseconds);
    const memory = setInterval(() => {
      if (process.memoryUsage.rss() - memoryAtStart > memoryMB * BYTES_PER_MB) finish(() => reject(outOfMemory()));
    }, MEMORY_CHECK_MS);
    worker.once("message", (reply: Reply) => finish(() => resolve(reply)));
    worker.once("error", (e: NodeJS.ErrnoException) => finish(() => reject(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? outOfMemory() : new Error(`The PDF reader stopped: ${e.message}`, { cause: e }))));
    worker.once("exit", () => finish(() => reject(new Error("The PDF reader ended without an answer"))));
  });
}

let lastRead: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(read: () => Promise<T>): Promise<T> {
  const next = lastRead.then(read);
  lastRead = next.catch(() => undefined);
  return next;
}

export async function pdfText(name: string, bytes: Uint8Array, limits: PdfLimits = DEFAULT_PDF_LIMITS): Promise<string> {
  if (Buffer.from(bytes.subarray(0, PDF_START.length)).toString("latin1") !== PDF_START) throw new UploadError(`${name} is not a PDF`, "invalid");
  const reply = await oneAtATime(() => readInWorker(name, bytes, limits));
  if ("pages" in reply) throw new UploadError(`${name} has ${reply.pages} pages; a PDF can have at most ${limits.pages}`, "too_large");
  if ("overChars" in reply) throw new UploadError(`${name} holds more than ${limits.chars} characters of text`, "too_large");
  if ("locked" in reply) throw new UploadError(`${name} is protected by a password`, "invalid");
  if ("broken" in reply) throw new UploadError(`${name} could not be read as a PDF`, "invalid");
  const text = wellFormed(reply.text).replace(CONTROL_CHARACTERS, "");
  if (!text) throw new UploadError(`${name} holds no text (a scan is only pictures). Send its pages as images`, "invalid");
  return text;
}

export async function withPdfText(files: UploadFile[]): Promise<UploadFile[]> {
  const read: UploadFile[] = [];
  for (const file of files) {
    const isPdf = extname(file.name).toLowerCase() === PDF_EXTENSION;
    read.push(isPdf ? { name: `${file.name}.txt`, bytes: new TextEncoder().encode(await pdfText(cleanUploadName(file.name), file.bytes)) } : file);
  }
  return read;
}
