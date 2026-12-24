import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";

const SYSTEM_FOLDERS = ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin"];

const APPLE_STAND_INS = "/usr/bin";
const APPLE_TOOLS = process.platform === "darwin" ? ["/var/db/xcode_select_link", "/Applications/Xcode.app/Contents/Developer", "/Library/Developer/CommandLineTools"] : [];

export const HELPER_LANGUAGE = "C.UTF-8";

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

const isWithin = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function helperFolders(projects: readonly string[] = []): string[] {
  const agentsReach = [homedir(), ...projects].map(real);
  const listed = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  return [...new Set([...listed, ...SYSTEM_FOLDERS])].filter((folder) => existsSync(folder) && !agentsReach.some((top) => isWithin(top, real(folder)) || isWithin(top, folder)));
}

export function programBehindAppleStandIn(file: string, appleTools: readonly string[] = APPLE_TOOLS): string {
  if (dirname(file) !== APPLE_STAND_INS) return file;
  const tools = appleTools.find((folder) => existsSync(folder));
  const program = tools === undefined ? file : join(tools, "usr/bin", basename(file));
  return isProgram(program) ? program : file;
}

export function helperProgram(name: string, projects: readonly string[] = []): string {
  const agentsReach = [homedir(), ...projects].map(real);
  const found = helperFolders(projects).map((folder) => join(folder, name)).find((file) => isProgram(file) && !agentsReach.some((top) => isWithin(top, real(file))));
  if (found === undefined) throw new Error(`"${name}" was not found outside your home folder and the project. While a secret is stored the core starts no program from there.`);
  const program = programBehindAppleStandIn(found);
  return agentsReach.some((top) => isWithin(top, real(program))) ? found : program;
}
