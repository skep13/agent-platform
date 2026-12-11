import { existsSync, lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * For a day Annex was called Cteno. Carry a setup made then back: CTENO_* settings are read as
 * ANNEX_*, and ~/.cteno moves to ~/.annex. That rename left ~/.annex as a link to ~/.cteno, so
 * the link is replaced by the real folder. ~/.cteno stays behind as a link where the system
 * allows, so config files that name it still find their keys.
 */
export function adoptLegacy(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  for (const [k, v] of Object.entries(env)) {
    const now = `ANNEX_${k.slice("CTENO_".length)}`;
    if (k.startsWith("CTENO_") && v !== undefined && env[now] === undefined) env[now] = v;
  }
  const old = join(home, ".cteno");
  const now = join(home, ".annex");
  try {
    if (!existsSync(old) || lstatSync(old).isSymbolicLink()) return;
    if (existsSync(now) || isLink(now)) {
      // Only a link to the Cteno folder may be replaced; a real ~/.annex wins and is left alone.
      if (!isLink(now) || resolve(home, readlinkSync(now)) !== resolve(old)) return;
      unlinkSync(now);
    }
    renameSync(old, now);
  } catch {
    return; // Leave it alone; the folder is created on first use.
  }
  try {
    symlinkSync(now, old, "junction");
  } catch {
    // Windows without the right to make links: the Cteno name simply goes away.
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
