import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { dropDir } from "./dropbox.js";

const NAMES_IGNORE_CASE = process.platform === "darwin" || process.platform === "win32";

const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
const overlap = (a: string, b: string): boolean => isInside(a, b) || isInside(b, a);

const comparable = (path: string, namesIgnoreCase: boolean): string => {
  const full = resolve(path);
  return namesIgnoreCase ? full.toLowerCase() : full;
};

function realOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export function opensOnSharedFolder(folder: string, shared: string = dropDir(), namesIgnoreCase: boolean = NAMES_IGNORE_CASE): boolean {
  return overlap(comparable(realOrResolved(folder), namesIgnoreCase), comparable(realOrResolved(shared), namesIgnoreCase));
}

/** The shared folder itself, not a project kept inside it: such a project is worked on under Code. */
export function isSharedFolder(folder: string, shared: string = dropDir(), namesIgnoreCase: boolean = NAMES_IGNORE_CASE): boolean {
  return comparable(realOrResolved(folder), namesIgnoreCase) === comparable(realOrResolved(shared), namesIgnoreCase);
}

export function wasOnSharedFolder(folder: string, shared: string = dropDir(), namesIgnoreCase: boolean = NAMES_IGNORE_CASE): boolean {
  try {
    return overlap(comparable(realpathSync.native(folder), namesIgnoreCase), comparable(realpathSync.native(shared), namesIgnoreCase));
  } catch {
    return true;
  }
}

export function chatOnSharedFolder(markedAtCreate: boolean | undefined, folder: string): boolean {
  if (markedAtCreate === true) return true;
  return markedAtCreate === undefined ? wasOnSharedFolder(folder) : opensOnSharedFolder(folder);
}
