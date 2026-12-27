import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { replaceFile } from "./replace-file.js";

/**
 * Small settings files people would miss: scheduled jobs, paired chats, memory. They are read, changed and
 * written back whole, so a file that cannot be read must never be taken for an empty one and written over.
 */

/** What is saved, or `empty` when nothing is. A damaged file is moved aside and kept, and the log says where. */
export function readKept<T>(file: string, empty: T, isSound: (saved: unknown) => boolean): T {
  if (!existsSync(file)) return empty;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    console.error(`${file} could not be read (${e instanceof Error ? e.message : String(e)}). It is left as it is.`);
    return empty;
  }
  try {
    const saved: unknown = JSON.parse(text);
    if (isSound(saved)) return saved as T;
  } catch {
    /* damaged: handled below */
  }
  const aside = existsSync(`${file}.unreadable`) ? `${file}.unreadable-${Date.now()}` : `${file}.unreadable`;
  renameSync(file, aside);
  console.error(`${file} is damaged. It was moved to ${aside}, and this starts afresh.`);
  return empty;
}

export const isRecord = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

/** Writes the whole file or nothing: a crash or a full disk leaves the old one. Refuses to replace a file it may not read. */
export function writeKept(file: string, text: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let path = file;
  if (existsSync(file)) {
    accessSync(file, constants.R_OK);
    path = realpathSync(file); // a link stays a link
  }
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  replaceFile(temp, path);
}
