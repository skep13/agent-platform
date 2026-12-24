import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskEvent } from "../src/tasks.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
}

function buggyRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-task-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  writeFileSync(join(dir, "test.js"), 'const { sum } = require("./sum");\nif (sum(2, 3) !== 5) process.exit(1);\nconsole.log("ok");\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const providerModels = async () => ["tiny", "coder", "judge"];

async function registry() {
  const cfg = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: {
      "home/tiny": { roles: ["router"] },
      "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 },
      "home/judge": { roles: ["overseer"], score: 0.8 },
    },
  });
  const r = new Registry(cfg, providerModels);
  await r.refresh();
  return r;
}

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

/**
 * A fake coder. At the start of each pass it makes one change chosen by the instruction, then,
 * after seeing the tool result, it replies with a summary.
 */
const coder: TurnFn = async (req) => {
  const last = req.messages[req.messages.length - 1]!;
  const instruction = (req.messages[1] as { content: string }).content;
  if (last.role === "tool") return { content: `Summary of: ${instruction.split("\n")[0]}`, toolCalls: [] };
  if (instruction.startsWith("A reviewer")) return call("write_file", { path: "REVIEW.md", content: "addressed\n" });
  if (instruction.startsWith("The owner")) return call("write_file", { path: "OWNER.md", content: "owner note done\n" });
  return call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" });
};

interface Setup {
  store: TaskStore;
  chatCalls: string[];
  dataDir: string;
  repo: string;
}

async function setup(reviews: string[] = ['{"verdict":"approve","notes":"ok"}'], workspace?: string): Promise<Setup> {
  const repo = workspace ?? buggyRepo();
  const dataDir = mkdtempSync(join(tmpdir(), "annex-task-data-"));
  const chatCalls: string[] = [];
  let review = 0;
  const chat: ChatFn = async (req) => {
    const system = req.messages[0]!.content;
    if (system.includes("route")) {
      chatCalls.push("router");
      return '{"skill":"code","reason":"it is a bug"}';
    }
    if (system.includes("oversee")) {
      chatCalls.push("reviewer");
      return reviews[Math.min(review++, reviews.length - 1)]!;
    }
    chatCalls.push("other");
    return "plain text answer";
  };
  const store = new TaskStore(await registry(), chat, dataDir, DEFAULT_MAX_REVISIONS, { enabled: true, maxSubtasks: 5, maxConcurrency: 2 }, { turn: coder, workspace: repo });
  return { store, chatCalls, dataDir, repo };
}

function waitFor(store: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const t = store.get(id)!;
      if (t.status !== "queued" && t.status !== "running") resolve(t);
      else setTimeout(check, 10);
    };
    check();
  });
}

const types = (t: Task) => t.events.map((e) => e.type);
const ofType = <T extends TaskEvent["type"]>(t: Task, type: T) => t.events.filter((e): e is Extract<TaskEvent, { type: T }> => e.type === type);

describe("a coding task with the agent on", () => {
  it("works in a worktree, shows the tool calls and diff, and has the diff reviewed", async () => {
    const { store, chatCalls, repo } = await setup();
    const task = await waitFor(store, store.create("Fix the bug in sum so that test.js passes").id);

    expect(task.status).toBe("awaiting_approval");
    expect(types(task)).toEqual(["created", "routed", "assigned", "sandbox", "tool", "diff", "output", "assigned", "review", "done"]);
    expect(types(task)).not.toContain("plan");
    expect(chatCalls).toEqual(["router", "reviewer"]); // the worker never used the text-only path

    const [sandbox] = ofType(task, "sandbox");
    expect(sandbox!.branch).toMatch(/^annex\//);
    expect(existsSync(sandbox!.path)).toBe(true);
    expect(ofType(task, "tool")[0]).toMatchObject({ call: "edit_file sum.js", ok: true, model: "home/coder" });
    const [diff] = ofType(task, "diff");
    expect(diff!.files).toEqual(["M sum.js"]);
    expect(diff!.patch).toContain("+exports.sum = (a, b) => a + b;");

    expect(task.result).toContain("Files changed (on branch annex/");
    expect(task.result).toContain("+exports.sum = (a, b) => a + b;");
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b"); // the owner's checkout is untouched
  });

  it("sends the worker back into the same worktree when the reviewer asks for changes", async () => {
    const { store } = await setup(['{"verdict":"revise","notes":"add a note file"}', '{"verdict":"approve","notes":"good now"}']);
    const task = await waitFor(store, store.create("Fix the bug in sum so that test.js passes").id);

    expect(task.status).toBe("awaiting_approval");
    expect(types(task).filter((t) => t === "diff")).toHaveLength(2);
    expect(types(task).filter((t) => t === "review")).toHaveLength(2);
    expect(ofType(task, "sandbox")).toHaveLength(1); // one worktree, reused
    const diffs = ofType(task, "diff");
    expect(diffs[0]!.files).toEqual(["M sum.js"]);
    expect(diffs[1]!.files.sort()).toEqual(["A REVIEW.md", "M sum.js"]);
    expect(task.result).toContain("REVIEW.md");
  });

  it("applies an owner's note by changing the files again", async () => {
    const { store } = await setup();
    const first = await waitFor(store, store.create("Fix the bug in sum so that test.js passes").id);
    store.message(first.id, "please also leave a note file");
    const task = await waitFor(store, first.id);

    expect(task.status).toBe("awaiting_approval");
    const diffs = ofType(task, "diff");
    expect(diffs).toHaveLength(2);
    expect(diffs[1]!.files.sort()).toEqual(["A OWNER.md", "M sum.js"]);
    expect(types(task).filter((t) => t === "sandbox")).toHaveLength(1);
  });

  it("removes the worktree and branch when the owner rejects it", async () => {
    const { store, repo } = await setup();
    const task = await waitFor(store, store.create("Fix the bug in sum so that test.js passes").id);
    const [sandbox] = ofType(task, "sandbox");
    store.reject(task.id);
    const isCleared = () => {
      try {
        return !existsSync(sandbox!.path) && git(repo, "branch", "--list", "annex/*").trim() === "";
      } catch {
        return false;
      }
    };
    await vi.waitFor(() => expect(isCleared()).toBe(true), { timeout: 5_000, interval: 20 });
  });

  it("fails with a clear message when the workspace is not a git repository", async () => {
    const { store } = await setup(undefined, mkdtempSync(join(tmpdir(), "annex-plain-")));
    const task = await waitFor(store, store.create("Fix the bug in sum so that test.js passes").id);
    expect(task.status).toBe("failed");
    expect(ofType(task, "failed")[0]!.error).toMatch(/not a git repository/);
  });

  it("leaves other kinds of task on the text path", async () => {
    const { store } = await setup();
    // Router fake always says "code", so build a store whose router says "answer".
    const answerChat: ChatFn = async (req) => (req.messages[0]!.content.includes("route") ? '{"skill":"answer","reason":"x"}' : req.messages[0]!.content.includes("oversee") ? '{"verdict":"approve","notes":""}' : "just text");
    const plain = new TaskStore(await registry(), answerChat, null, DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 5, maxConcurrency: 1 }, { turn: coder, workspace: "/nonexistent" });
    const task = await waitFor(plain, plain.create("What is the capital of France?").id);
    expect(task.status).toBe("awaiting_approval");
    expect(types(task)).not.toContain("sandbox");
    expect(task.result).toBe("just text");
    void store;
  });
});
