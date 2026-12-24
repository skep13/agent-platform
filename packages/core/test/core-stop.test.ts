import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { DEFAULT_CONTAINER, type JobContainer } from "../src/containers.js";
import { SubscriptionWorkers } from "../src/subscriptions.js";

const START_MS = 90_000;
const BEAT_MS = 50;
const GIVES_UP_MS = 30_000;
const LONG_ENOUGH_MS = 10_000;
const SHORT_LIMIT_MS = 200;
const SLOW_REMOVAL_MS = 1500;
const coreDir = resolve(import.meta.dirname, "..");
const temp = () => mkdtempSync(join(tmpdir(), "annex-core-stop-"));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const LOOP = `setInterval(() => require("node:fs").appendFileSync("beats", "."), ${BEAT_MS}); setTimeout(() => process.exit(), ${GIVES_UP_MS});`;
const HANGING_CLI = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(LOOP)}], { detached: true, stdio: "ignore" }); setTimeout(() => process.exit(), ${GIVES_UP_MS});`;

function workspace(home: string): string {
  const path = join(home, "work");
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: path });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "file.txt"), "before\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  return path;
}

const SLOW_MCP = { name: "slow", command: process.execPath, args: ["-e", `setTimeout(() => process.exit(), ${GIVES_UP_MS})`] };

function savedJob() {
  const at = new Date().toISOString();
  return { id: randomUUID(), prompt: "Fix code", status: "queued", skill: null, createdAt: at, updatedAt: at, result: null, events: [{ type: "created", at, prompt: "Fix code" }], options: { skill: "code", review: false }, createdBy: { kind: "owner" } };
}

function homeWithWorker(entry: Record<string, unknown> = {}, tasks: Record<string, unknown> = {}): string {
  const home = temp();
  const worker = { enabled: true, command: process.execPath, args: ["-e", HANGING_CLI], allowUnsandboxed: true, ...entry };
  writeFileSync(join(home, "config.yaml"), JSON.stringify({ server: { port: 0, auth: "token" }, dataDir: "./data", tasks: { workspace: workspace(home), ...tasks }, subscriptions: { "codex-cli": worker } }));
  return home;
}

const WITHOUT_A_SANDBOX = `data:text/javascript,${encodeURIComponent(`import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; const real = fs.existsSync; fs.existsSync = (path) => !/\\/(bwrap|sandbox-exec)$/.test(String(path)) && real(path); syncBuiltinESMExports();`)}`;

function startCore(home: string, env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, ["--import", WITHOUT_A_SANDBOX, "--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files", ...env },
  });
  const exit = new Promise<number | null>((done) => child.on("close", done));
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exit;
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d: Buffer) => (output += d.toString("utf8")));
  const ready = async () => {
    await vi.waitFor(() => expect(output + (child.exitCode ?? "")).toMatch(/^annex-ready \S+$/m), { timeout: START_MS, interval: BEAT_MS });
    return /^annex-ready (\S+)$/m.exec(output)![1]!;
  };
  const sandboxes = join(home, ".annex", "sandboxes");
  const beats = () => {
    const files = existsSync(sandboxes) ? readdirSync(sandboxes, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith("beats")) : [];
    return files.reduce((sum, name) => sum + statSync(join(sandboxes, name)).size, 0);
  };
  const working = () => vi.waitFor(() => expect(beats()).toBeGreaterThan(0), { timeout: START_MS, interval: BEAT_MS });
  const stored = () => JSON.parse(readFileSync(join(home, "data", "tasks.json"), "utf8")) as { status: string; events: { type: string }[] }[];
  return { child, exit, output: () => output, ready, beats, working, stored };
}

async function giveJob(home: string, url: string): Promise<void> {
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
  await fetch(`${url}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ prompt: "Fix code", skill: "code", review: false }) });
}

async function coreWithWorker() {
  const home = homeWithWorker();
  const core = startCore(home);
  await giveJob(home, await core.ready());
  await core.working();
  return core;
}

async function coreStillStarting() {
  const home = homeWithWorker();
  mkdirSync(join(home, "data"), { recursive: true });
  writeFileSync(join(home, "data", "tasks.json"), JSON.stringify([savedJob()]));
  mkdirSync(join(home, ".annex"), { recursive: true });
  writeFileSync(join(home, ".annex", "mcp.json"), JSON.stringify({ servers: [SLOW_MCP] }));
  const core = startCore(home);
  await core.working();
  expect(core.output()).not.toContain("annex-ready");
  return core;
}

