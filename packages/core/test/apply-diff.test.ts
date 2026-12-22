import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, TaskStateError, type Task } from "../src/tasks.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-apply-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  writeFileSync(join(dir, "other.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

const fixer: TurnFn = async (req) => {
  const results = req.messages.filter((m) => m.role === "tool").length;
  if (results === 0) return call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" });
  return { content: "Fixed sum.", toolCalls: [] };
};

async function setup() {
  const workspace = repo();
  const cfg = normalizeConfig({
    server: { auth: "off" },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  const chat: ChatFn = async () => '{"verdict":"approve","notes":"ok"}';
  const store = new TaskStore(reg, chat, mkdtempSync(join(tmpdir(), "annex-apply-data-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 2, maxConcurrency: 1 }, { turn: fixer, workspace, sandboxDir: mkdtempSync(join(tmpdir(), "annex-apply-sbx-")) });
  return { store, workspace, app: createApp(cfg, reg, store) };
}

const until = async <T>(fn: () => T | undefined): Promise<T> => {
  for (let i = 0; i < 6000; i++) {
    const v = fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

async function finishedJob() {
  const env = await setup();
  const task = env.store.create("fix sum", { skill: "code", review: false });
  await until(() => (["queued", "running"].includes(env.store.get(task.id)!.status) ? undefined : env.store.get(task.id)!));
  expect(env.store.get(task.id)!.status).toBe("awaiting_approval");
  return { ...env, id: task.id };
}

const branchOf = (t: Task) => (t.events.find((e) => e.type === "sandbox") as { branch: string }).branch;
const request = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1:4400${path}`, { ...init, headers: { host: "127.0.0.1:4400", "content-type": "application/json" } });

describe("annex diff", () => {
  it("shows what the job changed against the commit it started from, even after the checkout moved on", async () => {
    const { store, workspace, id } = await finishedJob();
    writeFileSync(join(workspace, "other.txt"), "two\n");
    git(workspace, "commit", "-qam", "owner moved on");
    const diff = await store.diff(id);
    expect(diff.live).toBe(true);
    expect(diff.files).toEqual(["M sum.js"]);
    expect(diff.patch).toContain("+exports.sum = (a, b) => a + b;");
    expect(diff.patch).not.toContain("other.txt");
    expect(diff.base).toMatch(/^[0-9a-f]{40}$/);
  });

  it("shows files added since without staging them in the worktree's index", async () => {
    const { store, id } = await finishedJob();
    const worktree = (store.get(id)!.events.find((e) => e.type === "sandbox") as { path: string }).path;
    writeFileSync(join(worktree, "new.txt"), "new\n");
    writeFileSync(join(worktree, "other.txt"), "changed\n");
    const indexFile = git(worktree, "rev-parse", "--git-path", "index").trim();
    const indexPath = isAbsolute(indexFile) ? indexFile : join(worktree, indexFile);
    const before = readFileSync(indexPath);
    const diff = await store.diff(id);
    expect(diff.files).toEqual(["A new.txt", "M other.txt", "M sum.js"]);
    expect(diff.patch).toContain("+changed");
    expect(readFileSync(indexPath).equals(before)).toBe(true);
    expect(git(worktree, "status", "--porcelain")).toContain("?? new.txt");
  });

  it("reads the job's own git folder, whatever the worktree's .git file now says", async () => {
    const { store, id } = await finishedJob();
    const worktree = (store.get(id)!.events.find((e) => e.type === "sandbox") as { path: string }).path;
    rmSync(join(worktree, ".git"), { force: true });
    writeFileSync(join(worktree, ".git"), "gitdir: nowhere\n");
    const diff = await store.diff(id);
    expect(diff.files).toEqual(["M sum.js"]);
  });

  it("answers over HTTP, and 409 for a task with no worktree", async () => {
    const { app, id, store } = await finishedJob();
    const res = await app.fetch(request(`/api/tasks/${id}/diff`));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { files: string[] }).files).toEqual(["M sum.js"]);
    const plain = store.create("hello", {});
    await until(() => (store.get(plain.id)!.status === "running" || store.get(plain.id)!.status === "queued" ? undefined : true));
    expect((await app.fetch(request(`/api/tasks/${plain.id}/diff`))).status).toBe(409);
  });
});

describe("applying an approved branch", () => {
  it("never applies a task the owner rejected", async () => {
    const { store, id } = await finishedJob();
    store.reject(id);
    await expect(store.apply(id)).rejects.toBeInstanceOf(TaskStateError);
  });

  it("applies a task the owner approved earlier", async () => {
    const { store, workspace, id } = await finishedJob();
    store.approve(id);
    const done = await store.apply(id);
    expect(done.status).toBe("approved");
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a + b");
    expect(done.events.filter((e) => e.type === "approved")).toHaveLength(1);
  });

  it("fast-forwards when the target has not moved, and refuses when it has", async () => {
    const first = await finishedJob();
    const head = git(first.workspace, "rev-parse", "HEAD").trim();
    const ff = await first.store.apply(first.id, { mode: "ff" });
    expect(ff.events.findLast((e) => e.type === "applied")).toMatchObject({ mode: "ff", merged: true, target: "main" });
    expect(git(first.workspace, "rev-parse", "HEAD~1").trim()).toBe(head);
    expect(git(first.workspace, "log", "--merges", "--oneline").trim()).toBe("");

    const second = await finishedJob();
    writeFileSync(join(second.workspace, "other.txt"), "moved\n");
    git(second.workspace, "commit", "-qam", "moved on");
    await expect(second.store.apply(second.id, { mode: "ff" })).rejects.toThrow(/moved on/);
    expect(second.store.get(second.id)!.status).toBe("awaiting_approval");
  });

  it("merges into a named branch that is not checked out, without touching the checkout", async () => {
    const { store, workspace, id } = await finishedJob();
    git(workspace, "branch", "release");
    writeFileSync(join(workspace, "notes.txt"), "mine, not committed\n");
    await store.apply(id, { target: "release" });
    expect(git(workspace, "show", "release:sum.js")).toContain("a + b");
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a - b");
    expect(git(workspace, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(git(workspace, "worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("refuses a target branch checked out in another worktree, and an unknown branch", async () => {
    const { store, workspace, id } = await finishedJob();
    git(workspace, "worktree", "add", "-q", "-b", "elsewhere", mkdtempSync(join(tmpdir(), "annex-apply-wt-")) + "/wt");
    await expect(store.apply(id, { target: "elsewhere" })).rejects.toThrow(/checked out in/);
    await expect(store.apply(id, { target: "nope" })).rejects.toThrow(/no branch called "nope"/);
    expect(store.get(id)!.status).toBe("awaiting_approval");
  });

  it("reports the conflicting files, keeps the branch and leaves the checkout clean", async () => {
    const { store, workspace, id, app } = await finishedJob();
    const branch = branchOf(store.get(id)!);
    writeFileSync(join(workspace, "sum.js"), "exports.sum = (a, b) => b - a;\n");
    git(workspace, "commit", "-qam", "owner edit");
    const res = await app.fetch(request(`/api/tasks/${id}/apply`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; conflicts: string[] };
    expect(body.conflicts).toEqual(["sum.js"]);
    expect(body.error).toMatch(/does not merge cleanly/);
    expect(git(workspace, "status", "--porcelain").trim()).toBe("");
    expect(git(workspace, "branch", "--list", branch).trim()).not.toBe("");
    expect(store.get(id)!.status).toBe("awaiting_approval");
  });

  it("makes a patch without touching the target, then can still merge the kept branch", async () => {
    const { store, workspace, id } = await finishedJob();
    const made = await store.apply(id, { mode: "patch" });
    expect(made.patch).toContain("+exports.sum = (a, b) => a + b;");
    expect(made.patch).toMatch(/^From [0-9a-f]{40}/);
    expect(made.status).toBe("approved");
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a - b");
    const sandbox = store.get(id)!.events.find((e) => e.type === "sandbox") as { path: string };
    expect(existsSync(sandbox.path)).toBe(true);
    await store.apply(id);
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a + b");
  });

  it("checks the apply body", async () => {
    const { app, id } = await finishedJob();
    expect((await app.fetch(request(`/api/tasks/${id}/apply`, { method: "POST", body: '{"mode":"rebase"}' }))).status).toBe(400);
    expect((await app.fetch(request(`/api/tasks/${id}/apply`, { method: "POST", body: '{"mode":"patch","target":"main"}' }))).status).toBe(400);
    expect((await app.fetch(request(`/api/tasks/${id}/apply`, { method: "POST", body: '{"target":""}' }))).status).toBe(400);
  });
});
