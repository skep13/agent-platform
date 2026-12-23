import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import type { ChatFn, TurnFn } from "../src/llm.js";
import { EmptyAnswerError, isProviderDown, isUnreachable } from "../src/provider-down.js";
import { writeMemory } from "../src/knowledge.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskEvent, type TaskOptions } from "../src/tasks.js";

const refusedConnection = () => new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
const status = (code: number) => new Error(`x/y: HTTP ${code} busy`);

describe("telling an outage from a refusal", () => {
  it("counts an answer with nothing in it, so another model is tried", () => {
    expect(isProviderDown(new EmptyAnswerError("a/b"))).toBe(true);
  });

  it.each([status(429), status(500), status(503), status(529), status(408), Object.assign(new Error("busy"), { status: 502 }), refusedConnection(), new TypeError("fetch failed"), new DOMException("The operation was aborted due to timeout", "TimeoutError"), new Error("a/b: no reply within 300000 ms"), new Error("a/b: could not connect to the API"), new Error("a/b: the connection timed out"), new Error("a/b: the connection to the API failed"), new Error("The model's reply ended before it said anything. The server may have dropped the connection.")])("takes %s as down", (error) => {
    expect(isProviderDown(error)).toBe(true);
  });

  it.each([status(400), status(401), status(403), status(404), new Error("a/b: HTTP 400 upstream said HTTP 503"), new DOMException("This operation was aborted", "AbortError"), new Error("a/b: stopped"), new Error("a/b: the model refused this request"), "text", null])("does not take %s as down", (error) => {
    expect(isProviderDown(error)).toBe(false);
  });

  it("knows a server that cannot be reached from one that answers with an error", () => {
    expect([refusedConnection(), new Error("a/b: no reply within 5 ms"), status(503)].map(isUnreachable)).toEqual([true, true, false]);
  });
});

const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const APPROVE = '{"verdict":"approve","notes":"ok"}';

interface Setup {
  fails?: Record<string, () => Error>;
  extra?: Record<string, unknown>;
  overseers?: Record<string, { score: number }>;
  split?: { enabled: boolean; maxSubtasks: number; maxConcurrency: number };
  plan?: string;
  repo?: string;
  slow?: Record<string, number>;
  silent?: string[];
}