const UNREADABLE = "not json";
const DATABASE = "annex.db";
const WRITE_AHEAD_LOG = `${DATABASE}-wal`;
const WITH_DATABASE = { ANNEX_STORAGE: "sqlite" };
const databaseFiles = (home: string) => readdirSync(join(home, "data")).filter((name) => name.startsWith(DATABASE));

function homeWithSavedJob(): string {
  const home = homeWithWorker();
  mkdirSync(join(home, "data", "runs"), { recursive: true });
  writeFileSync(join(home, "data", "tasks.json"), JSON.stringify([savedJob()]));
  mkdirSync(join(home, ".annex"), { recursive: true });
  const untilTheWorkerRuns = `const { existsSync, readdirSync } = require("node:fs"); const sandboxes = ${JSON.stringify(join(home, ".annex", "sandboxes"))}; setInterval(() => { if (existsSync(sandboxes) && readdirSync(sandboxes, { recursive: true, encoding: "utf8" }).some((name) => name.endsWith("beats"))) process.exit(); }, ${BEAT_MS});`;
  writeFileSync(join(home, ".annex", "mcp.json"), JSON.stringify({ servers: [{ name: "waits", command: process.execPath, args: ["-e", untilTheWorkerRuns] }] }));
  return home;
}

function slowDocker(): { path: string; did: (step: string) => boolean } {
  const path = temp();
  const steps = temp();
  const step = (name: string) => `: > '${join(steps, name)}'`;
  const script = `#!/bin/sh\ncase "$1" in\nrun) ${step("running")}; sleep ${GIVES_UP_MS / 1000};;\nrm) ${step("removing")}; sleep ${SLOW_REMOVAL_MS / 1000}; ${step("removed")};;\nesac\n`;
  writeFileSync(join(path, "docker"), script, { mode: 0o755 });
  return { path, did: (name) => existsSync(join(steps, name)) };
}

const STOPS = process.platform === "win32" ? ["closed stdin"] : ["closed stdin", "SIGTERM"];

describe("an ordinary stop of the core", () => {
  it.each([
    ["is up", coreWithWorker],
    ["is still starting", coreStillStarting],
  ].flatMap(([when, core]) => STOPS.map((how) => [when, how, core] as [string, string, typeof coreWithWorker])))("ends the worker it was running first, when it %s, on %s", async (_when, how, core) => {
    const { child, exit, beats, stored } = await core();
    if (how === "SIGTERM") child.kill("SIGTERM");
    else child.stdin.end();
    expect(await Promise.race([exit, wait(LONG_ENOUGH_MS).then(() => "still running")])).toBe(0);
    const atExit = beats();
    await wait(BEAT_MS * 8);
    expect(beats()).toBe(atExit);
    expect(stored().map((task) => task.status)).toEqual(["running"]);
  }, START_MS);

  it.skipIf(process.platform === "win32")("is not cut short by a second signal, so a container is still removed", async () => {
    const docker = slowDocker();
    const home = homeWithWorker({}, { container: { enabled: true, runtime: "docker" } });
    const core = startCore(home, { PATH: `${docker.path}${delimiter}${process.env.PATH}` });
    await giveJob(home, await core.ready());
    const reaches = (step: string) => vi.waitFor(() => expect(docker.did(step)).toBe(true), { timeout: LONG_ENOUGH_MS, interval: BEAT_MS });
    await reaches("running");
    core.child.kill("SIGTERM");
    await reaches("removing");
    core.child.kill("SIGTERM");
    core.child.kill("SIGINT");
    expect(await core.exit).toBe(0);
    expect(docker.did("removed")).toBe(true);
  }, START_MS);
});

describe("a start that fails by itself after a saved job has begun", () => {
  it.each([
    ["the runs file cannot be read", (home: string) => writeFileSync(join(home, "data", "runs", "runs.json"), UNREADABLE), /^runs error: The runs file .* could not be read/m],
    ["the folder of share links is a file", (home: string) => writeFileSync(join(home, "data", "shares"), UNREADABLE), /ENOTDIR/],
  ] as const)("ends the job's worker before it exits, when %s", async (_when, damage, reason) => {
    const home = homeWithSavedJob();
    damage(home);
    const core = startCore(home);
    expect(await Promise.race([core.exit, wait(LONG_ENOUGH_MS * 2).then(() => "still running")]), core.output()).toBe(1);
    const atExit = core.beats();
    expect(atExit).toBeGreaterThan(0);
    await wait(BEAT_MS * 8);
    expect(core.beats()).toBe(atExit);
    expect(core.output()).toMatch(reason);
    expect(core.output()).not.toContain("annex-ready");
    expect(core.stored().map((task) => task.status)).toEqual(["running"]);
  }, START_MS);
});

