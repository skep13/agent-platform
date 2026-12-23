import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { readTextIfPresent, writePrivateFile } from "./auth.js";
import { DEFAULT_CONFIG, dataDirIn } from "./config.js";
import { keepFromCommands, knowStores, ownCode, protectFromJail, type StoresElsewhere } from "./jail.js";

export interface KnownStore {
  dataDir: string;
  config: string | null;
}

export const SECRETS_FOLDER = "secrets";
export const STORE_FILE = "store.json";
const LIST_FOLDER = "secret-stores";
const PRIVATE_DIR_MODE = 0o700;
const ENTRY = /^[0-9a-f]{64}\.json$/;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

export const secretsFolder = (dataDir: string): string => join(dataDir, SECRETS_FOLDER);
const ownSettings = (): string => join(homedir(), ".annex");
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isMissing = (e: unknown): boolean => NOT_THERE.has((e as NodeJS.ErrnoException).code ?? "");

export function mayHoldSecrets(dataDir: string): boolean {
  try {
    lstatSync(join(secretsFolder(dataDir), STORE_FILE));
    return true;
  } catch (e) {
    return !isMissing(e);
  }
}

function readEntry(path: string): KnownStore {
  const { dataDir, config } = JSON.parse(readTextIfPresent(path) ?? "null") as Partial<KnownStore>;
  if (typeof dataDir !== "string" || !isAbsolute(dataDir)) throw new Error("it names no data folder");
  return { dataDir, config: typeof config === "string" ? config : null };
}

export class StoreList {
  readonly folder: string;
  private warned = "";

  constructor(settings: string = ownSettings()) {
    this.folder = join(settings, LIST_FOLDER);
  }

  add({ dataDir, config }: KnownStore): void {
    const store: KnownStore = { dataDir: resolve(dataDir), config: config === null ? null : resolve(config) };
    mkdirSync(this.folder, { recursive: true, mode: PRIVATE_DIR_MODE });
    if (!lstatSync(this.folder).isDirectory()) throw new Error(`${this.folder} is not a plain folder`);
    chmodSync(this.folder, PRIVATE_DIR_MODE);
    writePrivateFile(join(this.folder, `${createHash("sha256").update(store.dataDir).digest("hex")}.json`), `${JSON.stringify(store)}\n`);
  }

  private entries(): string[] {
    try {
      return readdirSync(this.folder).filter((name) => ENTRY.test(name));
    } catch (e) {
      if (isMissing(e) && !existsSync(this.folder)) return [];
      throw e;
    }
  }

  private warn(problem: string): void {
    if (problem === this.warned) return;
    this.warned = problem;
    console.warn(`The list of secret stores in ${this.folder} cannot be read (${problem}). Until it can, commands run as if a secret is stored.`);
  }

  read(): StoresElsewhere {
    const stores: KnownStore[] = [];
    let isCertain = true;
    try {
      for (const name of this.entries()) {
        try {
          stores.push(readEntry(join(this.folder, name)));
        } catch (e) {
          isCertain = false;
          this.warn(`${name}: ${errorText(e)}`);
        }
      }
    } catch (e) {
      isCertain = false;
      this.warn(errorText(e));
    }
    return {
      folders: stores.map(({ dataDir }) => secretsFolder(dataDir)),
      hidden: stores.flatMap(({ dataDir, config }) => (config === null ? [dataDir] : [dataDir, config])),
      isInUse: !isCertain || stores.some(({ dataDir }) => mayHoldSecrets(dataDir)),
    };
  }
}

export function keepSecretsFromCommands(dataDir: string): void {
  keepFromCommands(secretsFolder(dataDir), () => mayHoldSecrets(dataDir));
}

function keepDataFolder(dataDir: string, config: string | null): void {
  keepSecretsFromCommands(dataDir);
  protectFromJail(dataDir, ...(config === null ? [] : [config]));
}

function dataDirOr(config: string, onProblem: () => void): string | null {
  try {
    return dataDirIn(config);
  } catch {
    onProblem();
    return null;
  }
}

function keepUntilReadable(config: string): void {
  const isUnreadable = (): boolean => dataDirOr(config, () => undefined) === null;
  keepFromCommands(config, isUnreadable);
}

export function keepStoredSecretsFromCommands(list: StoreList = new StoreList()): void {
  const settings = ownSettings();
  const named = process.env.AGENT_PLATFORM_CONFIG;
  const usersOwn = [...(named ? [resolve(named)] : []), join(settings, "config.yaml")];
  const here = [resolve("config.yaml"), resolve("../../config.yaml")];
  const besideTheCode = [resolve(ownCode(), "config.yaml"), resolve(ownCode(), "../../config.yaml")];
  const inUse = [...(named ? [resolve(named)] : []), ...here].find(existsSync);

  protectFromJail(settings);
  keepSecretsFromCommands(join(settings, "data"));
  for (const config of new Set([...usersOwn, ...here, ...besideTheCode].filter(existsSync))) {
    const dataDir = dataDirOr(config, () => usersOwn.includes(config) && keepUntilReadable(config));
    if (dataDir !== null && (config === inUse || mayHoldSecrets(dataDir))) keepDataFolder(dataDir, config);
  }
  const withoutConfig = resolve(DEFAULT_CONFIG.dataDir);
  if (inUse === undefined || mayHoldSecrets(withoutConfig)) keepDataFolder(withoutConfig, null);
  const ofTheCode = resolve(ownCode(), DEFAULT_CONFIG.dataDir);
  if (mayHoldSecrets(ofTheCode)) keepDataFolder(ofTheCode, null);
  knowStores(() => list.read());
}
