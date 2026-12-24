import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SERVER } from "./args.js";
import { UsageError } from "./errors.js";

export const OWNER_TOKEN_FILE = "owner-token";
export const WINDOWS_SERVICE_FOLDER = "Annex";
export const WINDOWS_OWNER_COPIES_FOLDER = "owner";
const WINDOWS_USER_NAME = /^(?!\.+$)[^\\/:*?"<>|]+$/;
const DEFAULT_DATA_DIR = "data";
const TOKEN_CHARACTERS = /^[A-Za-z0-9_-]+$/;

export type ReadTextFile = (path: string) => string | undefined;

export interface TokenSources {
  flag?: string;
  env: Record<string, string | undefined>;
  server: string;
  cwd: string;
  readTextFile: ReadTextFile;
}

export const readTextFileIfPresent: ReadTextFile = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

export function isLoopbackServer(server: string): boolean {
  const hostname = new URL(server).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return hostname === "localhost" || hostname === "::1" || /^127(\.\d{1,3}){3}$/.test(hostname);
}

export function sendsTokenInClear(server: string): boolean {
  return new URL(server).protocol === "http:" && !isLoopbackServer(server);
}

export function clearTokenWarning(server: string): string {
  return `annex: warning: the token goes to ${new URL(server).host} over plain http, so anyone on the network can read it. Use https for a server that is not on this machine.`;
}

const SYSTEM_SERVICE_PORT = new URL(DEFAULT_SERVER).port;

function windowsServiceTokenCopy(env: Record<string, string | undefined>): string[] {
  const programData = env.ProgramData?.trim();
  const user = env.USERNAME?.trim();
  if (!programData || !user || !WINDOWS_USER_NAME.test(user)) return [];
  return [join(programData, WINDOWS_SERVICE_FOLDER, WINDOWS_OWNER_COPIES_FOLDER, user, OWNER_TOKEN_FILE)];
}

function systemServiceTokenCopies(env: Record<string, string | undefined>): string[] {
  const configHomes = [env.XDG_CONFIG_HOME?.trim(), env.HOME?.trim() ? join(env.HOME.trim(), ".config") : undefined];
  const copies = configHomes.filter((home): home is string => !!home).map((home) => join(home, "annex", OWNER_TOKEN_FILE));
  return [...new Set([...copies, ...windowsServiceTokenCopy(env)])];
}

function targetsSystemServicePort(server: string): boolean {
  return new URL(server).port === SYSTEM_SERVICE_PORT;
}

export function localTokenFiles(env: Record<string, string | undefined>, cwd: string, server: string): string[] {
  const dataDir = env.ANNEX_DATA_DIR?.trim();
  const installDataDir = env.ANNEX_INSTALL_DATA_DIR?.trim();
  return [
    ...(dataDir ? [join(dataDir, OWNER_TOKEN_FILE)] : []),
    ...(targetsSystemServicePort(server) ? systemServiceTokenCopies(env) : []),
    ...(installDataDir ? [join(installDataDir, OWNER_TOKEN_FILE)] : []),
    join(cwd, DEFAULT_DATA_DIR, OWNER_TOKEN_FILE),
  ];
}

const nonBlank = (value: string | undefined): string | undefined => (value?.trim() ? value.trim() : undefined);

function checked(token: string, source: string): string {
  if (!TOKEN_CHARACTERS.test(token)) {
    throw new UsageError(`The token from ${source} is invalid: a token holds only letters, digits, "-" and "_"`);
  }
  return token;
}

export function resolveToken(sources: TokenSources): string | undefined {
  const flag = nonBlank(sources.flag);
  if (flag !== undefined) return checked(flag, "--token");
  const env = nonBlank(sources.env.ANNEX_TOKEN);
  if (env !== undefined) return checked(env, "ANNEX_TOKEN");
  if (!isLoopbackServer(sources.server)) return undefined;
  for (const file of localTokenFiles(sources.env, sources.cwd, sources.server)) {
    const found = nonBlank(sources.readTextFile(file));
    if (found !== undefined) return checked(found, file);
  }
  return undefined;
}
