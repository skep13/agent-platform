import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { readTextIfPresent, writePrivateFile } from "./auth.js";
import { keepFromCommands, knowStores, protectFromJail, type StoresElsewhere } from "./jail.js";
import { dataDirOrNull, isDataFolder, isMissing, mayHoldSecrets, ownersConfigs, ownSettings, placesACoreMayUse, secretsFolder, type KnownStore } from "./store-places.js";

const LIST_FOLDER = "secret-stores";
const PRIVATE_DIR_MODE = 0o700;
const ENTRY = /^[0-9a-f]{64}\.json$/;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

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
    const listed = storesToHide(stores);
    return { ...listed, isInUse: !isCertain || listed.isInUse };
  }
}

function storesToHide(stores: readonly KnownStore[]): StoresElsewhere {
  return {
    folders: stores.map(({ dataDir }) => secretsFolder(dataDir)),
    hidden: stores.flatMap(({ dataDir, config }) => (config === null ? [dataDir] : [dataDir, config])),
    isInUse: stores.some(({ dataDir }) => mayHoldSecrets(dataDir)),
  };
}

export function keepSecretsFromCommands(dataDir: string): void {
  keepFromCommands(secretsFolder(dataDir), () => mayHoldSecrets(dataDir));
}

function keepOwnersStore(config: string): void {
  const dataDir = dataDirOrNull(config);
  if (dataDir === null) return keepFromCommands(config, () => dataDirOrNull(config) === null);
  keepSecretsFromCommands(dataDir);
  protectFromJail(dataDir, config);
}

export function keepStoredSecretsFromCommands(list: StoreList = new StoreList()): void {
  const settings = ownSettings();
  protectFromJail(settings);
  keepSecretsFromCommands(join(settings, "data"));
  ownersConfigs().forEach(keepOwnersStore);
  const places = placesACoreMayUse();
  knowStores(() => {
    const [listed, near] = [list.read(), storesToHide(places.filter(({ dataDir }) => isDataFolder(dataDir)))];
    return { folders: [...listed.folders, ...near.folders], hidden: [...listed.hidden, ...near.hidden], isInUse: listed.isInUse || near.isInUse };
  });
}
