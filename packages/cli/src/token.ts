import { readFileSync } from "node:fs";
import { join } from "node:path";

export const OWNER_TOKEN_FILE = "owner-token";
const DEFAULT_DATA_DIR = "data";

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

export function localTokenFiles(env: Record<string, string | undefined>, cwd: string): string[] {
  const dataDir = env.ANNEX_DATA_DIR?.trim();
  return [
    ...(dataDir ? [join(dataDir, OWNER_TOKEN_FILE)] : []),
    join(cwd, DEFAULT_DATA_DIR, OWNER_TOKEN_FILE),
  ];
}

const nonBlank = (value: string | undefined): string | undefined => (value?.trim() ? value.trim() : undefined);

export function resolveToken(sources: TokenSources): string | undefined {
  const given = nonBlank(sources.flag) ?? nonBlank(sources.env.ANNEX_TOKEN);
  if (given !== undefined) return given;
  if (!isLoopbackServer(sources.server)) return undefined;
  for (const file of localTokenFiles(sources.env, sources.cwd)) {
    const found = nonBlank(sources.readTextFile(file));
    if (found !== undefined) return found;
  }
  return undefined;
}