async function setup({ fails = {}, extra = {}, overseers = {}, split = NO_SPLIT, plan = "", repo, slow = {}, silent = [] }: Setup) {
  const served: Record<string, string[]> = { home: ["big", "small"], cloud: ["one"], private: ["two"] };
  const config = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }, { id: "private", baseUrl: "http://private.test/v1", data: "no-training" }, { id: "cloud", baseUrl: "http://cloud.test/v1" }],
    models: {
      "home/big": { roles: ["worker"], score: 0.9 },
      "home/small": { roles: ["worker"], score: 0.6 },
      "private/two": { roles: ["worker"], score: 0.5 },
      "cloud/one": { roles: ["worker"], score: 0.4 },
      ...Object.fromEntries(Object.entries(overseers).map(([id, s]) => [id, { roles: ["overseer"], ...s }])),
    },
    ...extra,
  });
  for (const id of Object.keys(overseers)) served[id.split("/")[0]!]!.push(id.split("/")[1]!);
  const registry = new Registry(config, async (p) => served[p.id]!);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const sent: { model: string; text: string }[] = [];
  const answer = (model: string, messages: unknown) => {
    sent.push({ model, text: JSON.stringify(messages) });
    const error = fails[model]?.();
    if (error) throw error;
  };
  const chat: ChatFn = async (req) => {
    const system = String(req.messages[0]!.content);
    const model = `${req.provider.id}/${req.model}`;
    answer(model, req.messages);
    if (slow[model]) await new Promise((r) => setTimeout(r, slow[model]));
    if (system.includes("oversee AI agents")) return APPROVE;
    if (silent.includes(model)) return "";
    return req.json && plan ? plan : `answer from ${model}`;
  };
  const turn: TurnFn = async (req) => {
    const model = `${req.provider.id}/${req.model}`;
    const last = req.messages.at(-1)!;
    if (last.role !== "tool" || model !== "home/big") answer(model, req.messages);
    if (last.role === "tool") {
      if (fails[`${model} later`]) throw fails[`${model} later`]!();
      return { content: `done by ${model}`, toolCalls: [] };
    }
    return { content: "", toolCalls: [{ id: "1", name: "write_file", arguments: JSON.stringify({ path: `${req.model}.txt`, content: "x\n" }) }] };
  };
  const dir = mkdtempSync(join(tmpdir(), "annex-down-"));
  const projects = new ProjectStore(dir, join(dir, "home"));
  const tasks = new TaskStore(registry, chat, dir, DEFAULT_MAX_REVISIONS, split, repo ? { workspace: repo, turn } : undefined, undefined, guard, "files");
  tasks.useProjects(projects);
  const settled = async (id: string): Promise<Task> => {
    for (let i = 0; i < 800; i++) {
      const task = tasks.get(id)!;
      if (task.status !== "queued" && task.status !== "running") return task;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("not settled");
  };
  const questions = (id: string) => tasks.get(id)!.events.flatMap((e) => (e.type === "approval" ? [e] : []));
  const question = async (id: string) => {
    for (let i = 0; i < 400 && !questions(id).length; i++) await new Promise((r) => setTimeout(r, 5));
    return questions(id)[0]!;
  };
  const start = (options: TaskOptions = {}) => tasks.create("Say hello", options, { kind: "owner" }).id;
  return { tasks, projects, sent, settled, questions, question, start, models: () => sent.map((s) => s.model) };
}

const ofType = <T extends TaskEvent["type"]>(t: Task, type: T) => t.events.filter((e): e is Extract<TaskEvent, { type: T }> => e.type === type);
const failure = (t: Task) => ofType(t, "failed").at(-1)?.error;

