import { existsSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { ChatStateError, checkFolder } from "./chat-service.js";

/** More than this in one folder is not a list anyone picks from. */
const MOST = 500;

export interface FolderView {
  path: string;
  /** The folder above, or null at the top of the disk. */
  parent: string | null;
  folders: string[];
  /** What a chat would work in: this folder, or the repository it is inside. Missing when a chat can't have it. */
  opens?: { path: string; name: string; editable: boolean };
}

/** The nearest folder at or above this one that holds a git repository. Runs no git: this is only looking. */
function repositoryOf(folder: string): string | undefined {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

function whatOpens(folder: string, home: string): FolderView["opens"] {
  try {
    const own = checkFolder(folder, home);
    const top = repositoryOf(own);
    const path = top ? checkFolder(top, home) : own;
    return { path, name: basename(path) || path, editable: top !== undefined };
  } catch (e) {
    if (e instanceof ChatStateError) return undefined;
    throw e;
  }
}

/** The folders inside one on this machine, for choosing where a chat works. Names only: no files, and nothing hidden. */
export async function lookInFolder(given = "", home = homedir()): Promise<FolderView> {
  const asked = given.trim().replace(/^~(?=$|[/\\])/, () => home) || home;
  if (!isAbsolute(asked)) throw new ChatStateError("Write the whole path, starting with / or ~.", "invalid");
  const path = await realpath(asked).catch(() => null);
  if (path === null || !(await stat(path).catch(() => null))?.isDirectory()) throw new ChatStateError(`"${given}" is not a folder on this machine.`, "invalid");
  const fromHome = relative(await realpath(home), path);
  if (fromHome.split(sep).some((part) => part.startsWith(".") && part !== "..")) throw new ChatStateError("Hidden folders in your home folder are off limits.", "invalid");
  const inside = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new ChatStateError(`This computer doesn't let Oriel open "${path}".`, "invalid");
  });
  const folders = inside.filter((f) => f.isDirectory() && !f.name.startsWith(".")).map((f) => f.name);
  const opens = whatOpens(path, home);
  return {
    path,
    parent: dirname(path) === path ? null : dirname(path),
    folders: folders.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true })).slice(0, MOST),
    ...(opens ? { opens } : {}),
  };
}
