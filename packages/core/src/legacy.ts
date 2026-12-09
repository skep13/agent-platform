import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Tether was called Annex. Carry over ANNEX_* settings and the ~/.annex folder so an existing setup keeps working. */
export function adoptLegacy(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("ANNEX_") && v !== undefined && env[`TETHER_${k.slice(6)}`] === undefined) env[`TETHER_${k.slice(6)}`] = v;
  }
  try {
    const old = join(home, ".annex");
    const now = join(home, ".tether");
    if (existsSync(old) && !existsSync(now)) renameSync(old, now);
  } catch {
    // Leave it alone; the new folder is created on first use.
  }
}
