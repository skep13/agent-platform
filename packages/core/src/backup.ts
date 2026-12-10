import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 200 * 1024 * 1024;
const KEPT = 10;

function sizeOf(dir: string, left: number): number {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    left = e.isDirectory() ? sizeOf(p, left) : left - lstatSync(p).size;
    if (left < 0) break;
  }
  return left;
}

/** Copies the folder before an unattended job may change it. Returns where, and keeps the last few. */
export function backupFolder(folder: string, home: string, now = new Date()): string | null {
  if (!existsSync(folder) || !readdirSync(folder).length) return null;
  if (sizeOf(folder, MAX_BYTES) < 0) throw new Error("The shared folder is over 200 MB, too big to back up, so nothing was run.");
  const root = join(home, "backups");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const to = join(root, now.toISOString().replace(/[:.]/g, "-"));
  cpSync(folder, to, { recursive: true });
  for (const old of readdirSync(root).sort().slice(0, -KEPT)) rmSync(join(root, old), { recursive: true, force: true });
  return to;
}
