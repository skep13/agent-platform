import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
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

/** Something in the folder was added, changed or removed since then. The change time also moves for an old file put there. */
function isChangedSince(path: string, when: number): boolean {
  const at = lstatSync(path);
  return at.ctimeMs >= when || (at.isDirectory() && readdirSync(path).some((name) => isChangedSince(join(path, name), when)));
}

const UNFINISHED = ".unfinished";

/** Copies the folder before an agent may change it, unless the newest copy still matches. Returns where, and keeps the last few. */
export function backupFolder(folder: string, home: string, now = new Date()): string | null {
  if (!existsSync(folder) || !readdirSync(folder).length) return null;
  if (sizeOf(folder, MAX_BYTES) < 0) throw new Error("The shared folder is over 200 MB, too big to back up, so nothing was run.");
  const root = join(home, "backups");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const newest = readdirSync(root).filter((name) => !name.endsWith(UNFINISHED)).sort().at(-1);
  if (newest !== undefined && !isChangedSince(folder, lstatSync(join(root, newest)).birthtimeMs)) return join(root, newest);
  const to = join(root, now.toISOString().replace(/[:.]/g, "-"));
  cpSync(folder, `${to}${UNFINISHED}`, { recursive: true });
  renameSync(`${to}${UNFINISHED}`, to);
  for (const old of readdirSync(root).sort().slice(0, -KEPT)) rmSync(join(root, old), { recursive: true, force: true });
  return to;
}
