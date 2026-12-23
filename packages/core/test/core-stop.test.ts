import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

function homeWithWorker(): string {
  const home = temp();
  const worker = { enabled: true, command: process.execPath, args: ["-e", HANGING_CLI], allowUnsandboxed: true };
  writeFileSync(join(home, "config.yaml"), JSON.stringify({ server: { port: 0, auth: "token" }, dataDir: "./data", tasks: { workspace: workspace(home) }, subscriptions: { "codex-cli": worker } }));
  return home;
}

function startCore(home: string) {
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files" },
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

async function coreWithWorker() {
  const home = homeWithWorker();
  const core = startCore(home);
  const url = await core.ready();
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
  await fetch(`${url}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ prompt: "Fix code", skill: "code", review: false }) });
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