describe("a worker whose provider is down", () => {
  it("is replaced by the next model the task may use, and the timeline says so", async () => {
    const s = await setup({ fails: { "home/big": () => status(503) } });
    const task = await s.settled(s.start());
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toBe("answer from home/small");
    expect(ofType(task, "skipped")).toEqual([expect.objectContaining({ role: "worker", model: "home/big", reason: expect.stringMatching(/HTTP 503.*another model/s) })]);
    expect(ofType(task, "assigned").map((e) => e.model)).toEqual(["home/big", "home/small"]);
    expect(task.started?.model).toBe("home/small");
    expect(s.tasks.queueSnapshot().slots).toEqual([]);
  });

  it("is replaced when it answers with nothing, and the task fails if nobody says anything", async () => {
    const s = await setup({ silent: ["home/big"] });
    const task = await s.settled(s.start());
    expect(task.result).toBe("answer from home/small");
    expect(ofType(task, "skipped")[0]?.reason).toContain("empty answer");
    const all = await setup({ silent: ["home/big", "home/small", "private/two", "cloud/one"] });
    const quiet = await all.settled(all.start());
    expect(quiet.status).toBe("failed");
    expect(failure(quiet)).toContain("empty answer");
  });

  it("is not looked for on the same provider when that cannot be reached at all", async () => {
    const s = await setup({ fails: { "home/big": refusedConnection } });
    expect((await s.settled(s.start())).result).toBe("answer from private/two");
    expect(s.models()).not.toContain("home/small");
  });

  it("goes on down the list, and fails with the last error when nothing is left", async () => {
    const s = await setup({ fails: { "home/big": refusedConnection, "private/two": () => status(429), "cloud/one": () => status(500) } });
    const task = await s.settled(s.start());
    expect(task.status).toBe("failed");
    expect(failure(task)).toContain("HTTP 500");
    expect(ofType(task, "skipped").map((e) => e.model)).toEqual(["home/big", "private/two", "cloud/one"]);
    expect(s.tasks.queueSnapshot().slots).toEqual([]);
  });

  it("is not replaced past the data level, the provider rule or the budget, nor when the task names its model", async () => {
    const fails = { "home/big": refusedConnection };
    const level = await setup({ fails });
    expect((await level.settled(level.start({ data: "no-training", providers: { forbid: ["private"] } }))).status).toBe("failed");
    const budget = await setup({ fails, extra: { budgets: { onLimit: "refuse", providers: { private: { dailyTokens: 0 }, cloud: { dailyTokens: 0 } } } } });
    expect((await budget.settled(budget.start())).status).toBe("failed");
    const pinned = await setup({ fails });
    expect((await pinned.settled(pinned.start({ skill: "code", model: "home/big" }))).status).toBe("failed");
    expect([...level.models(), ...budget.models(), ...pinned.models()].filter((m) => !m.startsWith("home/"))).toEqual([]);
  });

  it("is not replaced for an error that another model would not cure", async () => {
    const s = await setup({ fails: { "home/big": () => status(401) } });
    expect(failure(await s.settled(s.start()))).toContain("HTTP 401");
    expect(s.models()).not.toContain("home/small");
  });

  it("asks the owner before a local-only task goes to a cloud model", async () => {
    const fails = { "home/big": refusedConnection };
    const no = await setup({ fails });
    const refused = no.start({ data: "local-only" });
    const asked = await no.question(refused);
    expect(asked).toMatchObject({ tier: "publish", command: "send this task to private/two" });
    expect(no.tasks.get(refused)!.status).toBe("running");
    no.tasks.answerApproval(refused, asked.id, "deny");
    expect(failure(await no.settled(refused))).toContain("private/two was not allowed for it");
    expect(no.models().filter((m) => !m.startsWith("home/"))).toEqual([]);

    const yes = await setup({ fails });
    const allowed = yes.start({ data: "local-only" });
    yes.tasks.answerApproval(allowed, (await yes.question(allowed)).id, "once");
    const task = await yes.settled(allowed);
    expect(task.result).toBe("answer from private/two");
    expect(task.cloudModel).toMatchObject({ model: "private/two", provider: "private", data: "no-training" });
  });

  it("stops looking when the task is stopped while it asks", async () => {
    const s = await setup({ fails: { "home/big": refusedConnection } });
    const id = s.start({ data: "local-only" });
    await s.question(id);
    s.tasks.stop(id);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.tasks.get(id)!.status).toBe("stopped");
    expect(s.tasks.get(id)!.events.at(-1)!.type).toBe("stopped");
    expect(s.models().filter((m) => !m.startsWith("home/"))).toEqual([]);
  });
});

