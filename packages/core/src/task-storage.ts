import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./replace-file.js";
import { DATABASE_FILE, Database, StorageError } from "./storage.js";
import type { Task } from "./tasks.js";

export type StorageBackend = "files" | "sqlite";
export const STORAGE_BACKENDS: StorageBackend[] = ["files", "sqlite"];
export const DEFAULT_STORAGE_BACKEND: StorageBackend = "files";
export const STORAGE_ENV = "ANNEX_STORAGE";

export const TASKS_FILE = "tasks.json";
export const TASKS_BACKUP_SUFFIX = ".pre-sqlite";
const TASKS_IMPORT_NAME = "tasks.json";

export interface TaskPersistence {
  load(): Task[];
  save(task: Task, all: () => Task[]): void;
  close(): void;
}

export interface ImportHooks {
  afterTask?: (index: number) => void;
  beforeRename?: () => void;
  log?: (line: string) => void;
}

export const TASKS_EXPORT_COMMAND = "npm -w @agent-platform/core run export-tasks";

export function storageBackendFromEnvironment(env: NodeJS.ProcessEnv = process.env): StorageBackend {
  const named = env[STORAGE_ENV]?.trim().toLowerCase();
  if (!named) return DEFAULT_STORAGE_BACKEND;
  const known = STORAGE_BACKENDS.find((backend) => backend === named);
  if (!known) throw new Error(`${STORAGE_ENV} must be one of ${STORAGE_BACKENDS.join(", ")}, not "${named}"`);
  return known;
}

export class FileTasks implements TaskPersistence {
  private file: string;

  constructor(dataDir: string) {
    const database = join(dataDir, DATABASE_FILE);
    if (existsSync(database)) {
      throw new StorageError(
        `${database} holds tasks from a SQLite run, so the files backend would show an empty list. Set storage.backend to sqlite (and unset ANNEX_STORAGE), or write them back to ${TASKS_FILE} first with: ${TASKS_EXPORT_COMMAND} -- ${dataDir} . If ${database} is damaged or empty, move it away yourself (it is never deleted for you) and start again.`,
        "switched",
      );
    }
    this.file = join(dataDir, TASKS_FILE);
  }

  load(): Task[] {
    if (!existsSync(this.file)) return [];
    return JSON.parse(readFileSync(this.file, "utf8")) as Task[];
  }

  save(_task: Task, all: () => Task[]): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all(), null, 2));
    replaceFile(tmp, this.file);
  }

  close(): void {}
}

interface TaskRow {
  id: string;
  body: string;
}

interface EventRow {
  task_id: string;
  seq: number;
  body: string;
}

function readTasksFile(file: string): Task[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new StorageError(`${file} cannot be read (${e instanceof Error ? e.message : String(e)}). It has not been changed; fix it or move it away.`, "damaged");
  }
  const sound = Array.isArray(parsed) && parsed.every((t) => t && typeof t === "object" && typeof t.id === "string" && Array.isArray(t.events));
  if (!sound) throw new StorageError(`${file} is not a list of tasks. It has not been changed; fix it or move it away.`, "damaged");
  const tasks = parsed as Task[];
  for (const task of tasks) {
    const problem = taskProblem(task);
    if (problem) throw new StorageError(`${file}: task ${task.id} ${problem}. The file has not been changed; fix it or move it away.`, "damaged");
  }
  return tasks;
}

function taskProblem(task: Task): string | null {
  if (typeof task.status !== "string") return "has no status";
  const broken = task.events.findIndex((event) => !event || typeof event.type !== "string" || typeof event.at !== "string");
  return broken < 0 ? null : `has an event (number ${broken + 1}) without a type or a time`;
}

function uniqueBackupName(file: string): string {
  const first = `${file}${TASKS_BACKUP_SUFFIX}`;
  if (!existsSync(first)) return first;
  return `${first}-${Date.now()}`;
}

export class SqliteTasks implements TaskPersistence {
  private db: Database;
  private log: (line: string) => void;

