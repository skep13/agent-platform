import { execFileSync, spawn } from "node:child_process";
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

async function coreWithWorker() {
  const home = temp();
  const config = join(home, "config.yaml");
  const worker = { enabled: true, command: process.execPath, args: ["-e", HANGING_CLI], allowUnsandboxed: true };
  writeFileSync(config, JSON.stringify({ server: { port: 0, auth: "token" }, dataDir: "./data", tasks: { workspace: workspace(home) }, subscriptions: { "codex-cli": worker } }));
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: config, ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files" },
  });
  const exit = new Promise<number | null>((done) => child.on("close", done));
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exit;
  });
  const url = await new Promise<string>((found, failed) => {
    let output = "";
    child.stderr.on("data", (d: Buffer) => (output += d.toString("utf8")));
    child.stdout.on("data", (d: Buffer) => {
      output += d.toString("utf8");
      const ready = /^annex-ready (\S+)$/m.exec(output);
      if (ready) found(ready[1]!);
    });
    child.on("close", () => failed(new Error(`the core stopped before it was ready: ${output}`)));
  });
  const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
  await fetch(`${url}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ prompt: "Fix code", skill: "code", review: false }) });
  const sandboxes = join(home, ".annex", "sandboxes");
  const beats = () => {
    const files = existsSync(sandboxes) ? readdirSync(sandboxes, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith("beats")) : [];
    return files.reduce((sum, name) => sum + statSync(join(sandboxes, name)).size, 0);
  };
  await vi.waitFor(() => expect(beats()).toBeGreaterThan(0), { timeout: START_MS, interval: BEAT_MS });
  return { child, exit, beats, stored: () => JSON.parse(readFileSync(join(home, "data", "tasks.json"), "utf8")) as { status: string; events: { type: string }[] }[] };
}

describe("an ordinary stop of the core", () => {
  it.each(process.platform === "win32" ? ["closed stdin"] : ["closed stdin", "SIGTERM"])("ends the worker it was running first, on %s", async (how) => {
    const { child, exit, beats, stored } = await coreWithWorker();
    if (how === "SIGTERM") child.kill("SIGTERM");
    else child.stdin.end();
    expect(await exit).toBe(0);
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
