import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { writeMemory } from "../src/knowledge.js";
import type { ChatFn, TurnFn } from "../src/llm.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";

const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const PROJECT = "opening";
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-running-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function repository(): string {
  const folder = tmp("repo");
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
  return folder;
}

async function setup() {
  const config = normalizeConfig({
    providers: [{ id: "cloud", baseUrl: "http://cloud.test/v1" }],
    models: { "cloud/big": { roles: ["worker", "overseer"], skills: ["code", "answer"], score: 0.9 } },
  });
  const registry = new Registry(config, async () => ["big"]);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const [dir, home, repo] = [tmp("data"), tmp("home"), repository()];
  const projects = new ProjectStore(dir, home);
  projects.create({ id: PROJECT, data: "allow" }, "owner");
  const closeProject = () => projects.update(PROJECT, { data: "local-only" });
  const seen: string[] = [];
  const turnAnd = (change: () => unknown): TurnFn => async (req) => {
    seen.push(JSON.stringify(req.messages));
    change();
    return { content: "", toolCalls: [{ id: "1", name: "read_file", arguments: '{"path":"a.txt"}' }] };
  };
  const tasksWith = (chat: ChatFn, turn?: TurnFn) => {
    const tasks = new TaskStore(registry, chat, dir, DEFAULT_MAX_REVISIONS, NO_SPLIT, turn ? { turn, workspace: repo, sandboxDir: join(home, "sbx") } : undefined, undefined, guard, "files");
    tasks.useProjects(projects);
    return tasks;
  };
  const settled = async (tasks: TaskStore, id: string) => {
    for (let i = 0; i < 400 && ["queued", "running"].includes(tasks.get(id)!.status); i++) await new Promise((r) => setTimeout(r, 10));
    return tasks.get(id)!;
  };
  return { registry, guard, projects, home, repo, seen, closeProject, turnAnd, tasksWith, settled };
}

describe("a job whose project closes while it runs", () => {
  it("sends no more from a text task", async () => {
    const s = await setup();
    const asked: string[] = [];
    const tasks = s.tasksWith(async ({ json }) => {
      asked.push(json ? "review" : "work");
      if (!json) return "answer";
      s.closeProject();
      return '{"verdict":"revise","notes":"shorter"}';
    });
    await s.settled(tasks, tasks.create("Say hello", { project: PROJECT }).id);
    expect(asked).toEqual(["work", "review"]);
  });

  it("sends no more from a coding task", async () => {
    const s = await setup();
    const tasks = s.tasksWith(async () => "ok", s.turnAnd(s.closeProject));
    await s.settled(tasks, tasks.create("Fix a.txt", { skill: "code", project: PROJECT }).id);
    expect(s.seen).toHaveLength(1);
  });

  it("sends no more from a chat when the project is removed", async () => {
    const s = await setup();
    const chats = new ChatService({ registry: s.registry, turn: s.turnAnd(() => s.projects.get(PROJECT) && s.projects.remove(PROJECT)), home: s.home, sandboxDir: join(s.home, "sbx"), repos: () => [], resolveRepo: () => s.repo, guard: s.guard, projects: s.projects });
    const { id } = await chats.create({ project: PROJECT });
    await chats.ask(id, "read a.txt").catch(() => undefined);
    expect(s.seen).toHaveLength(1);
  });
});

it("gives a coding task the notes of its project", async () => {
  const s = await setup();
  writeMemory(s.projects.memoryHome(PROJECT), "- [allow] the tests need port 4711\n");
  const tasks = s.tasksWith(async () => "ok", async (req) => (s.seen.push(JSON.stringify(req.messages)), { content: "done", toolCalls: [] }));
  await s.settled(tasks, tasks.create("Fix a.txt", { skill: "code", project: PROJECT }).id);
  expect(s.seen[0]).toContain("the tests need port 4711");
});
