import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import type { Browser } from "../src/browser.js";
import { ChatService, type ChatEvent } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { startMcp } from "../src/mcp.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";

const FAKE_MCP = fileURLToPath(new URL("./fixtures/fake-mcp.mjs", import.meta.url));
const OWNER_ONLY_SERVER = "mine";
const TOKEN_SERVER = "shared";
const OWNER_ONLY_TOOL = `mcp_${OWNER_ONLY_SERVER}_echo`;
const TOKEN_TOOL = `mcp_${TOKEN_SERVER}_echo`;
const PROJECT = "p";
const PROVIDERS = [{ id: "cloud", baseUrl: "http://cloud.test/v1" }];
const MODELS = { "cloud/big": { roles: ["worker", "overseer"], skills: ["code"], score: 0.9 } };
const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const WAIT_TRIES = 500;
const WAIT_PAUSE_MS = 10;
const SLOW_TEST_MS = 30_000;

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-tokentools-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function repo(): string {
  const dir = tmp("repo");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const fakeBrowser = { available: true } as unknown as Browser;

const mcp = await startMcp(
  [
    { name: OWNER_ONLY_SERVER, command: process.execPath, args: [FAKE_MCP] },
    { name: TOKEN_SERVER, command: process.execPath, args: [FAKE_MCP], trusted: true, tokens: true },
  ],
  () => undefined,
);
afterAll(() => mcp.stop());

function scripted() {
  let plan: Turn[] = [];
  const offered: string[][] = [];
  const turn: TurnFn = async (req: TurnRequest) => {
    offered.push((req.tools ?? []).map((t) => t.name));
    const lastUser = req.messages.map((m) => m.role).lastIndexOf("user");
    const done = req.messages.slice(lastUser + 1).filter((m) => m.role === "tool").length;
    return done < plan.length ? plan[done]! : { content: "Finished.", toolCalls: [] };
  };
  return { turn, play: (steps: Turn[]) => (plan = steps), offered: () => offered.at(-1) ?? [] };
}

async function setup(browserForTokens = false) {
  const folder = repo();
  const home = tmp("home");
  const dataDir = tmp("data");
  const config = normalizeConfig({ server: { auth: "token" }, providers: PROVIDERS, models: MODELS });
  const registry = new Registry(config, async () => ["big"]);
  await registry.refresh();
  const auth = new Auth(dataDir);
  const model = scripted();
  const tasks = new TaskStore(registry, async () => '{"verdict":"approve","notes":""}', dataDir, DEFAULT_MAX_REVISIONS, NO_SPLIT, { turn: model.turn, workspace: folder, sandboxDir: join(home, "task-sandboxes") });
  const projects = new ProjectStore(dataDir, home, { knownRepo: (given: string) => tasks.resolveRepo(given) !== null, knownToken: (name: string) => auth.listTokens().some((t) => t.name.toLowerCase() === name.toLowerCase()) });
  tasks.useProjects(projects);
  const chats = new ChatService({
    projects,
    registry,
    turn: model.turn,
    home,
    sandboxDir: join(home, "sandboxes"),
    repos: () => [{ name: "app", path: folder }],
    resolveRepo: () => folder,
    extraTools: () => mcp.tools,
    tokenTools: () => mcp.tokenTools,
    browser: fakeBrowser,
    browserForTokens,
  });
  const app = createApp(config, registry, tasks, auth, chats, undefined, undefined, undefined, null, undefined, undefined, projects);
  const ownerToken = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const api = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const token = (await api(ownerToken, "POST", "/api/tokens", { name: "ant" })).json.token as string;
  const grantProject = async () => {
    await api(ownerToken, "POST", "/api/projects", { id: PROJECT });
    await api(ownerToken, "PATCH", `/api/projects/${PROJECT}`, { repo: folder });
    await api(ownerToken, "POST", `/api/projects/${PROJECT}/tokens`, { name: "ant" });
  };
  const idle = async (id: string) => {
    for (let i = 0; i < WAIT_TRIES; i++) {
      if (((await api(ownerToken, "GET", `/api/chats/${id}`)).json.chat as { status: string }).status === "idle") return;
      await pause(WAIT_PAUSE_MS);
    }
    throw new Error(`chat ${id} never finished`);
  };
  return { chats, tasks, api, model, ownerToken, token, idle, grantProject };
}

async function questions(chats: ChatService, id: string) {
  const asked: Extract<ChatEvent, { type: "approval" }>[] = [];
  await chats.subscribe(id, 0, (_seq, event) => {
    if (event.type === "approval") asked.push(event);
  });
  return async (count: number) => {
    for (let i = 0; i < WAIT_TRIES && asked.length < count; i++) await pause(WAIT_PAUSE_MS);
    if (asked.length < count) throw new Error(`question ${count} was never asked`);
    return asked[count - 1]!;
  };
}

function waitForTask(tasks: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const task = tasks.get(id)!;
      if (task.status !== "queued" && task.status !== "running") resolve(task);
      else setTimeout(check, WAIT_PAUSE_MS);
    };
    check();
  });
}

