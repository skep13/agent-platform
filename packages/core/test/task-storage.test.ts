import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { DATABASE_FILE, Database, StorageError } from "../src/storage.js";
import { exportTasksToFile, FileTasks, SqliteTasks, storageBackendFromEnvironment, STORAGE_BACKENDS, type StorageBackend } from "../src/task-storage.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";

const NO_SPLIT = { enabled: false, maxSubtasks: 2, maxConcurrency: 4 };
const MODEL = "home/coder";
const NOT_ON_WINDOWS = process.platform === "win32" ? it.skip : it;

const until = async <T>(fn: () => T | undefined | false, tries = 6000): Promise<T> => {
  for (let i = 0; i < tries; i++) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

const answering: ChatFn = async ({ json }) => (json ? '{"verdict":"approve","notes":"ok"}' : "the answer");

async function open(dataDir: string, backend: StorageBackend, chat: ChatFn = answering) {
  const cfg = normalizeConfig({
    server: { auth: "off" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { [MODEL]: { roles: ["worker", "overseer"], skills: ["answer"], score: 0.9 } },
  });
  const registry = new Registry(cfg, async () => ["coder"]);
  await registry.refresh();
  return new TaskStore(registry, chat, dataDir, DEFAULT_MAX_REVISIONS, NO_SPLIT, undefined, undefined, undefined, backend);
}

const tempDir = () => mkdtempSync(join(tmpdir(), "annex-storage-"));

function realisticTasks(): Task[] {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
  return [
    {
      id: "11111111-1111-4111-8111-111111111111",
      prompt: "Summarise the release notes",
      status: "done",
      skill: "answer",
      createdAt: at(0),
      updatedAt: at(30),
      result: "Three fixes.",
      started: { at: at(2), model: MODEL },
      createdBy: { kind: "owner", id: "owner" } as never,
      events: [
        { type: "created", at: at(0), prompt: "Summarise the release notes" },
        { type: "routed", at: at(1), skill: "answer", reason: "plain question", by: "router" } as never,
        { type: "done", at: at(30), result: "Three fixes." },
      ],
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      prompt: "Old job from before updatedAt existed",
      status: "done",
      skill: null,
      createdAt: at(100),
      result: "r",
      events: [],
    } as never,
    {
      id: "33333333-3333-4333-8333-333333333333",
      prompt: "Still waiting",
      status: "queued",
      skill: null,
      createdAt: at(200),
      updatedAt: at(200),
      result: null,
      events: [{ type: "created", at: at(200), prompt: "Still waiting" }],
    },
  ];
}

const seedFiles = (dir: string, tasks = realisticTasks()) => writeFileSync(join(dir, "tasks.json"), JSON.stringify(tasks, null, 2));
const backups = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("tasks.json.pre-sqlite"));

const isBusy = (store: TaskStore) => store.list().some((t) => t.status === "queued" || t.status === "running");
const settled = (store: TaskStore, tries?: number) => until(() => !isBusy(store), tries);

const opened: { close(): void }[] = [];
afterEach(async () => {
  while (opened.length) {
    const thing = opened.pop()!;
    if (thing instanceof TaskStore) await settled(thing, 500).catch(() => undefined);
    thing.close();
  }
});
const track = <T extends { close(): void }>(thing: T): T => (opened.push(thing), thing);

describe.each(STORAGE_BACKENDS)("the task store on the %s backend", (backend) => {
  it("keeps a finished task across a restart", async () => {
    const dir = tempDir();
    const first = track(await open(dir, backend));
    const made = first.create("hello there");
    await until(() => first.get(made.id)?.status === "awaiting_approval" || first.get(made.id)?.status === "done");
    await settled(first);
    const before = first.get(made.id)!;
    first.close();
    const second = track(await open(dir, backend));
    const after = second.get(made.id)!;
    expect(after.prompt).toBe("hello there");
    expect(after.status).toBe(before.status);
    expect(after.events.map((e) => e.type)).toEqual(before.events.map((e) => e.type));
  });

  it("fails a task that was running when the service stopped", async () => {
    const dir = tempDir();
    const hang: ChatFn = async ({ messages, json }) => (json || !String(messages[0]?.content).includes("helpful, precise") ? '{"skill":"answer","reason":"x"}' : new Promise<string>(() => undefined));
    const first = track(await open(dir, backend, hang));
    const made = first.create("never finishes");
    await until(() => first.get(made.id)?.status === "running");
    first.close();
    const second = track(await open(dir, backend));
    const after = second.get(made.id)!;
    expect(after.status).toBe("failed");
    expect(after.events.at(-1)).toMatchObject({ type: "failed", error: "Service restarted while the task ran." });
  });

  it("keeps the order of tasks and of events", async () => {
    const dir = tempDir();
    const first = track(await open(dir, backend));
    const a = first.create("first");
    await until(() => first.get(a.id)?.status !== "queued" && first.get(a.id)?.status !== "running");
    const b = first.create("second");
    await until(() => first.get(b.id)?.status !== "queued" && first.get(b.id)?.status !== "running");
    await settled(first);
    first.close();
    const second = track(await open(dir, backend));
    expect(second.list().map((t) => t.prompt)).toEqual(["second", "first"]);
    expect(second.get(a.id)!.events[0]).toMatchObject({ type: "created", prompt: "first" });
  });
});

describe("moving task files into SQLite", () => {
  it("is red on the files backend and green on sqlite: the tasks of a real data dir appear", async () => {
    const dir = tempDir();
    seedFiles(dir);
    const onFiles = track(await open(dir, "files"));
    expect(onFiles.list()).toHaveLength(3);
    expect(existsSync(join(dir, DATABASE_FILE))).toBe(false);
    await settled(onFiles);
    onFiles.close();

    const onSqlite = track(await open(dir, "sqlite"));
    const list = onSqlite.list();
    expect(list.map((t) => t.id)).toEqual(realisticTasks().map((t) => t.id).reverse());
    const finished = onSqlite.get("11111111-1111-4111-8111-111111111111")!;
    expect(finished).toMatchObject({ result: "Three fixes.", started: { model: MODEL }, createdBy: { kind: "owner" } });
    expect(finished.events.map((e) => e.type)).toEqual(["created", "routed", "done"]);
    expect(onSqlite.get("22222222-2222-4222-8222-222222222222")!.status).toBe("done");
  });

  it("moves the file to a backup instead of deleting it, and the backup is identical", async () => {
    const dir = tempDir();
    seedFiles(dir);
    const original = readFileSync(join(dir, "tasks.json"), "utf8");
    track(await open(dir, "sqlite"));
    expect(existsSync(join(dir, "tasks.json"))).toBe(false);
    expect(backups(dir)).toEqual(["tasks.json.pre-sqlite"]);
    expect(readFileSync(join(dir, "tasks.json.pre-sqlite"), "utf8")).toBe(original);
  });

  it("is idempotent: a second start changes nothing", () => {
    const dir = tempDir();
    seedFiles(dir);
    const first = new SqliteTasks(dir);
    const before = JSON.stringify(first.load());
    first.close();
    const second = track(new SqliteTasks(dir));
    expect(JSON.stringify(second.load())).toBe(before);
    expect(backups(dir)).toEqual(["tasks.json.pre-sqlite"]);
  });

  it("does not overwrite a task already in the database when a stale file turns up again", async () => {
    const dir = tempDir();
    seedFiles(dir);
    const first = track(await open(dir, "sqlite"));
    await settled(first);
    first.close();
    const stale = realisticTasks();
    stale[0]!.result = "stale";
    stale.push({ ...stale[2]!, id: "44444444-4444-4444-8444-444444444444", prompt: "late arrival" });
    seedFiles(dir, stale);
    const second = track(await open(dir, "sqlite"));
    expect(second.get("11111111-1111-4111-8111-111111111111")!.result).toBe("Three fixes.");
    expect(second.get("44444444-4444-4444-8444-444444444444")!.prompt).toBe("late arrival");
    expect(backups(dir)).toHaveLength(2);
  });

  it("rolls back when it stops partway, leaves the file alone, and finishes on the next start", () => {
    const dir = tempDir();
    seedFiles(dir);
    const stop = new Error("power cut");
    expect(() => new SqliteTasks(dir, { afterTask: (index) => { if (index === 1) throw stop; } })).toThrow(stop);
    expect(existsSync(join(dir, "tasks.json"))).toBe(true);
    const check = Database.open(dir);
    expect((check.prepare("SELECT COUNT(*) AS n FROM tasks").get() as { n: number }).n).toBe(0);
    check.close();
    const resumed = track(new SqliteTasks(dir));
    expect(resumed.load()).toHaveLength(3);
    expect(existsSync(join(dir, "tasks.json"))).toBe(false);
  });

  it("finishes the rename when it stopped after the commit", () => {
    const dir = tempDir();
    seedFiles(dir);
    const stop = new Error("killed before rename");
    expect(() => new SqliteTasks(dir, { beforeRename: () => { throw stop; } })).toThrow(stop);
    expect(existsSync(join(dir, "tasks.json"))).toBe(true);
    const resumed = track(new SqliteTasks(dir));
    expect(resumed.load()).toHaveLength(3);
    expect(existsSync(join(dir, "tasks.json"))).toBe(false);
    expect(backups(dir)).toEqual(["tasks.json.pre-sqlite"]);
  });

  it("refuses a damaged tasks.json, names it, and changes nothing", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "tasks.json"), '[{"id":"a","events":[');
    expect(() => new SqliteTasks(dir)).toThrow(/tasks\.json cannot be read.*has not been changed/);
    expect(readFileSync(join(dir, "tasks.json"), "utf8")).toBe('[{"id":"a","events":[');
    writeFileSync(join(dir, "tasks.json"), '{"not":"a list"}');
    expect(() => new SqliteTasks(dir)).toThrow(StorageError);
  });
});

