import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { readTextIfPresent } from "./auth.js";
import { keepFromCommands, knowStores, protectFromJail, type StoresElsewhere } from "./jail.js";
import { replaceFile } from "./replace-file.js";
import { dataDirOrNull, isDataFolder, isMissing, mayHoldSecrets, ownersConfigs, ownSettings, placesACoreMayUse, secretsFolder, type KnownStore } from "./store-places.js";

const LIST_FOLDER = "secret-stores";
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const ENTRY = /^[0-9a-f]{64}\.json$/;
const DAMAGED = "damaged";

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const entryOf = (dataDir: string): string => `${createHash("sha256").update(resolve(dataDir)).digest("hex")}.json`;

function readEntry(path: string): KnownStore {
  const { dataDir, config } = JSON.parse(readTextIfPresent(path) ?? "null") as Partial<KnownStore>;
  if (typeof dataDir !== "string" || !isAbsolute(dataDir)) throw new Error("it names no data folder");
  return { dataDir, config: typeof config === "string" ? config : null };
}

function syncFolder(folder: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(folder, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeWhole(folder: string, name: string, text: string): void {
  const unfinished = join(folder, `${name}.${randomUUID()}.tmp`);
  try {
    const fd = openSync(unfinished, "wx", PRIVATE_FILE_MODE);
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    replaceFile(unfinished, join(folder, name));
  } finally {
    rmSync(unfinished, { force: true });
  }
  syncFolder(folder);
}

function putAside(path: string): string {
  const aside = `${path}.${randomUUID()}.${DAMAGED}`;
  renameSync(path, aside);
  return aside;
}

interface Unreadable {
  path: string;
  why: string;
}

export interface RepairedList {
  stores: string[];
  setAside: string[];
  stillDamaged: string[];
}

const named = ({ path, why }: Unreadable): string => `${path} (${why})`;
const NOTHING_RUNS = (unreadable: Unreadable[]): string =>
  `The list of secret stores cannot be read: ${unreadable.map(named).join("; ")}. A store named there could not be hidden, so no command of an agent runs until the list is repaired. Run "annex secret repair", or delete what is named here and then start each core that keeps secrets once: it puts its store back on the list.`;

export class StoreList {
  readonly folder: string;
  private warned = "";

  constructor(settings: string = ownSettings()) {
    this.folder = join(settings, LIST_FOLDER);
  }

  add({ dataDir, config }: KnownStore): void {
    const store: KnownStore = { dataDir: resolve(dataDir), config: config === null ? null : resolve(config) };
    this.makeFolder();
    writeWhole(this.folder, entryOf(store.dataDir), `${JSON.stringify(store)}\n`);
  }

  private makeFolder(): void {
    mkdirSync(this.folder, { recursive: true, mode: PRIVATE_DIR_MODE });
    if (!lstatSync(this.folder).isDirectory()) throw new Error(`${this.folder} is not a plain folder`);
    chmodSync(this.folder, PRIVATE_DIR_MODE);
  }

  private entries(): string[] {
    try {
      return readdirSync(this.folder).filter((name) => ENTRY.test(name));
    } catch (e) {
      if (isMissing(e) && !this.isThere()) return [];
      throw e;
    }
  }

  private isThere(): boolean {
    try {
      lstatSync(this.folder);
      return true;
    } catch (e) {
      return !isMissing(e);
    }
  }

  private contents(): { stores: KnownStore[]; unreadable: Unreadable[] } {
    const stores: KnownStore[] = [];
    const unreadable: Unreadable[] = [];
    const orNote = (path: string, read: () => void): void => {
      try {
        read();
      } catch (e) {
        unreadable.push({ path, why: errorText(e) });
      }
    };
    orNote(this.folder, () => {
      for (const path of this.entries().map((name) => join(this.folder, name))) orNote(path, () => stores.push(readEntry(path)));
    });
    return { stores, unreadable };
  }

  private warn(problem: string): void {
    if (problem === this.warned) return;
    this.warned = problem;
    console.warn(problem);
  }

  read(): StoresElsewhere {
    const { stores, unreadable } = this.contents();
    const problem = unreadable.length ? NOTHING_RUNS(unreadable) : null;
    if (problem !== null) this.warn(problem);
    return { ...storesToHide(stores), problem };
  }

  get problem(): string | null {
    return this.read().problem;
  }

  private takeBackReading(): void {
    for (const { path } of this.contents().unreadable) {
      try {
        if (lstatSync(path).isFile()) chmodSync(path, PRIVATE_FILE_MODE);
      } catch {
        continue;
      }
    }
  }

  private putAsideWhatIsNoFolder(isKnown: (path: string) => boolean): { stores: KnownStore[]; setAside: string[]; stuck?: Unreadable } {
    if (!this.isThere() || lstatSync(this.folder).isDirectory()) return { stores: [], setAside: [] };
    this.takeBackReading();
    const { stores, unreadable } = this.contents();
    let aside: string;
    try {
      aside = putAside(this.folder);
    } catch (e) {
      return { stores, setAside: [], stuck: { path: this.folder, why: errorText(e) } };
    }
    const damaged = unreadable.filter(({ path }) => path !== this.folder && !isKnown(path)).map(({ path }) => join(aside, basename(path)));
    return { stores, setAside: [aside, ...damaged] };
  }

  repair(known: readonly KnownStore[]): RepairedList {
    const isKnown = (path: string): boolean => known.some(({ dataDir }) => entryOf(dataDir) === basename(path));
    const { stores: behindALink, setAside, stuck } = this.putAsideWhatIsNoFolder(isKnown);
    if (stuck) return { stores: behindALink.map(({ dataDir }) => dataDir).sort(), setAside, stillDamaged: [named(stuck)] };
    this.makeFolder();
    this.takeBackReading();
    const { stores, unreadable } = this.contents();
    const listed = new Set(stores.map(({ dataDir }) => entryOf(dataDir)));
    const stillDamaged: string[] = [];
    for (const { path } of unreadable) {
      try {
        const aside = putAside(path);
        if (!isKnown(path)) setAside.push(aside);
      } catch (e) {
        stillDamaged.push(named({ path, why: errorText(e) }));
        listed.add(basename(path));
      }
    }
    for (const store of [...behindALink, ...known]) {
      if (listed.has(entryOf(store.dataDir))) continue;
      this.add(store);
      listed.add(entryOf(store.dataDir));
    }
    return { stores: this.contents().stores.map(({ dataDir }) => dataDir).sort(), setAside, stillDamaged };
  }
}

function storesToHide(stores: readonly KnownStore[]): Omit<StoresElsewhere, "problem"> {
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
    return { folders: [...listed.folders, ...near.folders], hidden: [...listed.hidden, ...near.hidden], isInUse: listed.isInUse || near.isInUse, problem: listed.problem };
  });
}
