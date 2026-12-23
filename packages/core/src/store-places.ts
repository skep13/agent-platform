import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { OWNER_TOKEN_FILE } from "./auth.js";
import { DEFAULT_CONFIG, dataDirIn } from "./config.js";
import { ownCode } from "./jail.js";
import { LOCK_FILE } from "./storage.js";

export interface KnownStore {
  dataDir: string;
  config: string | null;
}

export const SECRETS_FOLDER = "secrets";
export const STORE_FILE = "store.json";
export const KEY_FILE = "key";
const MARKS = [join(SECRETS_FOLDER, STORE_FILE), join(SECRETS_FOLDER, KEY_FILE), OWNER_TOKEN_FILE, LOCK_FILE];
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const ROOT = 0;
const CONFIG = "config.yaml";
const CONFIG_FROM_CORE = "../../config.yaml";

export const secretsFolder = (dataDir: string): string => join(dataDir, SECRETS_FOLDER);
export const ownSettings = (): string => join(homedir(), ".annex");
export const isMissing = (e: unknown): boolean => NOT_THERE.has((e as NodeJS.ErrnoException).code ?? "");

export function mayHoldSecrets(dataDir: string): boolean {
  try {
    lstatSync(join(secretsFolder(dataDir), STORE_FILE));
    return true;
  } catch (e) {
    return !isMissing(e);
  }
}

function isOwnMark(path: string): boolean {
  try {
    const { uid } = lstatSync(path);
    const account = process.getuid?.();
    return account === undefined || account === ROOT || uid === account;
  } catch (e) {
    return !isMissing(e);
  }
}

export const isDataFolder = (dataDir: string): boolean => MARKS.some((mark) => isOwnMark(join(dataDir, mark)));

export function dataDirOrNull(config: string): string | null {
  try {
    return dataDirIn(config);
  } catch {
    return null;
  }
}

const textOrNothing = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const fromUnit = (text: string): string => text.replace(/\\(.)/g, "$1").replace(/%%/g, "%");
const fromXml = (text: string): string => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const found = (pattern: RegExp, text: string, plain: (given: string) => string): string[] => [pattern.exec(text)?.[1]].flatMap((given) => (given === undefined ? [] : [plain(given)])).filter(isAbsolute);

function installedService(): { configs: string[]; folders: string[] } {
  const unit = textOrNothing(join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "systemd", "user", "annex.service"));
  const plist = textOrNothing(join(homedir(), "Library", "LaunchAgents", "ai.annex.core.plist"));
  return {
    configs: [...found(/^Environment="AGENT_PLATFORM_CONFIG=((?:[^"\\]|\\.)*)"$/m, unit, fromUnit), ...found(/<key>AGENT_PLATFORM_CONFIG<\/key>\s*<string>([^<]*)<\/string>/, plist, fromXml)],
    folders: [...found(/^WorkingDirectory=(.*)$/m, unit, (given) => given.replace(/%%/g, "%")), ...found(/<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/, plist, fromXml)],
  };
}

export function ownersConfigs(): string[] {
  const named = process.env.AGENT_PLATFORM_CONFIG;
  return [...new Set([...(named ? [resolve(named)] : []), join(ownSettings(), CONFIG), ...installedService().configs])].filter(existsSync);
}

export function placesACoreMayUse(): KnownStore[] {
  return [...new Set([process.cwd(), ownCode(), ...installedService().folders])].flatMap((folder) => [
    ...[resolve(folder, CONFIG), resolve(folder, CONFIG_FROM_CORE)].filter(existsSync).flatMap((config) => {
      const dataDir = dataDirOrNull(config);
      return dataDir === null ? [] : [{ dataDir, config }];
    }),
    { dataDir: resolve(folder, DEFAULT_CONFIG.dataDir), config: null },
  ]);
}

export function storesInUsualPlaces(): KnownStore[] {
  const owners = ownersConfigs().flatMap((config) => {
    const dataDir = dataDirOrNull(config);
    return dataDir === null ? [] : [{ dataDir, config }];
  });
  return [...owners, { dataDir: join(ownSettings(), "data"), config: null }, ...placesACoreMayUse()].filter(({ dataDir }) => mayHoldSecrets(dataDir) && isDataFolder(dataDir));
}
