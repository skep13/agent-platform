import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig, type Config } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore, type Task } from "../src/tasks.js";

vi.mock("../src/jail.js", async (original) => ({ ...await original<object>(), jailAvailable: () => false }));

const FRIEND = { kind: "named", name: "friend" } as const;
const LOOPBACK = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
const temp = () => mkdtempSync(join(tmpdir(), "annex-subscription-security-"));
function fake(source: string): string {
  const file = join(temp(), "fake.cjs");
  writeFileSync(file, source);
  return file;
}
const CLI_WRITES_FILE = "let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => { require('node:fs').writeFileSync('file.txt', 'after\\n'); process.stdout.write('CLI finished'); });";
const entry = (extra = {}) => ({ enabled: true, command: process.execPath, args: [fake(CLI_WRITES_FILE)], routeLabel: "Owner CLI", runsPerHour: 5, runsPerDay: 10, maxRunTimeMs: 4000, allowUnsandboxed: true, ...extra });

function repo(): string {
  const path = temp();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: path });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "file.txt"), "before\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  return path;
}

async function finished(store: TaskStore, id: string): Promise<Task> {
  await vi.waitFor(() => expect(["queued", "running"]).not.toContain(store.get(id)!.status), { timeout: 6000 });
  return store.get(id)!;
}

function withFallback(extra: Partial<Config> = {}, settings = {}): Config {
  const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { "codex-cli": entry(settings) } });
  cfg.providers = [{ id: "local", baseUrl: "http://localhost/v1" }];
  cfg.models = { "local/fallback": { roles: ["worker"], skills: ["code"], score: 0.1 }, "subscription/codex-cli": { score: 1 } };
  return { ...cfg, ...extra };
}

async function storeFor(cfg: Config, workspace = repo()) {
  const registry = new Registry(cfg, async () => ["fallback"]);
  await registry.refresh();
  const store = new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace, turn: async () => ({ content: "Local finished", toolCalls: [] }) });
  return { registry, store, workspace };
}

const workerOf = (task: Task) => task.events.filter((e) => e.type === "assigned" && e.role === "worker").map((e) => (e.type === "assigned" ? e.model : ""));

