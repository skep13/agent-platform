import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { dropDir } from "./dropbox.js";

const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);
const overlap = (a: string, b: string): boolean => isInside(a, b) || isInside(b, a);

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function opensOnSharedFolder(folder: string, shared: string = dropDir()): boolean {
  return overlap(realOrResolved(folder), realOrResolved(shared));
}

export function wasOnSharedFolder(folder: string, shared: string = dropDir()): boolean {
  try {
    return overlap(realpathSync(folder), realpathSync(shared));
  } catch {
    return true;
  }
}
