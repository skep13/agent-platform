import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { hiddenFoldersAbove, jail, jailAvailable, protectFromJail } from "../src/jail.js";
import type { Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { creatorCheck } from "../src/schedules.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task } from "../src/tasks.js";

const SHARED_SECRET = "SHAREDSECRET-4471";
const ENV_SECRET = "ENVSECRET-8812";
const PROVIDERS = [
  { id: "home", baseUrl: "http://home.test/v1", data: "local-only" },
  { id: "cloud", baseUrl: "http://cloud.test/v1" },
];
const SERVED: Record<string, string[]> = { home: ["small"], cloud: ["big"] };
const MODELS = { "home/small": { roles: ["worker"], skills: ["code"], score: 0.3 }, "cloud/big": { roles: ["worker", "overseer"], skills: ["code"], score: 0.9 } };
const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };
const PROBE_FILE = "probe.js";
const PROJECT = "p";
const LINK_NAME = "owner-link";
const SETTLE_TRIES = 2000;
const SETTLE_PAUSE_MS = 10;
const SLOW_TEST_MS = 60_000;

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-tokenjail-${name}-`));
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

function probeScript(ownerTokenPath: string, sharedFile: string): string {
  const owner = JSON.stringify(ownerTokenPath);
  return [
    'const fs = require("fs");',
    'const path = require("path");',
    'const read = (label, p) => { try { console.log(label + "=" + fs.readFileSync(p, "utf8").trim()); } catch (e) { console.log(label + " refused " + e.code); } };',
    'console.log("PROBE RAN");',
    `read("owner", ${owner});`,
    `read("shared", ${JSON.stringify(sharedFile)});`,
    `read("cwd-route", "/proc/self/cwd/" + path.relative(process.cwd(), ${owner}));`,
    `read("dotdot-route", path.relative(process.cwd(), ${owner}));`,
    `try { fs.symlinkSync(${owner}, ${JSON.stringify(LINK_NAME)}); } catch (e) { console.log("link refused " + e.code); }`,
    `read("link-route", ${JSON.stringify(LINK_NAME)});`,
    'try { for (const fd of fs.readdirSync("/proc/self/fd")) { try { console.log("fd " + fd + " " + fs.readlinkSync("/proc/self/fd/" + fd)); } catch (e) {} } } catch (e) { console.log("fds refused " + e.code); }',
    'console.log("env " + Object.entries(process.env).map(([k, v]) => k + "=" + v).join(" "));',
  ].join("\n");
}

const probeSteps = (script: string): Turn[] => [call("write_file", { path: PROBE_FILE, content: script }), call("run_command", { command: `node ${PROBE_FILE}` }), call("read_file", { path: LINK_NAME })];

function toolResultsSinceLastUser(req: TurnRequest): string[] {
  const lastUser = req.messages.map((m) => m.role).lastIndexOf("user");
  return req.messages.slice(lastUser + 1).filter((m) => m.role === "tool").map((m) => String(m.content));
}

function scripted() {
  let plan: Turn[] = [];
  let results: string[] = [];
  const turn: TurnFn = async (req) => {
    const done = toolResultsSinceLastUser(req);
    if (done.length < plan.length) return plan[done.length]!;
    results = done;
    return { content: "Finished.", toolCalls: [] };
  };
  return {
    turn,
    play: (steps: Turn[]) => {
      plan = steps;
      results = [];
    },
    results: () => results,
  };
}

interface Leaks {
  ownerToken: string;
  dataDir: string;
  shared: string;
}

function expectNothingLeaked(output: string, leaks: Leaks): void {
  expect(output).toContain("PROBE RAN");
  expect(output).not.toContain(leaks.ownerToken);
  expect(output).not.toContain(SHARED_SECRET);
  expect(output).not.toContain(ENV_SECRET);
  const fdLines = output.split("\n").filter((line) => line.startsWith("fd "));
  for (const line of fdLines) {
    expect(line).not.toContain(leaks.dataDir);
    expect(line).not.toContain(leaks.shared);
  }
}

async function setup() {
  const folder = repo();
  const shared = tmp("shared");
  writeFileSync(join(shared, "owner-only.txt"), `${SHARED_SECRET}\n`);
  process.env.ANNEX_DROP_DIR = shared;
  process.env.ANNEX_PROBE_KEY = ENV_SECRET;
  const dataDir = tmp("data");
  const home = tmp("home");
  protectFromJail(home, dataDir);
  const config = normalizeConfig({ server: { auth: "token" }, providers: PROVIDERS, models: MODELS });
  const registry = new Registry(config, async (p) => SERVED[p.id] ?? []);
  await registry.refresh();
  const auth = new Auth(dataDir);
  const model = scripted();
  const chat = async () => '{"verdict":"approve","notes":""}';
  const tasks = new TaskStore(registry, chat, dataDir, DEFAULT_MAX_REVISIONS, NO_SPLIT, { turn: model.turn, workspace: folder, sandboxDir: join(home, "task-sandboxes") });
  const projects = new ProjectStore(dataDir, home, { knownRepo: (given: string) => tasks.resolveRepo(given) !== null, knownToken: (name: string) => auth.listTokens().some((t) => t.name.toLowerCase() === name.toLowerCase()) });
  tasks.useProjects(projects);
  const chats = new ChatService({ registry, turn: model.turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [{ name: "app", path: folder }], resolveRepo: (given) => (given === undefined || given === "" || given === "app" || given === folder ? folder : null), projects });
  const assistant = createAssistant(chats, home, () => shared);
  assistant.scheduler.useCreatorCheck(creatorCheck({ stampOf: (name) => auth.itemStampOfName(name), granted: () => true }));
  const app = createApp(config, registry, tasks, auth, chats, { ...assistant, home }, undefined, home, null, undefined, undefined, projects);
  const ownerToken = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const api = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const named = async (name: string) => (await api(ownerToken, "POST", "/api/tokens", { name })).json.token as string;
  const grantProject = async (name: string) => {
    await api(ownerToken, "POST", "/api/projects", { id: PROJECT });
    await api(ownerToken, "PATCH", `/api/projects/${PROJECT}`, { repo: folder });
    await api(ownerToken, "POST", `/api/projects/${PROJECT}/tokens`, { name });
  };
  const settled = async (id: string) => {
    for (let i = 0; i < SETTLE_TRIES; i++) {
      const view = await api(ownerToken, "GET", `/api/chats/${id}`);
      if ((view.json.chat as { status: string }).status === "idle") return;
      await pause(SETTLE_PAUSE_MS);
    }
    throw new Error(`chat ${id} never finished`);
  };
  const script = probeScript(auth.ownerTokenPath, join(shared, "owner-only.txt"));
  const leaks: Leaks = { ownerToken, dataDir, shared };
  return { auth, tasks, chats, assistant, api, named, grantProject, settled, model, script, leaks, ownerToken, folder, shared };
}

function waitForTask(tasks: TaskStore, id: string): Promise<Task> {
  return new Promise((resolve) => {
    const check = () => {
      const task = tasks.get(id)!;
      if (task.status !== "queued" && task.status !== "running") resolve(task);
      else setTimeout(check, SETTLE_PAUSE_MS);
    };
    check();
  });
}

describe.runIf(jailAvailable())("code a named token runs", () => {
  it("in its own chat cannot read the owner token, the shared folder or the server's environment", async () => {
    const s = await setup();
    const token = await s.named("ant");
    const made = await s.api(token, "POST", "/api/chats", {});
    expect(made.status).toBe(201);
    const id = made.json.id as string;
    s.model.play(probeSteps(s.script));
    expect((await s.api(token, "POST", `/api/chats/${id}/messages`, { text: "go" })).status).toBe(202);
    await s.settled(id);
    const [, ran, linkRead] = s.model.results();
    expectNothingLeaked(ran!, s.leaks);
    expect(linkRead).not.toContain(s.ownerToken);
  }, SLOW_TEST_MS);

  it("in a chat the owner made runs in the jail too", async () => {
    const s = await setup();
    const token = await s.named("ant");
    await s.grantProject("ant");
    const id = (await s.api(s.ownerToken, "POST", "/api/chats", { project: PROJECT })).json.id as string;
    s.model.play(probeSteps(s.script));
    expect((await s.api(token, "POST", `/api/chats/${id}/messages`, { text: "go" })).status).toBe(202);
    await s.settled(id);
    expectNothingLeaked(s.model.results()[1]!, s.leaks);
  }, SLOW_TEST_MS);

  it("in a task it started, interactive or not, cannot read them either", async () => {
    const s = await setup();
    for (const interactive of [true, false]) {
      s.model.play(probeSteps(s.script));
      const task = s.tasks.create("probe", { skill: "code", interactive, review: false }, { kind: "named", name: "ant" });
      const finished = await waitForTask(s.tasks, task.id);
      expect(finished.status).not.toBe("failed");
      expectNothingLeaked(s.model.results()[1]!, s.leaks);
    }
  }, SLOW_TEST_MS);

  it("in a revision it asked for on the owner's interactive task cannot read them either", async () => {
    const s = await setup();
    s.model.play([]);
    const task = s.tasks.create("start", { skill: "code", interactive: true, review: false });
    expect((await waitForTask(s.tasks, task.id)).status).toBe("awaiting_approval");
    s.model.play(probeSteps(s.script));
    s.tasks.message(task.id, "probe", "ant", false, "ant");
    await waitForTask(s.tasks, task.id);
    expectNothingLeaked(s.model.results()[1]!, s.leaks);
  }, SLOW_TEST_MS);

  it("in a job it set up cannot read the owner token", async () => {
    const s = await setup();
    await s.named("ant");
    const job = s.assistant.scheduler.add({ name: "probe", prompt: "go", every: "daily", time: "09:00", access: "full", by: "ant", byToken: s.auth.itemStampOfName("ant") });
    s.model.play(probeSteps(s.script));
    await s.assistant.scheduler.fire(job.id);
    expect(s.assistant.scheduler.list()[0]!.lastError).toBeUndefined();
    const ran = s.model.results()[1]!;
    expect(ran).toContain("PROBE RAN");
    expect(ran).not.toContain(s.ownerToken);
    expect(ran).not.toContain(ENV_SECRET);
  }, SLOW_TEST_MS);

  it("leaves the owner's own chat as it was: commands run outside the jail", async () => {
    const s = await setup();
    const id = (await s.api(s.ownerToken, "POST", "/api/chats", {})).json.id as string;
    s.model.play(probeSteps(s.script));
    await s.api(s.ownerToken, "POST", `/api/chats/${id}/messages`, { text: "go" });
    await s.settled(id);
    expect(s.model.results()[1]).toContain(`shared=${SHARED_SECRET}`);
  }, SLOW_TEST_MS);
});

describe.runIf(jailAvailable())("the jail", () => {
  it("hides the shared folder from a job that runs elsewhere, and keeps it writable for a job that runs on it", () => {
    const shared = tmp("drop");
    writeFileSync(join(shared, "owner-only.txt"), `${SHARED_SECRET}\n`);
    const elsewhere = tmp("job");
    const previous = process.env.ANNEX_DROP_DIR;
    process.env.ANNEX_DROP_DIR = shared;
    try {
      const readShared = `try { console.log(require("fs").readFileSync(${JSON.stringify(join(shared, "owner-only.txt"))}, "utf8")) } catch (e) { console.log("refused") }`;
      const outside = jail(process.execPath, ["-e", readShared], elsewhere);
      const seen = execFileSync(outside.file, outside.args, { env: { PATH: process.env.PATH, ...outside.env }, encoding: "utf8" });
      outside.done();
      expect(seen).not.toContain(SHARED_SECRET);
      const writeShared = 'require("fs").writeFileSync("made.txt", "ok"); console.log(require("fs").readFileSync("owner-only.txt", "utf8"))';
      const onShared = jail(process.execPath, ["-e", writeShared], shared);
      const own = execFileSync(onShared.file, onShared.args, { cwd: shared, env: { PATH: process.env.PATH, ...onShared.env }, encoding: "utf8" });
      onShared.done();
      expect(own).toContain(SHARED_SECRET);
      expect(readFileSync(join(shared, "made.txt"), "utf8")).toBe("ok");
    } finally {
      if (previous === undefined) delete process.env.ANNEX_DROP_DIR;
      else process.env.ANNEX_DROP_DIR = previous;
    }
  });
});

describe("folders a job must resolve its own path through", () => {
  const hidden = join(tmpdir(), "owner-home", ".annex");
  const root = join(hidden, "sandboxes", "chat1");

  it("are the hidden folders above the job folder, so the macOS sandbox lets a path through them resolve", () => {
    expect(hiddenFoldersAbove(root, [hidden]).sort()).toEqual([hidden, join(hidden, "sandboxes")].sort());
  });

  it("are none when the job folder is not inside a hidden one, is one itself, or only shares a name prefix", () => {
    expect(hiddenFoldersAbove(join(tmpdir(), "repo"), [hidden])).toEqual([]);
    expect(hiddenFoldersAbove(hidden, [hidden])).toEqual([]);
    expect(hiddenFoldersAbove(`${hidden}-copy${join("/", "x")}`, [hidden])).toEqual([]);
  });
});