describe("the browser setting for named tokens", () => {
  it("is off unless config.yaml turns it on, and must be true or false", () => {
    expect(normalizeConfig({}).browser.tokens).toBe(false);
    expect(normalizeConfig({ browser: { tokens: true } }).browser.tokens).toBe(true);
    expect(() => normalizeConfig({ browser: { tokens: "yes" } })).toThrow(/browser.tokens must be true or false/);
    expect(() => normalizeConfig({ browser: { owner: true } })).toThrow(/browser/);
  });
});

describe("tools that run in the owner's own processes", () => {
  it("are not offered in a named token's chat: no owner MCP tools, no browser", async () => {
    const s = await setup();
    const id = (await s.api(s.token, "POST", "/api/chats", {})).json.id as string;
    s.model.play([]);
    await s.api(s.token, "POST", `/api/chats/${id}/messages`, { text: "hi" });
    await s.idle(id);
    const offered = s.model.offered();
    expect(offered).toContain("run_command");
    expect(offered).not.toContain(OWNER_ONLY_TOOL);
    expect(offered.filter((name) => name.startsWith("browser_"))).toEqual([]);
  }, SLOW_TEST_MS);

  it("are not offered when a named token posts into the owner's chat", async () => {
    const s = await setup();
    await s.grantProject();
    const id = (await s.api(s.ownerToken, "POST", "/api/chats", { project: PROJECT })).json.id as string;
    s.model.play([]);
    expect((await s.api(s.token, "POST", `/api/chats/${id}/messages`, { text: "hi" })).status).toBe(202);
    await s.idle(id);
    expect(s.model.offered()).not.toContain(OWNER_ONLY_TOOL);
    expect(s.model.offered().filter((name) => name.startsWith("browser_"))).toEqual([]);
  }, SLOW_TEST_MS);

  it("are still offered in the owner's chat", async () => {
    const s = await setup();
    const id = (await s.api(s.ownerToken, "POST", "/api/chats", {})).json.id as string;
    s.model.play([]);
    await s.api(s.ownerToken, "POST", `/api/chats/${id}/messages`, { text: "hi" });
    await s.idle(id);
    expect(s.model.offered()).toEqual(expect.arrayContaining([OWNER_ONLY_TOOL, TOKEN_TOOL, "browser_open"]));
  }, SLOW_TEST_MS);

  it("are never offered in a named token's task", async () => {
    const s = await setup(true);
    s.model.play([]);
    const task = s.tasks.create("look", { skill: "code", interactive: true, review: false }, { kind: "named", name: "ant" });
    await waitForTask(s.tasks, task.id);
    expect(s.model.offered()).toContain("run_command");
    expect(s.model.offered().filter((name) => name.startsWith("mcp_") || name.startsWith("browser_"))).toEqual([]);
  }, SLOW_TEST_MS);

  it("opted in for tokens are offered, and only the owner may answer their questions", async () => {
    const s = await setup(true);
    const id = (await s.api(s.token, "POST", "/api/chats", {})).json.id as string;
    const nth = await questions(s.chats, id);
    s.model.play([call(TOKEN_TOOL, { text: "x" }), call("browser_open", { url: "https://example.test" })]);
    await s.api(s.token, "POST", `/api/chats/${id}/messages`, { text: "go" });
    const mcpQuestion = await nth(1);
    expect(s.model.offered()).toEqual(expect.arrayContaining([TOKEN_TOOL, "browser_open"]));
    expect(s.model.offered()).not.toContain(OWNER_ONLY_TOOL);
    expect((await s.api(s.token, "POST", `/api/chats/${id}/approvals/${mcpQuestion.id}`, { decision: "once" })).status).toBe(403);
    expect((await s.api(s.ownerToken, "POST", `/api/chats/${id}/approvals/${mcpQuestion.id}`, { decision: "once" })).status).toBe(200);
    const browserQuestion = await nth(2);
    expect((await s.api(s.token, "POST", `/api/chats/${id}/approvals/${browserQuestion.id}`, { decision: "once" })).status).toBe(403);
    expect((await s.api(s.ownerToken, "POST", `/api/chats/${id}/approvals/${browserQuestion.id}`, { decision: "deny" })).status).toBe(200);
    await s.idle(id);
  }, SLOW_TEST_MS);
});