describe("the SQLite file", () => {
  it("appends events one by one and survives a reopen", () => {
    const dir = tempDir();
    const tasks = realisticTasks();
    const store = new SqliteTasks(dir);
    const task = tasks[2]!;
    store.save(task);
    task.events.push({ type: "failed", at: "2026-12-01T10:05:00.000Z", error: "boom" });
    task.status = "failed";
    store.save(task);
    store.close();
    const again = track(new SqliteTasks(dir));
    const loaded = again.load();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ status: "failed" });
    expect(loaded[0]!.events.map((e) => e.type)).toEqual(["created", "failed"]);
  });

  it("uses WAL, a busy timeout and a schema version", () => {
    const dir = tempDir();
    const db = Database.open(dir);
    expect(db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA busy_timeout").get()).toMatchObject({ timeout: 5000 });
    expect(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toMatchObject({ v: 1 });
    db.close();
  });

  NOT_ON_WINDOWS("is private to the owner, and a loose file is tightened on open", () => {
    const dir = tempDir();
    Database.open(dir).close();
    const file = join(dir, DATABASE_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    chmodSync(file, 0o644);
    Database.open(dir).close();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("accepts values only as parameters, so quotes in a prompt are data", () => {
    const dir = tempDir();
    const store = track(new SqliteTasks(dir));
    const task = { ...realisticTasks()[2]!, id: "x'); DROP TABLE tasks; --", prompt: "'; DROP TABLE tasks; --" };
    store.save(task);
    expect(store.load().map((t) => t.prompt)).toEqual(["'; DROP TABLE tasks; --"]);
  });

  it("serialises many writes from the same process without losing any", async () => {
    const dir = tempDir();
    const store = track(new SqliteTasks(dir));
    const base = realisticTasks()[2]!;
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        Promise.resolve().then(() => store.save({ ...base, id: `t${i}`, createdAt: `2026-12-01T10:00:${String(i).padStart(2, "0")}.000Z`, events: [...base.events] })),
      ),
    );
    expect(store.load()).toHaveLength(50);
  });

  it("says plainly when another core holds the database", async () => {
    const dir = tempDir();
    const script = `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1]);db.exec("PRAGMA locking_mode=EXCLUSIVE");db.exec("BEGIN EXCLUSIVE");process.stdout.write("held\\n");setTimeout(()=>{},20000);`;
    const { spawn } = await import("node:child_process");
    Database.open(dir).close();
    const holder = spawn(process.execPath, ["-e", script, join(dir, DATABASE_FILE)], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.once("data", () => resolve());
        holder.once("error", reject);
        holder.once("exit", () => reject(new Error("holder exited")));
      });
      expect(() => Database.open(dir)).toThrow(/Another Annex core is using/);
    } finally {
      holder.kill();
    }
  }, 30_000);

  it("reports a damaged database clearly and does not touch it", () => {
    const dir = tempDir();
    const file = join(dir, DATABASE_FILE);
    const garbage = Buffer.from("this is not a database file at all, ".repeat(200));
    writeFileSync(file, garbage);
    let caught: unknown;
    try {
      Database.open(dir);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StorageError);
    expect((caught as StorageError).kind).toBe("damaged");
    expect((caught as StorageError).message).toContain(file);
    expect((caught as StorageError).message).toMatch(/has not been changed or deleted/);
    expect(readFileSync(file).equals(garbage)).toBe(true);
  });

  it("refuses a database made by a newer version", () => {
    const dir = tempDir();
    const db = Database.open(dir);
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(99, "now");
    db.close();
    expect(() => Database.open(dir)).toThrow(/newer Annex/);
  });

  it("backs up before a later migration and applies migrations forward only", () => {
    const dir = tempDir();
    const first = Database.open(dir, [{ version: 1, sql: "CREATE TABLE a (x TEXT)" }]);
    first.prepare("INSERT INTO a (x) VALUES (?)").run("kept");
    first.close();
    const second = Database.open(dir, [
      { version: 1, sql: "CREATE TABLE a (x TEXT)" },
      { version: 2, sql: "ALTER TABLE a ADD COLUMN y TEXT" },
    ]);
    expect(second.prepare("SELECT x, y FROM a").get()).toMatchObject({ x: "kept", y: null });
    second.close();
    expect(existsSync(join(dir, `${DATABASE_FILE}.before-v2`))).toBe(true);
  });

  it("rolls a failed migration back completely", () => {
    const dir = tempDir();
    const broken = [{ version: 1, sql: "CREATE TABLE a (x TEXT); INSERT INTO nowhere VALUES (1)" }];
    expect(() => Database.open(dir, broken)).toThrow();
    const db = Database.open(dir, [{ version: 1, sql: "CREATE TABLE a (x TEXT)" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM a").get()).toMatchObject({ n: 0 });
    db.close();
  });
});

describe("choosing the backend", () => {
  it("reads storage.backend from config and ANNEX_STORAGE as the fallback", () => {
    const base = { providers: [{ id: "h", baseUrl: "http://h.test/v1" }] };
    expect(normalizeConfig(base, process.cwd()).storage.backend).toBe(storageBackendFromEnvironment());
    expect(normalizeConfig({ ...base, storage: { backend: "sqlite" } }).storage.backend).toBe("sqlite");
    expect(() => normalizeConfig({ ...base, storage: { backend: "postgres" } })).toThrow(/storage.backend/);
    expect(() => normalizeConfig({ ...base, storage: { path: "x" } })).toThrow(/storage.path/);
    expect(storageBackendFromEnvironment({ ANNEX_STORAGE: " SQLite " })).toBe("sqlite");
    expect(storageBackendFromEnvironment({})).toBe("files");
    expect(() => storageBackendFromEnvironment({ ANNEX_STORAGE: "nope" })).toThrow(/ANNEX_STORAGE/);
  });

  it("the file backend still writes the same tasks.json", async () => {
    const dir = tempDir();
    const files = new FileTasks(dir);
    const [task] = realisticTasks();
    files.save(task!, () => [task!]);
    expect(JSON.parse(readFileSync(join(dir, "tasks.json"), "utf8"))).toEqual(JSON.parse(JSON.stringify([task])));
  });
});

const QUIET = { log: () => undefined };
const eventTypes = (task: Task) => task.events.map((e) => e.type);

describe("a commit that fails", () => {
  function failOnDiffEvents(dir: string) {
    const db = Database.open(dir);
    db.prepare("CREATE TABLE guard_parent (id INTEGER PRIMARY KEY)").run();
    db.prepare("CREATE TABLE guard (parent INTEGER REFERENCES guard_parent(id) DEFERRABLE INITIALLY DEFERRED)").run();
    db.prepare("CREATE TRIGGER guard_diff AFTER INSERT ON task_events WHEN new.type = 'diff' BEGIN INSERT INTO guard VALUES (999); END").run();
    return {
      repair: () => {
        db.prepare("DROP TRIGGER guard_diff").run();
        db.close();
      },
    };
  }

  it("reports the real error and loses no event once the fault clears", () => {
    const dir = tempDir();
    const store = new SqliteTasks(dir);
    const task = realisticTasks()[2]!;
    store.save(task);
    const fault = failOnDiffEvents(dir);
    task.events.push({ type: "diff", at: "2026-12-01T10:01:00.000Z" } as never);
    let caught: Error | undefined;
    try {
      store.save(task);
    } catch (e) {
      caught = e as Error;
    }
    expect(caught?.message).toMatch(/FOREIGN KEY/i);
    expect(caught?.message).not.toMatch(/cannot rollback/);
    task.events.push({ type: "failed", at: "2026-12-01T10:02:00.000Z", error: "later" });
    fault.repair();
    store.save(task);
    store.close();
    const again = track(new SqliteTasks(dir));
    expect(eventTypes(again.load()[0]!)).toEqual(["created", "diff", "failed"]);
  });

  it("appends after the last stored event after a restart and never overwrites one", () => {
    const dir = tempDir();
    const store = new SqliteTasks(dir);
    const task = realisticTasks()[2]!;
    store.save(task);
    task.events.push({ type: "diff", at: "2026-12-01T10:01:00.000Z" } as never);
    store.save(task);
    store.close();
    const again = new SqliteTasks(dir);
    const [loaded] = again.load();
    loaded!.events.push({ type: "failed", at: "2026-12-01T10:02:00.000Z", error: "next" });
    again.save(loaded!);
    again.close();
    const last = track(new SqliteTasks(dir));
    expect(eventTypes(last.load()[0]!)).toEqual(["created", "diff", "failed"]);
  });

  it("refuses a timeline with a missing event instead of writing over it", () => {
    const dir = tempDir();
    const store = track(new SqliteTasks(dir));
    const task = realisticTasks()[0]!;
    store.save(task);
    const db = Database.open(dir);
    db.prepare("DELETE FROM task_events WHERE seq = 1").run();
    db.close();
    expect(() => store.load()).toThrow(/gaps in the timeline/);
    task.events.push({ type: "message", at: "2026-12-01T10:03:00.000Z" } as never);
    expect(() => store.save(task)).toThrow(/gaps in the timeline/);
  });
});

describe("switching backends", () => {
  it("makes the files backend refuse while annex.db is in the data dir, and says how to go back", () => {
    const dir = tempDir();
    seedFiles(dir);
    new SqliteTasks(dir, QUIET).close();
    let caught: unknown;
    try {
      new FileTasks(dir);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StorageError);
    expect((caught as StorageError).kind).toBe("switched");
    expect((caught as StorageError).message).toContain(join(dir, DATABASE_FILE));
    expect((caught as StorageError).message).toContain("export-tasks");
  });

  it("writes the tasks back to tasks.json and moves the database away, then files works", () => {
    const dir = tempDir();
    seedFiles(dir);
    const store = new SqliteTasks(dir, QUIET);
    const mine = store.load();
    const approved = mine[2]!;
    approved.status = "done";
    approved.events.push({ type: "approved", at: "2026-12-02T00:00:00.000Z" } as never);
    store.save(approved);
    store.close();
    const done = exportTasksToFile(dir);
    expect(done.count).toBe(3);
    expect(existsSync(join(dir, DATABASE_FILE))).toBe(false);
    expect(existsSync(done.database)).toBe(true);
    const files = new FileTasks(dir).load();
    expect(files.find((t) => t.id === approved.id)).toMatchObject({ status: "done" });
    expect(eventTypes(files.find((t) => t.id === approved.id)!)).toEqual(["created", "approved"]);
  });

  it("refuses to export over an existing tasks.json", () => {
    const dir = tempDir();
    new SqliteTasks(dir, QUIET).close();
    writeFileSync(join(dir, "tasks.json"), "[]");
    expect(() => exportTasksToFile(dir)).toThrow(/already exists/);
    expect(existsSync(join(dir, DATABASE_FILE))).toBe(true);
  });

  it("takes the newer copy of a task from a returning tasks.json and logs every id it skips or replaces", () => {
    const dir = tempDir();
    seedFiles(dir);
    new SqliteTasks(dir, QUIET).close();
    const returning = realisticTasks();
    returning[0]!.updatedAt = "2026-12-05T00:00:00.000Z";
    returning[0]!.status = "failed";
    returning[0]!.events.push({ type: "failed", at: "2026-12-05T00:00:00.000Z", error: "later" });
    seedFiles(dir, returning);
    const lines: string[] = [];
    const store = track(new SqliteTasks(dir, { log: (line) => lines.push(line) }));
    const loaded = store.load();
    expect(loaded.find((t) => t.id === returning[0]!.id)).toMatchObject({ status: "failed" });
    expect(eventTypes(loaded.find((t) => t.id === returning[0]!.id)!)).toEqual(["created", "routed", "done", "failed"]);
    expect(lines.filter((l) => l.includes("replaced"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("skipped"))).toHaveLength(2);
    expect(lines.join("\n")).toContain(returning[0]!.id);
    expect(lines.join("\n")).toContain(returning[1]!.id);
  });
});

describe("backups", () => {
  it("closing the store folds the write-ahead log in, so annex.db alone holds every task", () => {
    const dir = tempDir();
    const live = new SqliteTasks(dir);
    const base = realisticTasks()[2]!;
    for (let i = 0; i < 20; i++) live.save({ ...base, id: `t${i}`, createdAt: `2026-12-01T10:00:${String(i).padStart(2, "0")}.000Z` });
    expect(statSync(join(dir, `${DATABASE_FILE}-wal`)).size).toBeGreaterThan(0);
    live.close();
    const copyDir = tempDir();
    copyFileSync(join(dir, DATABASE_FILE), join(copyDir, DATABASE_FILE));
    const restored = track(new SqliteTasks(copyDir));
    expect(restored.load()).toHaveLength(20);
  });
});

describe("import checks", () => {
  it("names the task when it has no status or an event has no time", () => {
    const dir = tempDir();
    const [first] = realisticTasks();
    writeFileSync(join(dir, "tasks.json"), JSON.stringify([{ ...first, id: "no-status", status: undefined }]));
    expect(() => new SqliteTasks(dir, QUIET)).toThrow(/task no-status has no status/);
    writeFileSync(join(dir, "tasks.json"), JSON.stringify([{ ...first, id: "no-time", events: [{ type: "created", prompt: "p" }] }]));
    expect(() => new SqliteTasks(dir, QUIET)).toThrow(/task no-time has an event/);
    expect(existsSync(join(dir, "tasks.json"))).toBe(true);
  });
});

describe("a migration that failed once", () => {
  it("can be retried even though its backup name is taken", () => {
    const dir = tempDir();
    const v1 = { version: 1, sql: "CREATE TABLE a (x TEXT)" };
    Database.open(dir, [v1]).close();
    const broken = { version: 2, sql: "ALTER TABLE a ADD COLUMN y TEXT; INSERT INTO nowhere VALUES (1)" };
    expect(() => Database.open(dir, [v1, broken])).toThrow();
    const fixed = Database.open(dir, [v1, { version: 2, sql: "ALTER TABLE a ADD COLUMN y TEXT" }]);
    expect(fixed.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toMatchObject({ n: 2 });
    fixed.close();
    expect(readdirSync(dir).filter((n) => n.startsWith(`${DATABASE_FILE}.before-v2`)).length).toBe(2);
  });
});

describe("the backend name in config", () => {
  it("ignores case and spaces like ANNEX_STORAGE", () => {
    const base = { providers: [{ id: "h", baseUrl: "http://h.test/v1" }] };
    expect(normalizeConfig({ ...base, storage: { backend: " SQLite " } }).storage.backend).toBe("sqlite");
  });
});

describe("a start that is refused", () => {
  it("leaves no annex.db behind when tasks.json cannot be imported, and never points at the files backend", () => {
    const dir = tempDir();
    const [first] = realisticTasks();
    writeFileSync(join(dir, "tasks.json"), JSON.stringify([{ ...first, events: [{ type: "created", prompt: "p" }] }]));
    let caught: Error | undefined;
    try {
      new SqliteTasks(dir, QUIET);
    } catch (e) {
      caught = e as Error;
    }
    expect(caught?.message).toMatch(/event/);
    expect(caught?.message).not.toMatch(/storage\.backend to files/);
    expect(existsSync(join(dir, DATABASE_FILE))).toBe(false);
  });

  it("tells the owner how to move a damaged annex.db away and does not point at the files backend", () => {
    const dir = tempDir();
    writeFileSync(join(dir, DATABASE_FILE), Buffer.from("not a database ".repeat(300)));
    expect(() => Database.open(dir)).toThrow(/move it away yourself/);
    expect(() => Database.open(dir)).not.toThrow(/storage\.backend to files/);
    expect(() => new FileTasks(dir)).toThrow(/damaged or empty, move it away yourself \(it is never deleted for you\)/);
  });

  it("export-tasks on a missing or mistyped data dir refuses and creates nothing", () => {
    const parent = tempDir();
    const missing = join(parent, "typo");
    expect(() => exportTasksToFile(missing)).toThrow(/nothing to export/);
    expect(existsSync(missing)).toBe(false);
    const empty = join(parent, "empty");
    mkdirSync(empty);
    expect(() => exportTasksToFile(empty)).toThrow(/nothing to export/);
    expect(readdirSync(empty)).toEqual([]);
  });
});