describe("other places an outage shows", () => {
  it("lets another worker carry on a coding job in the same worktree", async () => {
    const repo = mkdtempSync(join(tmpdir(), "annex-down-repo-"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    const s = await setup({ repo, fails: { "home/big later": () => status(520) } });
    const task = await s.settled(s.start({ skill: "code" }));
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toContain("done by home/small");
    expect(ofType(task, "sandbox")).toHaveLength(1);
    expect(ofType(task, "diff").at(-1)!.files.sort()).toEqual(["A big.txt", "A small.txt"]);
    expect(s.sent.at(-1)!.text).toContain("Another worker began this job");
    expect(s.sent[0]!.text).not.toContain("Another worker began this job");
  });

  it("moves the sub-tasks of a split task, with one question for all of them", async () => {
    const plan = JSON.stringify({ split: true, reason: "two parts", subtasks: [{ id: "a", title: "A", instructions: "do a", dependsOn: [] }, { id: "b", title: "B", instructions: "do b", dependsOn: [] }, { id: "c", title: "C", instructions: "do c", dependsOn: ["a"] }] });
    const s = await setup({ plan, split: { enabled: true, maxSubtasks: 3, maxConcurrency: 2 }, overseers: { "home/judge": { score: 0.9 } }, fails: { "home/big": () => status(503), "home/small": () => status(503) } });
    const id = s.start({ data: "local-only" });
    s.tasks.answerApproval(id, (await s.question(id)).id, "once");
    const task = await s.settled(id);
    expect(task.status).toBe("awaiting_approval");
    expect(s.questions(id)).toHaveLength(1);
    expect(ofType(task, "combine")[0]).toMatchObject({ used: ["a", "b", "c"], failed: [] });
  });

  it("keeps the project's local-only notes from a cloud model for the sub-tasks that were waiting for a slot", async () => {
    const plan = JSON.stringify({ split: true, reason: "four parts", subtasks: ["a", "b", "c", "d"].map((id) => ({ id, title: id, instructions: `do ${id}`, dependsOn: [] })) });
    let isFirst = true;
    const once = () => (isFirst ? ((isFirst = false), status(503)) : (undefined as unknown as Error));
    const s = await setup({ plan, slow: { "home/big": 60, "private/two": 5 }, split: { enabled: true, maxSubtasks: 4, maxConcurrency: 2 }, overseers: { "home/judge": { score: 0.9 } }, fails: { "home/big": once } });
    s.projects.create({ id: "home-work", data: "local-only" }, "owner");
    writeMemory(s.projects.memoryHome("home-work"), "- the door code is 4711\n");
    const id = s.start({ project: "home-work", providers: { forbid: ["home/small"] } });
    s.tasks.answerApproval(id, (await s.question(id)).id, "once");
    expect((await s.settled(id)).status).toBe("awaiting_approval");
    const atHome = s.sent.filter((x) => x.model === "home/big");
    const inTheCloud = s.sent.filter((x) => x.model === "private/two");
    expect(atHome.every((x) => x.text.includes("4711"))).toBe(true);
    expect(inTheCloud.length).toBeGreaterThan(1);
    expect(inTheCloud.filter((x) => x.text.includes("4711"))).toEqual([]);
  });

  it("gives the review to another overseer, and fails as before when there is none", async () => {
    const both = await setup({ overseers: { "home/judge": { score: 0.9 }, "cloud/judge": { score: 0.5 } }, fails: { "home/judge": () => status(503) } });
    const task = await both.settled(both.start());
    expect(ofType(task, "review")).toEqual([expect.objectContaining({ model: "cloud/judge", verdict: "approve" })]);
    expect(ofType(task, "skipped")).toEqual([expect.objectContaining({ role: "overseer", model: "home/judge" })]);
    const one = await setup({ overseers: { "home/judge": { score: 0.9 } }, fails: { "home/judge": () => status(503) } });
    expect(failure(await one.settled(one.start()))).toContain("HTTP 503");
  });

  it("tries a model again at the next message once its provider is back", async () => {
    let isBusy = false;
    const s = await setup({ overseers: { "home/judge": { score: 0.9 }, "cloud/judge": { score: 0.5 } }, fails: { "home/judge": () => (isBusy ? status(503) : (undefined as unknown as Error)) } });
    const id = s.start();
    await s.settled(id);
    isBusy = true;
    s.tasks.message(id, "Shorter");
    await s.settled(id);
    isBusy = false;
    s.tasks.message(id, "Longer");
    expect(ofType(await s.settled(id), "review").map((e) => e.model)).toEqual(["home/judge", "cloud/judge", "home/judge"]);
  });

  it("says that the review is skipped when the overseer is on the provider that went down", async () => {
    const s = await setup({ overseers: { "home/judge": { score: 0.9 } }, fails: { "home/big": refusedConnection } });
    const task = await s.settled(s.start());
    expect(task.result).toBe("answer from private/two");
    expect(ofType(task, "skipped").at(-1)).toMatchObject({ role: "overseer", model: "home/judge", reason: expect.stringContaining("The review is skipped") });
  });
});
