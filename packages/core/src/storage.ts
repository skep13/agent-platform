import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, type Stats } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";

export const DATABASE_FILE = "annex.db";
export const LOCK_FILE = "core.lock";
export const BUSY_TIMEOUT_MS = 5_000;
/** Long enough for a core that is just stopping, as in a restart. */
const LOCK_WAIT_MS = 2_000;
const PRIVATE_FILE_MODE = 0o600;
const SQLITE_BUSY = 5;
const DAMAGED_CODES = [11, 26];
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const MINIMUM_NODE = "22.13 (or 23.4)";

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        status TEXT NOT NULL,
        body TEXT NOT NULL
      );
      CREATE TABLE task_events (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY (task_id, seq)
      ) WITHOUT ROWID;
      CREATE INDEX tasks_by_created ON tasks (created_at);
      CREATE TABLE imports (
        name TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        detail TEXT NOT NULL
      );
    `,
  },
];

export class StorageError extends Error {
  constructor(
    message: string,
    readonly kind: "locked" | "unsupported" | "newer" | "unsafe" | "damaged" | "switched",
  ) {
    super(message);
    this.name = "StorageError";
  }
}

type Sqlite = typeof import("node:sqlite");

function loadSqlite(): Sqlite {
  try {
    return createRequire(import.meta.url)("node:sqlite") as Sqlite;
  } catch (e) {
    throw new StorageError(`The database needs Node ${MINIMUM_NODE} or newer; this is Node ${process.versions.node} (${errorText(e)}).`, "unsupported");
  }
}

/** The same without Node's note that its SQLite is new, for a core that keeps its tasks in files. */
function loadSqliteQuietly(): Sqlite {
  const warn = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return loadSqlite();
  } finally {
    process.emitWarning = warn;
  }
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const isBusy = (e: unknown): boolean => (e as { errcode?: number }).errcode === SQLITE_BUSY || /database is locked/i.test(errorText(e));

const isDamaged = (e: unknown): boolean => DAMAGED_CODES.includes((e as { errcode?: number }).errcode ?? 0) || /not a database|malformed|corrupt/i.test(errorText(e));

function statOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function createPrivateFile(path: string): void {
  closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, PRIVATE_FILE_MODE));
}

function preparePrivateFile(path: string): void {
  const stat = statOrNull(path);
  if (!stat) return createPrivateFile(path);
  if (!stat.isFile()) throw new StorageError(`${path} is not a plain file (a link or a folder?), so it is not opened.`, "unsafe");
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) chmodSync(path, PRIVATE_FILE_MODE);
}

interface Shared {
  db: DatabaseSync;
  users: number;
  depth: number;
}

const openFiles = new Map<string, Shared>();

function connect(path: string, migrations: Migration[]): Shared {
  const { DatabaseSync } = loadSqlite();
  preparePrivateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("BEGIN EXCLUSIVE; COMMIT");
    verifyIntact(db, path);
    const shared = { db, users: 0, depth: 0 };
    migrate(shared, path, migrations);
    return shared;
  } catch (e) {
    db.close();
    if (e instanceof StorageError) throw e;
    if (isBusy(e)) throw new StorageError(`Another Annex core is using ${path}. Stop it first, or give this one its own dataDir.`, "locked");
    if (isDamaged(e)) throw damaged(path, errorText(e));
    throw e;
  }
}

const heldFolders: DatabaseSync[] = [];

/**
 * Keeps every other core off this data folder for as long as this process lives. The lock is
 * SQLite's on an empty file, so the system drops it even when the core is killed. Throws a
 * StorageError "locked" when another core holds it, "unsupported" when this Node has no SQLite.
 */
export function holdDataFolder(dataDir: string): void {
  const { DatabaseSync } = loadSqliteQuietly();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = resolve(join(dataDir, LOCK_FILE));
  preparePrivateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}`);
    db.exec("PRAGMA journal_mode = MEMORY");
    db.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    db.close();
    if (isBusy(e)) throw new StorageError(`Another core is using ${resolve(dataDir)}. Open that one, or stop it first.`, "locked");
    throw e;
  }
  heldFolders.push(db);
}

const damaged = (path: string, detail: string): StorageError =>
  new StorageError(`${path} is damaged (${detail}). It has not been changed or deleted. Copy it somewhere safe, restore a ${DATABASE_FILE}.before-v* or tasks.json.pre-sqlite backup, or move it away yourself (nothing is deleted for you).`, "damaged");

function verifyIntact(db: DatabaseSync, path: string): void {
  const rows = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
  const problems = rows.map((r) => r.quick_check).filter((line) => line !== "ok");
  if (problems.length) throw damaged(path, problems.slice(0, 3).join("; "));
}

function currentVersion(db: DatabaseSync): number {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null } | undefined;
  return row?.version ?? 0;
}

function migrate(shared: Shared, path: string, migrations: Migration[]): void {
  const from = currentVersion(shared.db);
  const latest = Math.max(0, ...migrations.map((m) => m.version));
  if (from > latest) throw new StorageError(`${path} was made by a newer Annex (schema ${from}, this one knows ${latest}). Use the newer version, or restore a backup.`, "newer");
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (!pending.length) return;
  if (from > 0) backupInto(shared.db, `${path}.before-v${pending[pending.length - 1]!.version}`);
  for (const step of pending) {
    inTransaction(shared, () => {
      shared.db.exec(step.sql);
      shared.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(step.version, new Date().toISOString());
    });
  }
}

function backupInto(db: DatabaseSync, target: string): void {
  const free = statOrNull(target) ? `${target}-${Date.now()}` : target;
  createPrivateFile(free);
  db.prepare("VACUUM INTO ?").run(free);
}

const NO_TRANSACTION = /no transaction is active/i;

function abandon(db: DatabaseSync, cause: unknown): void {
  try {
    db.exec("ROLLBACK");
  } catch (e) {
    if (NO_TRANSACTION.test(errorText(e))) return;
    throw new Error(`${errorText(cause)}; the rollback also failed (${errorText(e)}), so restart the core`);
  }
}

function inTransaction<T>(shared: Shared, work: () => T): T {
  if (shared.depth > 0) return work();
  shared.db.exec("BEGIN IMMEDIATE");
  shared.depth++;
  try {
    const result = work();
    shared.db.exec("COMMIT");
    return result;
  } catch (e) {
    abandon(shared.db, e);
    throw e;
  } finally {
    shared.depth--;
  }
}

export class Database {
  private closed = false;

  private constructor(
    readonly path: string,
    private shared: Shared,
  ) {}

  static open(dataDir: string, migrations: Migration[] = MIGRATIONS): Database {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const path = resolve(join(dataDir, DATABASE_FILE));
    const shared = openFiles.get(path) ?? connect(path, migrations);
    openFiles.set(path, shared);
    shared.users++;
    return new Database(path, shared);
  }

  prepare(sql: string): StatementSync {
    if (this.closed) throw new Error(`${this.path} is closed.`);
    return this.shared.db.prepare(sql);
  }

  transaction<T>(work: () => T): T {
    if (this.closed) throw new Error(`${this.path} is closed.`);
    return inTransaction(this.shared, work);
  }

  backupTo(target: string): void {
    if (this.closed) throw new Error(`${this.path} is closed.`);
    backupInto(this.shared.db, target);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (--this.shared.users > 0) return;
    openFiles.delete(this.path);
    try {
      this.shared.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      this.shared.db.close();
    }
  }
}
