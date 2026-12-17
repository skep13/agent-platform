import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database, StorageError } from "./storage.js";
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
}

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
    this.file = join(dataDir, TASKS_FILE);
  }

  load(): Task[] {
    if (!existsSync(this.file)) return [];
    return JSON.parse(readFileSync(this.file, "utf8")) as Task[];
  }

  save(_task: Task, all: () => Task[]): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all(), null, 2));
    renameSync(tmp, this.file);
  }

  close(): void {}
}

interface TaskRow {
  id: string;
  body: string;
}

interface EventRow {
  task_id: string;
  body: string;
}

function readTasksFile(file: string): Task[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new StorageError(`${file} cannot be read (${e instanceof Error ? e.message : String(e)}). It has not been changed; fix or move it, or set storage.backend to files.`, "damaged");
  }
  const sound = Array.isArray(parsed) && parsed.every((t) => t && typeof t === "object" && typeof t.id === "string" && Array.isArray(t.events));
  if (!sound) throw new StorageError(`${file} is not a list of tasks. It has not been changed; fix or move it, or set storage.backend to files.`, "damaged");
  return parsed as Task[];
}

function uniqueBackupName(file: string): string {
  const first = `${file}${TASKS_BACKUP_SUFFIX}`;
  if (!existsSync(first)) return first;
  return `${first}-${Date.now()}`;
}

export class SqliteTasks implements TaskPersistence {
  private db: Database;
  private storedEvents = new Map<string, number>();

  constructor(
    private dataDir: string,
    hooks: ImportHooks = {},
  ) {
    this.db = Database.open(dataDir);
    try {
      this.importFile(hooks);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  private importFile(hooks: ImportHooks): void {
    const file = join(this.dataDir, TASKS_FILE);
    if (!existsSync(file)) return;
    const tasks = readTasksFile(file);
    this.db.transaction(() => {
      tasks.forEach((task, index) => {
        this.insertMissing(task);
        hooks.afterTask?.(index);
      });
      this.db.prepare("INSERT OR REPLACE INTO imports (name, at, detail) VALUES (?, ?, ?)").run(TASKS_IMPORT_NAME, new Date().toISOString(), `${tasks.length} tasks`);
    });
    hooks.beforeRename?.();
    renameSync(file, uniqueBackupName(file));
  }

  private insertMissing(task: Task): void {
    const known = this.db.prepare("SELECT 1 AS found FROM tasks WHERE id = ?").get(task.id);
    if (known) return;
    this.writeTask(task, 0);
  }

  private writeTask(task: Task, firstNewEvent: number): void {
    const { events, ...rest } = task;
    this.db
      .prepare(
        `INSERT INTO tasks (id, created_at, updated_at, status, body) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, status = excluded.status, body = excluded.body`,
      )
      .run(task.id, task.createdAt ?? "", task.updatedAt ?? task.createdAt ?? "", task.status, JSON.stringify(rest));
    const insert = this.db.prepare("INSERT OR REPLACE INTO task_events (task_id, seq, at, type, body) VALUES (?, ?, ?, ?, ?)");
    for (let seq = firstNewEvent; seq < events.length; seq++) {
      const event = events[seq]!;
      insert.run(task.id, seq, event.at, event.type, JSON.stringify(event));
    }
    this.db.prepare("DELETE FROM task_events WHERE task_id = ? AND seq >= ?").run(task.id, events.length);
  }

  load(): Task[] {
    const eventsByTask = new Map<string, Task["events"]>();
    const eventRows = this.db.prepare("SELECT task_id, body FROM task_events ORDER BY task_id, seq").all() as unknown as EventRow[];
    for (const row of eventRows) {
      const list = eventsByTask.get(row.task_id) ?? [];
      list.push(this.parse(row.body, `an event of task ${row.task_id}`));
      eventsByTask.set(row.task_id, list);
    }
    const taskRows = this.db.prepare("SELECT id, body FROM tasks ORDER BY created_at, id").all() as unknown as TaskRow[];
    return taskRows.map((row) => {
      const events = eventsByTask.get(row.id) ?? [];
      this.storedEvents.set(row.id, events.length);
      return { ...this.parse<Omit<Task, "events">>(row.body, `task ${row.id}`), events };
    });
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
      this.writeTask(task, this.storedEvents.get(task.id) ?? 0);
      this.storedEvents.set(task.id, task.events.length);
    });
  }

  close(): void {
    this.db.close();
  }
}

export function openTaskPersistence(dataDir: string, backend: StorageBackend): TaskPersistence {
  return backend === "sqlite" ? new SqliteTasks(dataDir) : new FileTasks(dataDir);
}
