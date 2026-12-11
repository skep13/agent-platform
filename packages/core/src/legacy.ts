import { existsSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Cteno was called Annex. Carry over ANNEX_* settings and the ~/.annex folder, so an existing setup
 * keeps working. The old folder name is left as a link to the new one where the system allows it,
 * so config files that name it still find their keys.
 */
export function adoptLegacy(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  for (const [k, v] of Object.entries(env)) {
    const now = `CTENO_${k.slice("ANNEX_".length)}`;
    if (k.startsWith("ANNEX_") && v !== undefined && env[now] === undefined) env[now] = v;
  }
  const old = join(home, ".annex");
  const now = join(home, ".cteno");
  try {
    if (!existsSync(old) || existsSync(now)) return;
    renameSync(old, now);
  } catch {
    return; // Leave it alone; the new folder is created on first use.
  }
  try {
    symlinkSync(now, old, "junction");
  } catch {
    // Windows without the right to make links: the old name simply goes away.
  }
}
