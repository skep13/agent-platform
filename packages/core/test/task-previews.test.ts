import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { AgentMessage, ChatFn, Turn, TurnFn } from "../src/llm.js";
import { previewPolicy, PreviewStore, type Preview } from "../src/previews.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskOptions } from "../src/tasks.js";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-task-previews-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const say = (content: string): Turn => ({ content, toolCalls: [] });
const toolResults = (messages: AgentMessage[]) => messages.flatMap((m) => (m.role === "tool" ? [m.content] : []));

const WRITE_SITE = call("write_file", { path: "site/index.html", content: "<h1>Shop</h1>" });
const SHOW_SITE = call("show_preview", { kind: "site", title: "Shop", path: "site/index.html" });
const REPORT = call("show_preview", { kind: "report", title: "Notes", path: "README.md", sources: [{ url: "https://a.example/one" }] });

interface Seen {
  system: string;
  tools: { name: string; description: string }[];
  results: string[];
}

async function setup(steps: Turn[] = [WRITE_SITE, SHOW_SITE], data?: "local-only") {
  const workspace = tmp("repo");
  git(workspace, "init", "-q", "-b", "main");
  writeFileSync(join(workspace, "README.md"), "hi\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "start");
  const seen: Seen = { system: "", tools: [], results: [] };
  const turn: TurnFn = async (req) => {
    seen.system = String(req.messages[0]!.content);
    seen.tools = (req.tools ?? []).map((t) => ({ name: t.name, description: t.description }));
    seen.results = toolResults(req.messages);
    return steps[seen.results.length] ?? say("Here it is.");
  };
  const chat: ChatFn = async () => '{"skill":"code","reason":"x"}';
  const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1", ...(data ? { data } : {}) }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } });
  const registry = new Registry(cfg, async () => ["coder"]);
  await registry.refresh();
  const home = tmp("home");
  const previews = new PreviewStore(join(home, "previews"));
  const tasks = new TaskStore(registry, chat, tmp("data"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [], previews });
  const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => tasks.repos(), resolveRepo: (given) => tasks.resolveRepo(given), startJob: (prompt, options) => tasks.create(prompt, options), previews });
  const app = createApp(cfg, registry, tasks, undefined, chats);
  const finished = async (id: string): Promise<Task> => {
    while (["queued", "running"].includes(tasks.get(id)!.status)) await new Promise((done) => setTimeout(done, 10));
    return tasks.get(id)!;
  };
  const run = (options: TaskOptions = {}) => finished(tasks.create("make a shop page", { skill: "code", ...options }).id);
  return { app, chats, finished, previews, run, seen, tasks };
}

const shownBy = (task: Task): Preview[] => task.events.flatMap((e) => (e.type === "preview" ? [e.preview] : []));

describe("previews from a queued task", () => {
  it("puts what the job showed on its timeline, and serves it under the policy a chat's preview gets", async () => {
    const { app, previews, run, seen } = await setup();
    const task = await run();
    expect(task.status).toBe("awaiting_approval");
    const [preview] = shownBy(task);
    expect(preview).toMatchObject({ task: task.id, kind: "site", title: "Shop", entry: "index.html", from: "site/index.html" });
    expect(preview).not.toHaveProperty("chat");
    expect(seen.system).toContain("show_preview");
    const read = (await (await app.request(`/api/tasks/${task.id}`)).json()) as Task;
    expect(shownBy(read)).toEqual([preview]);
    const page = await app.request(`/api/previews/${preview!.id}/`);
    expect(await page.text()).toBe("<h1>Shop</h1>");
    expect(page.headers.get("content-security-policy")).toBe(previewPolicy("localhost"));
    expect(previews.forTask(task.id)).toEqual([preview]);
    expect(previews.forChat(task.id)).toEqual([]);
  });

  it("keeps a local-only job's preview from loading or opening anything elsewhere", async () => {
    const { app, run } = await setup(undefined, "local-only");
    const [preview] = shownBy(await run({ data: "local-only" }));
    expect(preview!.offline).toBe(true);
    const policy = (await app.request(`/api/previews/${preview!.id}/`)).headers.get("content-security-policy");
    expect(policy).toBe(previewPolicy("localhost", true));
  });

  it("refuses what a chat's preview refuses, on the timeline too", async () => {
    const { run, seen } = await setup([call("show_preview", { kind: "document", title: "x", path: "../../etc/hosts" }), call("show_preview", { kind: "site", title: "x", path: "README.md" })]);
    const task = await run();
    expect(shownBy(task)).toEqual([]);
    expect(seen.results.join("\n")).toMatch(/no file[\s\S]*site preview shows/);
    expect(task.events.filter((e) => e.type === "tool").map((e) => e.type === "tool" && e.ok)).toEqual([false, false]);
  });

  it("marks a report's sources as not read, because a job cannot open web pages, and says so to the worker", async () => {
    const { run, seen } = await setup([REPORT]);
    const [preview] = shownBy(await run());
    expect(preview!.sources).toEqual([{ url: "https://a.example/one", title: "a.example", read: false }]);
    expect(seen.results[0]).toContain("not read in this job");
    const told = `${seen.system}\n${seen.tools.find((t) => t.name === "show_preview")!.description}`;
    expect(told).not.toContain("web_fetch");
    expect(seen.tools.map((t) => t.name)).not.toContain("web_fetch");
  });

  it("may show a file at the read-only tier, and logs it as reading", async () => {
    const { run, tasks } = await setup([call("show_preview", { kind: "document", title: "Read me", path: "README.md" })]);
    const task = await run({ tier: "read-only" });
    expect(shownBy(task)).toHaveLength(1);
    expect(tasks.actionsOf(task.id).find((a) => a.action === "show_preview")?.tier).toBe("read-only");
  });

  it("deletes the previews when the job is rejected, and only that job's", async () => {
    const { app, previews, run, tasks } = await setup();
    const [first, second] = [await run(), await run()];
    tasks.reject(first.id);
    expect((await app.request(`/api/previews/${shownBy(first)[0]!.id}/`)).status).toBe(404);
    expect(readdirSync(previews.dir)).toEqual([shownBy(second)[0]!.id]);
  });
});

it("a job handed off from a chat shows its preview on the job, not in the chat", async () => {
  const { app, chats, finished } = await setup();
  const made = await chats.create({});
  const answer = await app.request(`/api/chats/${made.id}/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ request: "make a shop page", code: true }) });
  const { task } = (await answer.json()) as { task: string };
  expect(shownBy(await finished(task))).toMatchObject([{ task, title: "Shop" }]);
  expect((await chats.get(made.id)).previews).toEqual([]);
});
