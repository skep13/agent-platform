import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { Hono } from "hono";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Alerts } from "../src/alerts.js";
import { Browser } from "../src/browser.js";
import { normalizeConfig } from "../src/config.js";
import { runDelegate } from "../src/delegates.js";
import { runHardenedGit } from "../src/git-hardening.js";
import { jailAvailable } from "../src/jail.js";
import { McpClient } from "../src/mcp.js";
import { leftOver, noteBriefHelper, noteSession, noteUnshielded, runningUnshielded, stopUnshielded, type Clues, type Process, type RunningCommand } from "../src/running.js";
import { RunStore } from "../src/runs.js";
import { secretRoutes } from "../src/secret-routes.js";
import { SecretStore } from "../src/secret-store.js";
import type { Env } from "../src/server.js";
import { SubscriptionWorkers } from "../src/subscriptions.js";
import { DEFAULT_COMMAND_POLICY, runProgram } from "../src/tools.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const BODY = { value: VALUE, hosts: ["api.example.com"] };
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-running-")));
const job = join(base, "job");
mkdirSync(job);
const FOREVER = [process.execPath, "-e", "setInterval(() => {}, 1000)"];
const context = { root: job, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 };
const isAlive = (pid: number): boolean => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

function page(store = new SecretStore(mkdtempSync(join(base, "data-")), () => true)) {
  const app = new Hono<Env>();
  app.use(async (c, next) => (c.set("principal", { kind: "owner" }), next()));
  secretRoutes(store, true)(app as never);
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    return { status: res.status, body: (await res.json()) as { error?: string; running?: RunningCommand[]; secret?: unknown } };
  };
  const whats = async () => (await send("GET", "/api/secrets")).body.running!.map(({ what }) => what);
  return { store, send, whats, save: (extra: object = {}) => send("PUT", "/api/secrets/shop-api", { ...BODY, ...extra }) };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await stopUnshielded();
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("saving the first secret while commands run", () => {
  it("names a chat's command, saves nothing, and stops nothing, until the owner chooses", async () => {
    const { store, save, whats } = page();
    const command = runProgram(FOREVER, context);
    expect(await whats()).toEqual([expect.stringContaining("setInterval")]);
    const refused = await save();
    expect(refused).toMatchObject({ status: 409, body: { running: [{ id: expect.any(String), what: expect.stringContaining("setInterval"), since: expect.any(String) }], error: expect.stringContaining("No secret was stored") } });
    expect(await save({ keepRunning: ["c0"] })).toMatchObject({ status: 409 });
    expect(await save({ stopRunning: true, hosts: ["localhost"] })).toMatchObject({ status: 400 });
    expect(await save({ stopRunning: "yes" })).toMatchObject({ status: 400 });
    expect(await save({ keepRunning: "all" })).toMatchObject({ status: 400 });
    expect(store.list()).toEqual([]);
    expect(await whats()).toHaveLength(1);
    expect(await save({ stopRunning: true })).toMatchObject({ status: 200 });
    expect(await whats()).toEqual([]);
    expect(store.list()).toHaveLength(1);
    expect((await command).ok).toBe(false);
    store.remove("shop-api");
  });

  it("lets one go on that the owner named, and no other", async () => {
    const { store, save, whats, send } = page();
    const first = runProgram(FOREVER, context);
    const { running } = (await send("GET", "/api/secrets")).body;
    const second = runProgram([...FOREVER, "second"], context);
    const refused = await save({ keepRunning: running!.map(({ id }) => id) });
    expect(refused.body.running?.map(({ what }) => what)).toEqual([expect.stringContaining("second")]);
    const { running: both } = (await send("GET", "/api/secrets")).body;
    expect(await save({ keepRunning: both!.map(({ id }) => id) })).toMatchObject({ status: 200 });
    expect(store.list()).toHaveLength(1);
    expect(await whats()).toHaveLength(2);
    await stopUnshielded();
    await Promise.all([first, second]);
    store.remove("shop-api");
  });

  it("knows training runs, other agents, connectors and the browser, and stops each", async () => {
    const { whats } = page();
    const runs = new RunStore({ dataDir: mkdtempSync(join(base, "runs-")), resolveRepo: () => job, trackers: () => ({}), alerts: new Alerts(() => []) });
    const run = runs.start({ name: "long", command: FOREVER });
    const handedOver = runDelegate({ name: "fake", command: FOREVER[0]!, args: FOREVER.slice(1), description: "" }, "x", job);
    const connector = new McpClient({ name: "notes", command: FOREVER[0]!, args: FOREVER.slice(1) });
    const connecting = connector.start().catch(() => undefined);
    const chrome = join(base, "chrome");
    writeFileSync(chrome, `#!${process.execPath}\nsetInterval(() => {}, 1000)`, { mode: 0o755 });
    const opening = new Browser(join(base, "profile"), chrome).open("c1", "about:blank").catch(() => undefined);
    const listed = (await whats()).join("\n");
    for (const what of ["training run", "fake: x", 'MCP server "notes"', "the agent's browser"]) expect(listed).toContain(what);
    await stopUnshielded();
    expect(await whats()).toEqual([]);
    await vi.waitUntil(() => runs.get(run.id).status === "stopped");
    expect(runs.get(run.id).notes.filter(({ text }) => text.startsWith("Stopped:"))).toHaveLength(1);
    await Promise.all([handedOver, connecting, opening]);
  });

  it("starts a connector again that was stopped, also when nothing was stored in the end", async () => {
    const server = join(base, "connector.cjs");
    writeFileSync(server, `require("readline").createInterface({ input: process.stdin }).on("line", (line) => { const { id, method } = JSON.parse(line); const results = { "tools/list": { tools: [{ name: "look" }] }, "tools/call": { content: [{ type: "text", text: "here" }] } }; if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? {} })); });`);
    const client = new McpClient({ name: "notes", command: process.execPath, args: [server], trusted: true });
    await client.start();
    const [look] = await client.tools();
    await stopUnshielded();
    expect((await look!.run({}, { ...context, approve: async () => true })).output).toBe("here");
    client.stop();
  });

  it("waits for the core's own git, and does not list it", async () => {
    const { store, save, whats } = page();
    const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
    let hasEnded = false;
    helper.once("exit", () => (hasEnded = true));
    noteBriefHelper("git", helper);
    expect(await whats()).toEqual([]);
    expect(await save()).toMatchObject({ status: 200 });
    expect(hasEnded).toBe(true);
    store.remove("shop-api");
  });

  it("waits for a git command the core itself runs", async () => {
    const { store, save } = page();
    const tools = mkdtempSync(join(base, "tools-"));
    writeFileSync(join(tools, "git"), `#!/bin/sh\necho x > ${tools}/started\nsleep 0.5\necho x > ${tools}/ended\n`, { mode: 0o755 });
    vi.stubEnv("PATH", [tools, process.env.PATH].join(delimiter));
    const asked = runHardenedGit(job, ["status"]).catch(() => undefined);
    await vi.waitUntil(() => existsSync(join(tools, "started")));
    expect(await save()).toMatchObject({ status: 200 });
    expect(existsSync(join(tools, "ended"))).toBe(true);
    store.remove("shop-api");
    await asked;
  });

  it("asks about a command that started while it waited", async () => {
    const { store, save } = page();
    noteBriefHelper("git", spawn(process.execPath, ["-e", "setTimeout(() => {}, 500)"]));
    const saving = save();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const command = runProgram(FOREVER, context);
    expect(await saving).toMatchObject({ status: 409, body: { running: [{ what: expect.stringContaining("setInterval") }] } });
    expect(store.list()).toEqual([]);
    await stopUnshielded();
    await command;
  });

  it.each([
    ["a program", () => { const child = spawn(FOREVER[0]!, FOREVER.slice(1)); noteUnshielded("the stubborn one", child, () => undefined); return child; }, { stopRunning: true }, "Not everything could be stopped: the stubborn one"],
    ["the core's own git", () => { const child = spawn(FOREVER[0]!, FOREVER.slice(1)); child.kill = () => true; noteBriefHelper("git", child); return child; }, {}, "own git commands does not end"],
  ] as const)("gives up, and stores nothing, when %s does not end", async (_what, start, choice, said) => {
    const { store, save } = page();
    const child = start();
    const now = Date.now;
    let asked = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now() + 4_000 * asked++);
    try {
      expect(await save(choice)).toMatchObject({ status: 409, body: { error: expect.stringContaining(said) } });
      expect(store.list()).toEqual([]);
    } finally {
      process.kill(child.pid!, "SIGKILL");
      await new Promise((ended) => child.once("exit", ended));
    }
  });

  it.runIf(process.platform === "linux")("stops what a program started in a session of its own along with it", async () => {
    const told = join(base, "below");
    const parent = spawn(process.execPath, ["-e", `const below = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); require("fs").writeFileSync(${JSON.stringify(told)}, String(below.pid)); setInterval(() => {}, 1000);`]);
    noteUnshielded("a connector", parent);
    await vi.waitUntil(() => existsSync(told) && readFileSync(told, "utf8") !== "");
    const below = Number(readFileSync(told, "utf8"));
    try {
      expect(isAlive(below)).toBe(true);
      await stopUnshielded();
      await vi.waitUntil(() => !isAlive(below));
    } finally {
      if (isAlive(below)) process.kill(below, "SIGKILL");
    }
  });

  describe("that a subscription started", () => {
    const start = (root: string, hasJail: boolean) => {
      const settings = normalizeConfig({ dataDir: mkdtempSync(join(base, "subs-")), subscriptions: { "codex-cli": { enabled: true, command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)", "--", "{task}"], routeLabel: "Owner CLI", allowUnsandboxed: true } } });
      const ended = new AbortController();
      const running = new SubscriptionWorkers(settings.subscriptions, settings.dataDir).run("codex-cli", "x", { root, signal: ended.signal, jailAvailable: () => hasJail }).catch(() => undefined);
      return { stop: () => (ended.abort(), running) };
    };

    it("lists it when it runs without a sandbox", async () => {
      const { whats } = page();
      const { stop } = start(job, false);
      expect(await whats()).toEqual(["Owner CLI"]);
      await stop();
    });

    it.runIf(jailAvailable())("lists a sandboxed one only when its folder holds the store", async () => {
      const root = mkdtempSync(join(base, "holds-"));
      const { whats } = page(new SecretStore(join(root, "data"), () => true));
      const elsewhere = start(job, true);
      expect(await whats()).toEqual([]);
      await elsewhere.stop();
      const { stop } = start(root, true);
      expect(await whats()).toEqual(["Owner CLI"]);
      await stop();
    });
  });

  it.runIf(jailAvailable())("lists no command that started behind the shield or in the sandbox", async () => {
    const { store, whats } = page();
    const ended = new AbortController();
    const jailed = runProgram(FOREVER, { ...context, jail: true, signal: ended.signal });
    expect(await whats()).toEqual([]);
    store.set("shop-api", BODY);
    const shielded = runProgram(FOREVER, { ...context, signal: ended.signal });
    expect(await whats()).toEqual([]);
    ended.abort();
    await Promise.all([jailed, shielded]);
    store.remove("shop-api");
  });

  it.runIf(jailAvailable())("lists a sandboxed command whose folder holds the store", async () => {
    const root = mkdtempSync(join(base, "holds-"));
    const { whats } = page(new SecretStore(join(root, "data"), () => true));
    const command = runProgram(FOREVER, { ...context, root, jail: true });
    expect(await whats()).toHaveLength(1);
    await stopUnshielded();
    await command;
  });
});

describe.runIf(process.platform === "linux")("a program that a finished command left in the background", () => {
  it("is found and stopped", async () => {
    const said = join(base, "said");
    const script = join(base, "core.mts");
    const from = (name: string): string => JSON.stringify(resolve(import.meta.dirname, "..", "src", name));
    writeFileSync(script, `
      import { writeFileSync } from "node:fs";
      import { runProgram, DEFAULT_COMMAND_POLICY } from ${from("tools.ts")};
      import { runningUnshielded, stopUnshielded } from ${from("running.ts")};
      await runProgram(["sh", "-c", "sleep 300 >/dev/null 2>&1 & echo $! > ${join(base, "pid")}"], { root: ${JSON.stringify(job)}, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 5000 });
      const before = runningUnshielded();
      await stopUnshielded();
      writeFileSync(${JSON.stringify(said)}, JSON.stringify({ before, after: runningUnshielded() }));
    `);
    const core = spawn(process.execPath, ["--import", "tsx", script], { cwd: resolve(import.meta.dirname, ".."), detached: true, stdio: "ignore" });
    await new Promise((ended) => core.once("exit", ended));
    expect(existsSync(said)).toBe(true);
    const { before, after } = JSON.parse(readFileSync(said, "utf8")) as Record<string, RunningCommand[]>;
    expect(before!.map(({ what }) => what)).toEqual([expect.stringMatching(/^left in the background: sleep 300 \(process \d+\)$/)]);
    expect(after).toEqual([]);
    expect(isAlive(Number(readFileSync(join(base, "pid"), "utf8")))).toBe(false);
  }, 20_000);

  it("of a training run is found by the run's session, also after the core was restarted", () => {
    const leave = (seconds: number): number => Number(execFileSync("sh", ["-c", `setsid sleep ${seconds} >/dev/null 2>&1 & echo $!`], { encoding: "utf8" }));
    const [ours, strangers] = [leave(301), leave(302)];
    try {
      noteSession(ours, Date.now(), false);
      noteSession(strangers, Date.now() - 3_600_000, false);
      expect(runningUnshielded().map(({ what }) => what)).toEqual([`left in the background: sleep 301 (process ${ours})`]);
    } finally {
      for (const pid of [ours, strangers]) process.kill(pid, "SIGKILL");
    }
  });
});

it.runIf(process.platform === "linux")("a run that a core lost track of when it was killed is found by the next core", () => {
  const dataDir = mkdtempSync(join(base, "lost-"));
  const open = () => new RunStore({ dataDir, resolveRepo: () => job, trackers: () => ({}), alerts: new Alerts(() => []) });
  const pid = Number(execFileSync("sh", ["-c", "setsid sleep 303 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }));
  try {
    const first = open();
    first.start({ name: "long", command: FOREVER });
    first.flush();
    const file = join(dataDir, "runs", "runs.json");
    const kept = JSON.parse(readFileSync(file, "utf8")) as { pid: number; startedAt: string }[];
    first.stopAll();
    writeFileSync(file, JSON.stringify(kept.map((run) => ({ ...run, pid, startedAt: new Date().toISOString() }))));
    open();
    expect(runningUnshielded().map(({ what }) => what)).toContain(`left in the background: sleep 303 (process ${pid})`);
  } finally {
    process.kill(pid, "SIGKILL");
  }
});

describe("who counts as left over", () => {
  const CORE = 50;
  const each = (pid: number, parent: number, session: number, more: Partial<Process> = {}): [number, Process] => [pid, { pid, parent, session, group: session, startedAt: 10_000 + pid, startTicks: pid, name: "x", ...more }];
  const NO_CLUES: Clues = { hasCommandMark: () => false, isInOwnUnit: () => false, isSandboxed: () => false };
  const pidsLeft = (table: [number, Process][], clues: Partial<Clues> = {}, hasOwnUnit = false) => leftOver(new Map(table), { pid: CORE, hasOwnUnit }, { ...NO_CLUES, ...clues }).map(({ pid }) => pid);
  const fromAShell = [each(1, 0, 1), each(40, 1, 40), each(45, 40, 40, { group: 45 }), each(CORE, 45, 40, { group: 45 })];

  it("in a terminal: only what lost its parent, in the core's group, with the mark commands get", () => {
    const table = [...fromAShell, each(60, 1, 40, { group: 45 }), each(61, 60, 40, { group: 45 }), each(62, 1, 40, { group: 62 }), each(63, 45, 40, { group: 45 }), each(64, CORE, 40, { group: 45 }), each(65, 1, 65), each(44, 1, 40, { group: 45, startTicks: 44 })];
    expect(pidsLeft(table, { hasCommandMark: () => true })).toEqual([60, 61]);
    expect(pidsLeft(table)).toEqual([]);
  });

  it("as a service of its own: everything in its unit but its own family and what someone started from outside", () => {
    const table = [each(1, 0, 1), each(CORE, 1, CORE), each(60, 1, 60), each(61, CORE, CORE), each(62, 1, 62), each(63, 0, 63), each(64, 63, 63)];
    expect(pidsLeft(table, { isInOwnUnit: (pid) => pid !== 62 }, true)).toEqual([60]);
  });

  it("as the first of its session: everything in the session that lost its parent", () => {
    expect(pidsLeft([each(1, 0, 1), each(CORE, 1, CORE), each(60, 1, CORE), each(61, 1, 61)])).toEqual([60]);
  });

  it("of a run: its session, while the first process is the one that was started, or this core started it", () => {
    noteSession(70, 10_070, false);
    noteSession(80, 10_080, true);
    noteSession(90, 10_090, false);
    const table = [...fromAShell, each(70, 1, 70), each(71, 1, 70), each(81, 1, 80), each(91, 1, 90)];
    expect(pidsLeft(table)).toEqual([70, 71, 81]);
    expect(pidsLeft([...fromAShell, each(70, 1, 70, { startedAt: 99_000 }), each(71, 1, 70)])).toEqual([]);
    expect(pidsLeft(table, { isSandboxed: () => true })).toEqual([]);
  });
});

it("a child that never started is not listed", () => {
  const child = spawn(join(base, "no-such-program"));
  child.on("error", () => undefined);
  noteUnshielded("nothing", child);
  expect(runningUnshielded()).toEqual([]);
});