  constructor(
    dataDir: string,
    hooks: ImportHooks = {},
  ) {
    this.log = hooks.log ?? ((line) => console.warn(line));
    const file = join(dataDir, TASKS_FILE);
    const waiting = existsSync(file) ? readTasksFile(file) : null;
    this.db = Database.open(dataDir);
    try {
      if (waiting) this.importTasks(file, waiting, hooks);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  private importTasks(file: string, tasks: Task[], hooks: ImportHooks): void {
    this.db.transaction(() => {
      tasks.forEach((task, index) => {
        this.importTask(task);
        hooks.afterTask?.(index);
      });
      this.db.prepare("INSERT OR REPLACE INTO imports (name, at, detail) VALUES (?, ?, ?)").run(TASKS_IMPORT_NAME, new Date().toISOString(), `${tasks.length} tasks`);
    });
    hooks.beforeRename?.();
    renameSync(file, uniqueBackupName(file));
  }

  private importTask(task: Task): void {
    const known = this.db.prepare("SELECT updated_at FROM tasks WHERE id = ?").get(task.id) as { updated_at: string } | undefined;
    if (!known) return this.insertTask(task);
    const fileIsNewer = (task.updatedAt ?? task.createdAt ?? "") > known.updated_at;
    if (!fileIsNewer) return this.log(`storage: task ${task.id} is already in the database and the file copy is not newer, so the file copy was skipped (it stays in the backup)`);
    this.log(`storage: task ${task.id} in ${TASKS_FILE} is newer than the database copy, so the database copy was replaced (the file stays in the backup)`);
    this.db.prepare("DELETE FROM task_events WHERE task_id = ?").run(task.id);
    this.insertTask(task);
  }

  private insertTask(task: Task): void {
    this.upsertTask(task);
    this.appendEvents(task, 0);
  }

  private upsertTask(task: Task): void {
    const { events: _events, ...rest } = task;
    this.db
      .prepare(
        `INSERT INTO tasks (id, created_at, updated_at, status, body) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, status = excluded.status, body = excluded.body`,
      )
      .run(task.id, task.createdAt ?? "", task.updatedAt ?? task.createdAt ?? "", task.status, JSON.stringify(rest));
  }

  private appendEvents(task: Task, firstSeq: number): void {
    const insert = this.db.prepare("INSERT INTO task_events (task_id, seq, at, type, body) VALUES (?, ?, ?, ?, ?)");
    task.events.slice(firstSeq).forEach((event, offset) => insert.run(task.id, firstSeq + offset, event.at, event.type, JSON.stringify(event)));
  }

  private storedEventCount(taskId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n, MAX(seq) AS last FROM task_events WHERE task_id = ?").get(taskId) as { n: number; last: number | null };
    if (row.n > 0 && row.last !== row.n - 1) {
      throw new StorageError(`${this.db.path} has gaps in the timeline of task ${taskId} (${row.n} events, last number ${row.last}). The database has not been changed; restore a backup.`, "damaged");
    }
    return row.n;
  }

  load(): Task[] {
    const eventsByTask = new Map<string, Task["events"]>();
    const eventRows = this.db.prepare("SELECT task_id, seq, body FROM task_events ORDER BY task_id, seq").all() as unknown as EventRow[];
    for (const row of eventRows) {
      const list = eventsByTask.get(row.task_id) ?? [];
      if (row.seq !== list.length) {
        throw new StorageError(`${this.db.path} has gaps in the timeline of task ${row.task_id} (event ${list.length} is missing). The database has not been changed; restore a backup.`, "damaged");
      }
      list.push(this.parse(row.body, `an event of task ${row.task_id}`));
      eventsByTask.set(row.task_id, list);
    }
    const taskRows = this.db.prepare("SELECT id, body FROM tasks ORDER BY created_at, id").all() as unknown as TaskRow[];
    return taskRows.map((row) => ({ ...this.parse<Omit<Task, "events">>(row.body, `task ${row.id}`), events: eventsByTask.get(row.id) ?? [] }));
  }

  private parse<T>(body: string, what: string): T {
    try {
      return JSON.parse(body) as T;
    } catch (e) {
      throw new StorageError(`${this.db.path} holds ${what} that cannot be read (${e instanceof Error ? e.message : String(e)}). The database has not been changed; restore a backup.`, "damaged");
    }
  }

  save(task: Task): void {
    this.db.transaction(() => {
      this.upsertTask(task);
      this.appendEvents(task, this.storedEventCount(task.id));
    });
  }

  close(): void {
    this.db.close();
  }
}

export function exportTasksToFile(dataDir: string): { count: number; file: string; database: string } {
  const file = join(dataDir, TASKS_FILE);
  const database = join(dataDir, DATABASE_FILE);
  if (!existsSync(database)) throw new StorageError(`There is no ${database}, so there is nothing to export. Check the data directory.`, "unsafe");
  if (existsSync(file)) throw new StorageError(`${file} already exists. Move it away first so nothing is overwritten.`, "unsafe");
  const store = new SqliteTasks(dataDir);
  let tasks: Task[];
  try {
    tasks = store.load();
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(tasks, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    store.close();
  }
  const moved = `${database}.exported-${Date.now()}`;
  renameSync(database, moved);
  return { count: tasks.length, file, database: moved };
}

export function openTaskPersistence(dataDir: string, backend: StorageBackend): TaskPersistence {
  return backend === "sqlite" ? new SqliteTasks(dataDir) : new FileTasks(dataDir);
}
