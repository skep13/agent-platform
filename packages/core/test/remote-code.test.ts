import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, TaskStateError, type Task, type TaskEvent, type TaskOptions } from "../src/tasks.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function repo(name = "annex-remote-repo-"): string {
  const dir = mkdtempSync(join(tmpdir(), name));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

/** Runs `uname -s` (outside the allowlist), then fixes sum.js, then summarises. */
const coder: TurnFn = async (req) => {
  const results = req.messages.filter((m) => m.role === "tool").length;
  if (results === 0) return call("run_command", { command: "uname -s" });
  if (results === 1) return call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" });
  return { content: "Fixed sum.", toolCalls: [] };
};

async function setup(extraRepos: string[] = []) {
  const workspace = repo();
  const cfg = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 }, "home/judge": { roles: ["overseer"] } },
  });
  const reg = new Registry(cfg, async () => ["coder", "judge"]);
  await reg.refresh();
  const chatCalls: string[] = [];
  const chat: ChatFn = async (req) => {
    chatCalls.push(req.messages[0]!.content.includes("route") ? "router" : "other");
    return '{"verdict":"approve","notes":"ok"}';
  };
  const store = new TaskStore(reg, chat, mkdtempSync(join(tmpdir(), "annex-remote-data-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn: coder, workspace, repos: extraRepos });
  return { store, workspace, chatCalls };
}

const OPTS: TaskOptions = { skill: "code", interactive: true, review: false };

const until = async <T>(fn: () => T | undefined): Promise<T> => {
  for (let i = 0; i < 6000; i++) {
    const v = fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};
const settled = (store: TaskStore, id: string) => until(() => (["queued", "running"].includes(store.get(id)!.status) ? undefined : store.get(id)!));
const approvalOf = (t: Task) => t.events.find((e): e is Extract<TaskEvent, { type: "approval" }> => e.type === "approval");

describe("a coding task started from a client", () => {
  it("skips the router and the overseer, asks about the command, and carries on when told once", async () => {
    const { store, chatCalls } = await setup();
    const task = store.create("fix sum", OPTS);
    const ask = await until(() => approvalOf(store.get(task.id)!));
    expect(ask.command).toBe("uname -s");
    expect(ask.reason).toMatch(/not on the allowed list/);
    store.answerApproval(task.id, ask.id, "once");
    const done = await settled(store, task.id);
    expect(done.status).toBe("awaiting_approval");
    const tools = done.events.filter((e) => e.type === "tool");
    expect(tools.map((e) => (e as { call: string; ok: boolean }).ok)).toEqual([true, true]);
    expect(done.events.some((e) => e.type === "approval_answer" && e.decision === "once")).toBe(true);
    expect(chatCalls).toEqual([]); // no router, no overseer
    expect(done.events.find((e) => e.type === "routed")).toMatchObject({ skill: "code", by: null });
  });

  it("tells the worker no when the owner says no", async () => {
    const { store } = await setup();
    const task = store.create("fix sum", OPTS);
    const ask = await until(() => approvalOf(store.get(task.id)!));
    store.answerApproval(task.id, ask.id, "deny");
    const done = await settled(store, task.id);
    const first = done.events.find((e) => e.type === "tool") as { ok: boolean; output: string };
    expect(first.ok).toBe(false);
    expect(first.output).toMatch(/did not approve/);
  });

  it("keeps the owner's note from the phone on the answer in the timeline", async () => {
    const { store } = await setup();
    const task = store.create("fix sum", OPTS);
    const ask = await until(() => approvalOf(store.get(task.id)!));
    store.answerApproval(task.id, ask.id, "deny", "owner", "Run the tests first");
    const done = await settled(store, task.id);
    expect(done.events.find((e) => e.type === "approval_answer")).toMatchObject({ decision: "deny", by: "owner", note: "Run the tests first" });
  });

  it("leaves the note off an answer given without one", async () => {
    const { store } = await setup();
    const task = store.create("fix sum", OPTS);
    const ask = await until(() => approvalOf(store.get(task.id)!));
    store.answerApproval(task.id, ask.id, "once");
    const done = await settled(store, task.id);
    expect(done.events.find((e) => e.type === "approval_answer")).not.toHaveProperty("note");
  });

  it("refuses off-list commands outright when the client is not interactive", async () => {
    const { store } = await setup();
    const task = store.create("fix sum", { skill: "code", review: false });
    const done = await settled(store, task.id);
    expect(done.events.some((e) => e.type === "approval")).toBe(false);
    expect((done.events.find((e) => e.type === "tool") as { ok: boolean }).ok).toBe(false);
  });

  it("denies a waiting approval when the task is stopped", async () => {
    const { store } = await setup();
    const task = store.create("fix sum", OPTS);
    await until(() => approvalOf(store.get(task.id)!));
    store.stop(task.id);
    expect(store.get(task.id)!.status).toBe("stopped");
    await expect(Promise.resolve().then(() => store.answerApproval(task.id, "nope", "once"))).rejects.toBeInstanceOf(TaskStateError);
  });

  it("applies the branch into the checkout", async () => {
    const { store, workspace } = await setup();
    const task = store.create("fix sum", OPTS);
    store.answerApproval(task.id, (await until(() => approvalOf(store.get(task.id)!))).id, "always");
    await settled(store, task.id);
    const applied = await store.apply(task.id);
    expect(applied.status).toBe("approved");
    expect(applied.events.some((e) => e.type === "applied" && e.merged)).toBe(true);
    expect(readFileSync(join(workspace, "sum.js"), "utf8")).toContain("a + b");
    expect(git(workspace, "branch", "--list", "annex/*").trim()).toBe("");
  }, 30_000);

  it("will not apply over uncommitted changes, and the task stays waiting", async () => {
    const { store, workspace } = await setup();
    const task = store.create("fix sum", OPTS);
    store.answerApproval(task.id, (await until(() => approvalOf(store.get(task.id)!))).id, "once");
    await settled(store, task.id);
    writeFileSync(join(workspace, "sum.js"), "// mine\n");
    await expect(store.apply(task.id)).rejects.toThrow(/uncommitted changes/);
    expect(store.get(task.id)!.status).toBe("awaiting_approval");
  });

  it("only lets a client pick repositories on the server's list", async () => {
    const other = repo("annex-other-");
    const { store, workspace } = await setup([other]);
    const name = other.split("/").pop()!;
    expect(store.repos().map((r) => r.path)).toEqual([workspace, other]);
    expect(store.resolveRepo(undefined)).toBe(workspace);
    expect(store.resolveRepo(name)).toBe(other);
    expect(store.resolveRepo(other)).toBe(other);
    expect(store.resolveRepo("/etc")).toBeNull();
    expect(store.resolveRepo("nope")).toBeNull();
  });
});
