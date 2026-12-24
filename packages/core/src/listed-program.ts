import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { findOnPath } from "./delegates.js";

export interface ListedProgram {
  name: string;
  path: string;
  size: number;
  sha256: string;
}

export interface CheckedProgram {
  path: string;
  copy: string;
  done(): void;
}

export class ProgramRefused extends Error {}

const MAX_BYTES = 512 * 1024 * 1024;
const WRITABLE_BY_ALL = 0o002;
const STICKY = 0o1000;
const ANY_EXECUTE = 0o111;
const ONLY_TO_RUN = 0o500;
const agentFolders: (() => string[])[] = [];

export function letAgentsWriteIn(folders: () => string[]): void {
  agentFolders.push(folders);
}

const isWithin = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};
const foldersOfAgents = (job?: string): string[] => [...agentFolders.flatMap((folders) => folders()), ...(job === undefined ? [] : [job])].filter(existsSync).map((path) => realpathSync(path));

const isOwnersOrRoots = ({ uid }: Stats): boolean => uid === 0 || uid === process.getuid?.();
const isOpenToAll = (info: Stats): boolean => (info.mode & WRITABLE_BY_ALL) !== 0 && !(info.isDirectory() && (info.mode & STICKY) !== 0);
const andFoldersAbove = (path: string): string[] => (dirname(path) === path ? [path] : [path, ...andFoldersAbove(dirname(path))]);

function placeProblem(path: string, job?: string): string | null {
  if (foldersOfAgents(job).some((folder) => isWithin(folder, path))) return "it lies in a folder agents work in";
  for (const place of andFoldersAbove(path)) {
    const info = statSync(place);
    if (!isOwnersOrRoots(info)) return `${place} belongs to another account`;
    if (isOpenToAll(info)) return `every account can change ${place}`;
  }
  return null;
}

function contentOf(path: string): Buffer {
  const file = openSync(path, "r");
  try {
    const info = fstatSync(file);
    if (!info.isFile()) throw new ProgramRefused(`${path} is not a file.`);
    if (info.size > MAX_BYTES) throw new ProgramRefused(`${path} is larger than ${MAX_BYTES / 1024 / 1024} MB.`);
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

const digestOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

export function listProgram(name: string): ListedProgram {
  const found = findOnPath(name);
  if (found === null) throw new ProgramRefused(`"${name}" is not installed on this machine, so it cannot be listed.`);
  const path = realpathSync(found);
  const problem = placeProblem(path);
  if (problem) throw new ProgramRefused(`"${name}" (${path}) cannot be listed: ${problem}.`);
  const content = contentOf(path);
  return { name, path, size: content.length, sha256: digestOf(content) };
}

export const ownNames = ({ name, path }: ListedProgram): string[] => [name, basename(path)];

type Compared = { content: Buffer } | { changed: string };

function compare({ path, size, sha256 }: ListedProgram, job?: string): Compared {
  if (!existsSync(path)) return { changed: "it is no longer there" };
  if (realpathSync(path) !== path) return { changed: "its path now leads somewhere else" };
  const problem = placeProblem(path, job);
  if (problem) return { changed: problem };
  if ((statSync(path).mode & ANY_EXECUTE) === 0) return { changed: "it can no longer be run" };
  const content = contentOf(path);
  if (content.length !== size) return { changed: `its size went from ${size} to ${content.length} bytes` };
  return digestOf(content) === sha256 ? { content } : { changed: "its content is different, at the same size" };
}

function changeIn(program: ListedProgram, job?: string): Compared {
  try {
    return compare(program, job);
  } catch (e) {
    return { changed: `it cannot be checked any more (${e instanceof Error ? e.message : String(e)})` };
  }
}

export function whatChanged(program: ListedProgram): string | null {
  const found = changeIn(program);
  return "changed" in found ? found.changed : null;
}

function listedContent(program: ListedProgram, job: string): Buffer {
  const found = changeIn(program, job);
  if ("content" in found) return found.content;
  throw new ProgramRefused(`"${program.name}" is not the program the owner listed: ${found.changed} (${program.path}). It got nothing. The owner has to look at it and store the secret again to list it as it is now.`);
}

export const requireUnchanged = (program: ListedProgram, job: string): void => void listedContent(program, job);

export function checkedProgram(program: ListedProgram, job: string): CheckedProgram {
  const content = listedContent(program, job);
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "annex-program-")));
  const copy = join(folder, basename(program.path));
  writeFileSync(copy, content, { flag: "wx", mode: ONLY_TO_RUN });
  chmodSync(copy, ONLY_TO_RUN);
  return { path: program.path, copy, done: () => rmSync(folder, { recursive: true, force: true }) };
}