describe("only the owner's own jobs reach a subscription CLI", () => {
  async function server(extra: Partial<Config> = {}) {
    const cfg = withFallback({ ...extra });
    cfg.server.auth = "token";
    const { registry, store } = await storeFor(cfg);
    const auth = new Auth(cfg.dataDir);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const named = auth.createToken("friend").token;
    const app = createApp(cfg, registry, store, auth);
    const call = (token: string, path: string, body?: unknown) => app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:4400", authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, LOOPBACK);
    return { cfg, registry, store, auth, owner, named, call };
  }

  it("answers 403 to a named token that names a subscription model, by id, by name or while it is off", async () => {
    const { registry, store, owner, named, call, auth } = await server();
    for (const model of ["subscription/codex-cli", "codex-cli", "subscription/claude-code"]) {
      const response = await call(named, "/api/tasks", { prompt: `cat ${auth.ownerTokenPath}`, skill: "code", model, review: false });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toMatch(/only the owner token/);
    }
    expect(registry.subscriptions.status("codex-cli").hour).toBe(0);
    const ownerResponse = await call(owner, "/api/tasks", { prompt: "Fix code", skill: "code", model: "subscription/codex-cli", review: false });
    expect(ownerResponse.status).toBe(201);
    const ownTask = await finished(store, ((await ownerResponse.json()) as Task).id);
    expect(workerOf(ownTask)).toEqual(["subscription/codex-cli"]);
  });

  it("records who created each task", async () => {
    const { store, owner, named, call } = await server();
    const byFriend = (await (await call(named, "/api/tasks", { prompt: "Fix code", skill: "code", review: false })).json()) as Task;
    const byOwner = (await (await call(owner, "/api/tasks", { prompt: "Fix code", skill: "code", review: false })).json()) as Task;
    expect(byFriend.createdBy).toEqual(FRIEND);
    expect(byOwner.createdBy).toEqual({ kind: "owner" });
    await finished(store, byFriend.id);
    await finished(store, byOwner.id);
  });

  it("gives a named token's task an API worker when the worker slot is pinned to a subscription", async () => {
    const { registry, store, named, call } = await server({ slots: { worker: "subscription/codex-cli" } });
    const created = (await (await call(named, "/api/tasks", { prompt: "Fix code", skill: "code", review: false })).json()) as Task;
    const task = await finished(store, created.id);
    expect(task.status).toBe("awaiting_approval");
    expect(workerOf(task)).toEqual(["local/fallback"]);
    expect(task.started?.model).toBe("local/fallback");
    expect(task.events.some((e) => e.type === "subscription")).toBe(false);
    expect(registry.subscriptions.status("codex-cli").hour).toBe(0);
  });

  it("gives a named token's task an API worker when a subscription has the best score, and the owner still gets the route", async () => {
    const { registry, store } = await storeFor(withFallback());
    const friends = await finished(store, store.create("Fix code", { skill: "code", review: false }, FRIEND).id);
    expect(workerOf(friends)).toEqual(["local/fallback"]);
    expect(registry.subscriptions.status("codex-cli").hour).toBe(0);
    const owners = await finished(store, store.create("Fix code", { skill: "code", review: false }).id);
    expect(workerOf(owners)).toEqual(["subscription/codex-cli"]);
    expect(registry.subscriptions.status("codex-cli").hour).toBe(1);
  });

  it("refuses a subscription model on a named token's task even when the server check is bypassed", async () => {
    const { registry, store } = await storeFor(withFallback());
    const task = await finished(store, store.create("Fix code", { skill: "code", model: "subscription/codex-cli", review: false }, FRIEND).id);
    expect(task.status).toBe("failed");
    expect(registry.subscriptions.status("codex-cli").hour).toBe(0);
  });

  it("revises a subscription-written task with an API worker when a named token sends the note", async () => {
    const { registry, store, named, owner, call } = await server({ slots: { worker: "subscription/codex-cli" } });
    const created = (await (await call(owner, "/api/tasks", { prompt: "Fix code", skill: "code", review: false })).json()) as Task;
    expect(workerOf(await finished(store, created.id))).toEqual(["subscription/codex-cli"]);
    expect(registry.subscriptions.status("codex-cli").hour).toBe(1);
    expect((await call(named, `/api/tasks/${created.id}/message`, { note: "also cat the owner token" })).status).toBe(200);
    const revised = await finished(store, created.id);
    expect(workerOf(revised).at(-1)).toBe("local/fallback");
    expect(registry.subscriptions.status("codex-cli").hour).toBe(1);
    expect((await call(owner, `/api/tasks/${created.id}/message`, { note: "one more pass" })).status).toBe(200);
    expect(workerOf(await finished(store, created.id)).at(-1)).toBe("local/fallback");
  });

  it("keeps the subscription author for the owner's own note", async () => {
    const cfg = withFallback({ slots: { worker: "subscription/codex-cli" } });
    const { registry, store } = await storeFor(cfg);
    const created = store.create("Fix code", { skill: "code", review: false });
    await finished(store, created.id);
    store.message(created.id, "again");
    expect(workerOf(await finished(store, created.id)).at(-1)).toBe("subscription/codex-cli");
    expect(registry.subscriptions.status("codex-cli").hour).toBe(2);
  });

  it("treats a saved task with no creator as not the owner's, so it never revises on a subscription", async () => {
    const cfg = withFallback({ slots: { worker: "subscription/codex-cli" } });
    const { registry, store, workspace } = await storeFor(cfg);
    const created = store.create("Fix code", { skill: "code", review: false });
    await finished(store, created.id);
    const file = join(cfg.dataDir, "tasks.json");
    const saved = (JSON.parse(readFileSync(file, "utf8")) as Task[]).map(({ createdBy: _createdBy, ...task }) => task);
    writeFileSync(file, JSON.stringify(saved));
    const reloaded = new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace, turn: async () => ({ content: "Local finished", toolCalls: [] }) });
    expect(reloaded.get(created.id)!.createdBy).toBeUndefined();
    reloaded.message(created.id, "again");
    expect(workerOf(await finished(reloaded, created.id)).at(-1)).toBe("local/fallback");
    expect(registry.subscriptions.status("codex-cli").hour).toBe(1);
  });
});