describe("the task database", () => {
  it("is closed by an ordinary stop", async () => {
    const home = homeWithWorker();
    const core = startCore(home, WITH_DATABASE);
    await core.ready();
    expect(databaseFiles(home)).toContain(WRITE_AHEAD_LOG);
    core.child.stdin.end();
    expect(await core.exit).toBe(0);
    expect(databaseFiles(home)).toEqual([DATABASE]);
  }, START_MS);

  it("is closed by a start that fails by itself", async () => {
    const home = homeWithWorker();
    mkdirSync(join(home, "data", "runs"), { recursive: true });
    writeFileSync(join(home, "data", "runs", "runs.json"), UNREADABLE);
    const core = startCore(home, WITH_DATABASE);
    expect(await core.exit).toBe(1);
    expect(core.output()).toMatch(/^runs error: /m);
    expect(databaseFiles(home)).toEqual([DATABASE]);
  }, START_MS);
});

describe("a fault after the start", () => {
  it("is left to Node, which ends the core with its own report", async () => {
    const home = homeWithWorker();
    const now = join(home, "fault-now");
    const fault = `data:text/javascript,${encodeURIComponent(`import { existsSync } from "node:fs"; setInterval(() => { if (existsSync(${JSON.stringify(now)})) throw new Error("late fault"); }, ${BEAT_MS}).unref();`)}`;
    const core = startCore(home, { ...WITH_DATABASE, NODE_OPTIONS: `--import=${fault}` });
    await core.ready();
    writeFileSync(now, "");
    expect(await core.exit).toBe(1);
    expect(core.output()).toMatch(/late fault[\s\S]*^Node\.js v/m);
  }, START_MS);
});

describe("a start with a wrong worker entry", () => {
  it("goes on, and says in the log which entry is wrong and that its worker is off", async () => {
    const core = startCore(homeWithWorker({ runsPerHour: 0 }));
    await core.ready();
    expect(core.output()).toMatch(/^worker config error: subscriptions\.codex-cli\.runsPerHour must be a whole number from 1 to 10000\. This worker is off/m);
  }, START_MS);
});

describe("ending all workers", () => {
  const program = (source: string) => {
    const file = join(temp(), "program.cjs");
    writeFileSync(file, source);
    return file;
  };
  const workersFor = (source: string) => {
    const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { "codex-cli": { enabled: true, command: process.execPath, args: [program(source)], allowUnsandboxed: true } } });
    return new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir, undefined, () => false);
  };
  const runOptions = (root: string) => ({ root, signal: new AbortController().signal, jailAvailable: () => false });

  it("leaves the job as it was for the next start, and starts no other worker", async () => {
    const root = temp();
    const workers = workersFor('require("node:fs").appendFileSync("started", "."); setInterval(() => {}, 1000);');
    const settled = vi.fn();
    const run = () => void workers.run("codex-cli", "task", runOptions(root)).then(settled, settled);
    run();
    await vi.waitFor(() => expect(existsSync(join(root, "started"))).toBe(true), { timeout: LONG_ENOUGH_MS });
    expect(await workers.endAll(LONG_ENOUGH_MS)).toBe(true);
    run();
    await wait(SHORT_LIMIT_MS);
    expect(workers.status("codex-cli").hour).toBe(1);
    expect(settled).not.toHaveBeenCalled();
  }, 20_000);

  it("does not wait longer than its limit for a container that will not go", async () => {
    const root = temp();
    const runtime = program(`if (process.argv[2] === "run") { require("node:fs").writeFileSync("started", ""); setInterval(() => {}, 1000); } else setTimeout(() => {}, ${SLOW_REMOVAL_MS});`);
    const container: JobContainer = { runtime: { name: "docker", command: process.execPath, prefix: [runtime] }, settings: DEFAULT_CONTAINER, taskId: "job" };
    const workers = workersFor("");
    void workers.run("codex-cli", "task", { ...runOptions(root), container });
    await vi.waitFor(() => expect(existsSync(join(root, "started"))).toBe(true), { timeout: LONG_ENOUGH_MS });
    expect(await workers.endAll(SHORT_LIMIT_MS)).toBe(false);
  }, 20_000);
});
