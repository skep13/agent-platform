import { accessSync, constants, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

const SHARED_MAC_DROP_DIRS = ["/Users/Shared/annex/work", "/Users/Shared/agent-work"];

const NOT_A_WRITABLE_FOLDER = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EROFS", "ELOOP", "ENAMETOOLONG"]);

export function isWritableFolder(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return statSync(path).isDirectory();
  } catch (e) {
    if (NOT_A_WRITABLE_FOLDER.has((e as NodeJS.ErrnoException).code ?? "")) return false;
    throw e;
  }
}

/** The one folder people hand files to the agent through. Shared between macOS users when it exists. */
export function dropDir(env: NodeJS.ProcessEnv = process.env, usable: (path: string) => boolean = isWritableFolder): string {
  if (env.ANNEX_DROP_DIR) return env.ANNEX_DROP_DIR;
  return SHARED_MAC_DROP_DIRS.find(usable) ?? join(homedir(), "annex-files");
}

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function listDrop(dir: string): { name: string; size: number }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith("."))
    .map((e) => ({ name: e.name, size: statSync(join(dir, e.name)).size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Saves a file under its own name, never over an existing one. Returns the name used. */
export function saveDrop(dir: string, given: string, data: Uint8Array): string {
  const name = basename(given.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").trim().slice(-200);
  if (!name || name.startsWith(".")) throw new Error("That file name is not allowed.");
  mkdirSync(dir, { recursive: true });
  const ext = extname(name);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? name : `${name.slice(0, name.length - ext.length)} (${i})${ext}`;
    try {
      writeFileSync(join(dir, candidate), data, { flag: "wx", mode: 0o664 });
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error("Too many files with that name.");
}
