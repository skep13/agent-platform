import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { descendantsOf, markedInProc, processTable, WORKER_MARK } from "../src/process-tree.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_SUBSCRIPTIONS } from "../src/subscription-config.js";
import { SubscriptionWorkers } from "../src/subscriptions.js";
import { TaskStore, type Task } from "../src/tasks.js";

vi.mock("../src/jail.js", async (original) => ({ ...await original<object>(), jailAvailable: () => false }));

const BEAT_MS = 50;
const GIVES_UP_MS = 20_000;
const TIME_LIMIT_MS = 3000;
const temp = () => mkdtempSync(join(tmpdir(), "annex-cli-habits-"));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DETACHED_COMMAND = `setInterval(() => require("node:fs").appendFileSync("beats", "."), ${BEAT_MS}); setTimeout(() => process.exit(), ${GIVES_UP_MS});`;

const OPENCODE = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
if (process.argv[2] === "serve") {
  spawn(process.execPath, ["-e", ${JSON.stringify(DETACHED_COMMAND)}], { detached: true, stdio: "ignore" });
  process.stdin.on("end", () => process.exit()).resume();
} else {
  const [, , mode, own, end, task] = process.argv;
  if (mode !== "run" || own !== "--standalone" || end !== "--") process.exit(64);
  if (task === "hang") spawn(process.execPath, [__filename, "serve"], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  else { fs.writeFileSync("file.txt", "after\\n"); process.stderr.write("> build\\n"); process.stdout.write("Done: " + task); }
}`;

const ARTYCODE = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
const task = args.find((arg) => arg.startsWith("-p")).slice(2).replace(/^=/, "");
if (task === "hang") { spawn(process.execPath, ["-e", ${JSON.stringify(DETACHED_COMMAND)}], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1000); }
else if (task.startsWith("/") || task === "?") process.exit(1);
else if (task.startsWith("!")) fs.writeFileSync("command-ran", task.slice(1));
else if (task.startsWith("#")) fs.writeFileSync("ARTY.md", task.slice(1));
else {
  fs.writeFileSync("file.txt", "after\\n");
  if (args[args.indexOf("--rules") + 1] !== "off") { fs.mkdirSync(".arty", { recursive: true }); fs.writeFileSync(".arty/history.md", "## entry"); }
  process.stdout.write("Asked:" + task);
}`;

const STAND_INS = { opencode: OPENCODE, artycode: ARTYCODE };
type StandIn = keyof typeof STAND_INS;

function configFor(id: StandIn, extra: Record<string, unknown> = {}) {
  const script = join(temp(), `${id}.cjs`);
  writeFileSync(script, STAND_INS[id]);
  const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { [id]: { enabled: true, command: process.execPath, args: [script, ...DEFAULT_SUBSCRIPTIONS[id].args], allowUnsandboxed: true, ...extra } } });
  return cfg;
}

function workersFor(id: StandIn, extra: Record<string, unknown> = {}): SubscriptionWorkers {
  const cfg = configFor(id, extra);
  return new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
}

const beats = (root: string) => (existsSync(join(root, "beats")) ? statSync(join(root, "beats")).size : 0);

async function expectNoMoreWork(root: string): Promise<void> {
  const atStop = beats(root);
  expect(atStop).toBeGreaterThan(0);
  await wait(BEAT_MS * 8);
  expect(beats(root)).toBe(atStop);
}

const runOptions = (root: string, signal = new AbortController().signal) => ({ root, signal, jailAvailable: () => false });

function repo(): string {
  const path = temp();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: path });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "file.txt"), "before\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  return path;
}

async function settled(store: TaskStore, id: string): Promise<Task> {
  await vi.waitFor(() => expect(["queued", "running"]).not.toContain(store.get(id)!.status), { timeout: 60_000 });
  return store.get(id)!;
}

async function storeFor(id: StandIn): Promise<TaskStore> {
  const cfg = configFor(id);
  const registry = new Registry(cfg);
  await registry.refresh();
  return new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace: repo(), turn: async () => { throw new Error("No model turn allowed"); } });
}

describe("work a CLI starts in a process group of its own", () => {
  it.each(["opencode", "artycode"] as const)("ends with the run when the owner stops %s", async (id) => {
    const root = temp();
    const controller = new AbortController();
    const outcome = workersFor(id).run(id, "hang", runOptions(root, controller.signal)).then(() => "finished", (error: Error) => error.message);
    await vi.waitFor(() => expect(beats(root)).toBeGreaterThan(0), { timeout: 10_000 });
    controller.abort();
    expect(await outcome).toMatch(/stopped/);
    await expectNoMoreWork(root);
  }, 20_000);

  it("ends with the run at the time limit", async () => {
    const root = temp();
    await expect(workersFor("opencode", { maxRunTimeMs: TIME_LIMIT_MS }).run("opencode", "hang", runOptions(root))).rejects.toThrow(/time limit/);
    await expectNoMoreWork(root);
  }, 20_000);

  it.skipIf(process.platform === "win32")("is found by the process list of each system", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    try {
      for (const system of [process.platform, "darwin"] as const) expect(descendantsOf([process.pid], processTable(system).parents())).toContain(child.pid);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

describe("work a CLI leaves behind", () => {
  const LEAVES_A_LOOP = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(DETACHED_COMMAND)}], { detached: true, stdio: "ignore" }).unref();`;
  const worker = (source: string, extra: Record<string, unknown> = {}) => {
    const script = join(temp(), "cli.cjs");
    writeFileSync(script, source);
    return workersFor("artycode", { args: [script], ...extra });
  };

  it.runIf(process.platform === "linux")("ends with a stop, also when what started it has gone", async () => {
    const root = temp();
    const controller = new AbortController();
    const source = `require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(LEAVES_A_LOOP)}]); setInterval(() => {}, 1000);`;
    const outcome = worker(source).run("artycode", "task", runOptions(root, controller.signal)).catch((error: Error) => error.message);
    await vi.waitFor(() => expect(beats(root)).toBeGreaterThan(0), { timeout: 10_000 });
    controller.abort();
    expect(await outcome).toMatch(/stopped/);
    await expectNoMoreWork(root);
  }, 20_000);

  it.runIf(process.platform === "linux")("ends when the CLI finishes by itself", async () => {
    const root = temp();
    const source = `${LEAVES_A_LOOP} const wait = setInterval(() => { if (require("node:fs").existsSync("beats")) { clearInterval(wait); process.stdout.write("done"); } }, 20);`;
    expect(await worker(source).run("artycode", "task", runOptions(root))).toBe("done");
    await expectNoMoreWork(root);
  }, 20_000);

  it.runIf(process.platform === "linux")("adds nothing to the answer once the CLI has finished", async () => {
    const late = `setTimeout(() => process.stdout.write(" late"), ${BEAT_MS * 6})`;
    const source = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(late)}], { detached: true, stdio: ["ignore", "inherit", "ignore"] }).unref(); process.stdout.write("done");`;
    expect(await worker(source).run("artycode", "task", runOptions(temp()))).toBe("done");
  });

  it.runIf(process.platform === "linux")("is found by its mark, among this user's processes only", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env: { ...process.env, [WORKER_MARK]: "one" }, stdio: "ignore" });
    try {
      await vi.waitFor(() => expect(markedInProc("one")).toEqual([child.pid]));
      expect(markedInProc("on")).toEqual([]);
      expect(markedInProc("one", process.getuid!() + 1)).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it.skipIf(process.platform === "win32")("is ended without a signal to the number the finished CLI had", async () => {
    const kill = vi.spyOn(process, "kill");
    try {
      const pid = Number(await worker("process.stdout.write(String(process.pid))").run("artycode", "task", runOptions(temp())));
      const targets = kill.mock.calls.map(([target]) => target);
      expect(targets).toContain(-pid);
      expect(targets).not.toContain(pid);
    } finally {
      kill.mockRestore();
    }
  });
});

describe("opencode", () => {
  const problemWith = (args: string[], command = "opencode") => {
    const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { opencode: { enabled: true, command, args } } });
    return new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir).problems().join();
  };

  it.each([
    [["run"]],
    [["run", "--"]],
    [["run", "--", "--standalone"]],
    [["--print-logs", "run", "--"]],
    [["--standalone", "run", "--"]],
    [["run", "--standalone", "--standalone=false", "--"]],
    [["run", "--standalone", "false", "--"]],
    [["--", "run"]],
    [["RUN", "--"]],
    [["Run", "--standalone=false", "--"]],
  ])("is refused with %j, when its work could go to the background service, out of reach of a stop", (args) => {
    expect(problemWith([...args, "{task}"])).toMatch(/must have "--standalone" after "run"/);
  });

  it.each([
    [["run", "--standalone", "--"]],
    [["run", "--standalone=true", "--"]],
    [["run", "--standalone", "-m", "a/b", "--agent", "build", "--title=--auto", "--format", "json", "--thinking", "--log-level", "DEBUG", "-f", "rules.md", "--"]],
    [["--print-logs", "run", "--model", "a/b", "--standalone", "--"]],
  ])("is accepted with %j, which gives the run its own server", (args) => {
    expect(problemWith([...args, "{task}"])).toBe("");
  });

  it.each([
    "--server", "--server=http://10.0.0.5:4096", "--auto", "--auto=true", "--continue", "-c", "--session", "-s", "--fork", "--share", "--worktree", "-w", "--no-standalone", "--no-standalone=true", "-cm", "--made-up",
  ])("is refused with %s wherever it stands, and the message names it", (option) => {
    const named = new RegExp(`has "${option.split("=")[0]}", which is not one of the options`);
    for (const args of [["run", "--standalone", option], ["run", option, "x", "--standalone"], ["run", "--standalone", "--title", option], [option, "run", "--standalone"]]) expect(problemWith([...args, "--", "{task}"]), args.join(" ")).toMatch(named);
    for (const run of ["run", "RUN"]) expect(problemWith([option, run, "--standalone", "--", "{task}"], "/usr/local/bin/oc"), run).toMatch(named);
    expect(problemWith(["RUN", "--standalone", option, "--", "{task}"], "oc")).toMatch(named);
    expect(problemWith(["opencode-ai", option, "run", "--standalone", "--", "{task}"], "npx")).toMatch(named);
    for (const task of [["--", "{task}"], []]) expect(problemWith(["exec", "--", "opencode", option, "run", "--standalone", ...task], "npm")).toMatch(named);
    expect(problemWith([option, "--", "{task}"], "/usr/bin/opencode")).toMatch(named);
    expect(problemWith([option, "--title", "opencode", "run", "--standalone", "--", "{task}"], "oc")).toMatch(named);
  });

  it("does not repeat the value of a refused option, and leaves alone what is part of the task", () => {
    expect(problemWith(["run", "--standalone", "--server=http://me:hidden@10.0.0.5", "--", "{task}"])).not.toContain("hidden");
    expect(problemWith(["opencode-ai", "run", "--standalone", "--", "--auto", "{task}"], "npx")).toBe("");
  });

  it.each([
    ["npx", ["--yes", "opencode-ai", "run", "--standalone", "--", "{task}"]],
    ["npx", ["-y", "opencode-ai", "run", "--standalone", "--", "{task}"]],
    ["C:\\node\\npx.cmd", ["--yes", "opencode-ai", "run", "--standalone", "--model", "a/b", "--", "{task}"]],
    ["npx", ["--yes", "opencode-ai", "run", "--standalone"]],
    ["npx", ["opencode-ai", "run", "--standalone", "--", "{task}"]],
    ["npm", ["exec", "--", "opencode", "run", "--standalone", "--", "{task}"]],
    ["npm", ["run", "oc", "--", "run", "--standalone", "--", "{task}"]],
    ["oc", ["run", "--standalone", "--title={task}"]],
  ])("is accepted when %s starts it with %j", (command, args) => {
    expect(problemWith(args, command)).toBe("");
  });

  const A_YES = /has "(--yes|-y)", which is not one of the options/;
  const AN_OPEN_TASK = /must put "--" before a \{task\} argument/;
  const NO_OWN_SERVER = /must have "--standalone" after "run"/;
  it.each([
    ["npx", ["--yes", "--yes", "opencode-ai", "run", "--standalone", "--", "{task}"], A_YES],
    ["npx", ["--yes", "-y", "opencode-ai", "run", "--standalone", "--", "{task}"], A_YES],
    ["npx", ["opencode-ai", "--yes", "run", "--standalone", "--", "{task}"], A_YES],
    ["npx", ["--yes", "opencode-ai", "run", "--standalone", "-y", "--", "{task}"], A_YES],
    ["npx", ["--yes=true", "opencode-ai", "run", "--standalone", "--", "{task}"], A_YES],
    ["opencode", ["--yes", "run", "--standalone", "--", "{task}"], A_YES],
    ["npm", ["--yes", "exec", "--", "opencode", "run", "--standalone", "--", "{task}"], A_YES],
    ["npx-like", ["--yes", "opencode-ai", "run", "--standalone", "--", "{task}"], A_YES],
    ["npx", ["--yes", "--auto", "opencode-ai", "run", "--standalone", "--", "{task}"], /has "--auto"/],
    ["npx", ["--yes", "opencode-ai", "run", "--standalone", "--auto", "--", "{task}"], /has "--auto"/],
    ["npx", ["--yes", "opencode-ai", "run", "--", "{task}"], NO_OWN_SERVER],
    ["npx", ["--yes", "opencode-ai", "run", "--standalone", "{task}"], AN_OPEN_TASK],
    ["npx", ["--yes", "--", "opencode-ai", "run", "--standalone", "{task}"], AN_OPEN_TASK],
    ["npm", ["exec", "--", "opencode", "run", "--standalone", "{task}"], AN_OPEN_TASK],
    ["npm", ["run", "oc", "--", "run", "--standalone", "{task}"], AN_OPEN_TASK],
    ["npm", ["run", "oc", "--", "--auto", "run", "--standalone", "--", "{task}"], /has "--auto"/],
    ["npm", ["exec", "opencode", "run", "--standalone", "--", "{task}"], NO_OWN_SERVER],
    ["npm", ["exec", "opencode", "run", "--standalone", "--", "--", "{task}"], NO_OWN_SERVER],
    ["env", ["npm", "exec", "opencode", "run", "--standalone", "--", "{task}"], NO_OWN_SERVER],
    ["oc", ["--", "run", "--standalone", "{task}"], AN_OPEN_TASK],
    ["oc", ["run", "--standalone", "{task} and more"], AN_OPEN_TASK],
    ["oc", ["run", "--standalone", "{task}", "--", "{task}"], AN_OPEN_TASK],
    ["oc", ["run", "--standalone", "--title", "--", "{task}"], AN_OPEN_TASK],
  ])("is refused when %s starts it with %j", (command, args, reason) => {
    expect(problemWith(args, command)).toMatch(reason);
  });

  it("changes the job's own worktree with the default arguments, and says only its answer", async () => {
    const store = await storeFor("opencode");
    const task = await settled(store, store.create("-c \"two\"\nlines", { skill: "code", review: false }).id);
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toMatch(/^Done: -c "two"\nlines\n/);
    expect(task.result).not.toContain("> build");
    expect(task.events).toContainEqual(expect.objectContaining({ type: "diff", files: ["M file.txt"] }));
  }, 20_000);
});

describe("any worker's task argument", () => {
  const CLAUDE_KEEPS = ["--setting-sources", "user", "--strict-mcp-config"];
  const problemWith = (id: "claude-code" | "codex-cli", command: string, args: string[]) => {
    const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { [id]: { enabled: true, command, args } } });
    return new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir).problems().join();
  };

  it.each([
    ["npm", ["exec", "--", "codex", "exec", "{task}"]],
    ["npm", ["exec", "codex", "exec", "--", "{task}"]],
    ["npx", ["--", "codex", "exec", "{task}"]],
    ["npx", ["--yes", "--", "codex", "exec", "{task}"]],
    ["npx", ["-p", "@openai/codex", "--", "codex", "exec", "{task}"]],
    ["codex", ["exec", "{task}!"]],
    ["codex", ["exec", "--{task}"]],
    ["codex", ["exec", "{task}", "--", "{task}"]],
  ])("is refused with %s %j, where a task that starts with -- would be an option", (command, args) => {
    expect(problemWith("codex-cli", command, args)).toMatch(/must put "--" before a \{task\} argument/);
  });

  it.each([
    ["npm", ["exec", "--", "codex", "exec", "--", "{task}"]],
    ["npx", ["codex", "exec", "--", "{task}"]],
    ["npx", ["--no", "codex", "exec", "--", "{task}"]],
    ["npx", ["--package=@openai/codex", "codex", "exec", "--", "{task}"]],
    ["codex", ["exec", "Do this: {task}"]],
    ["codex", ["exec", "--prompt={task}"]],
    ["npm", ["exec", "--", "codex", "exec", "-"]],
  ])("is accepted with %s %j", (command, args) => {
    expect(problemWith("codex-cli", command, args)).toBe("");
  });

  it("does not count options that npm keeps for itself as given to Claude Code", () => {
    expect(problemWith("claude-code", "npm", ["exec", "--", "claude", "-p", ...CLAUDE_KEEPS])).toBe("");
    expect(problemWith("claude-code", "npm", ["exec", "claude", "-p", ...CLAUDE_KEEPS])).toMatch(/must keep "--setting-sources user"/);
  });
});

describe("ArtyCode", () => {
  it.each(["!touch x", "# Fix the page\nmore", "/init", "?", "=x"])("gets the task %j as a request, not as one of its chat commands", async (task) => {
    const root = temp();
    expect(await workersFor("artycode").run("artycode", task, runOptions(root))).toBe(`Asked: ${task}`);
    expect(existsSync(join(root, "command-ran")) || existsSync(join(root, "ARTY.md"))).toBe(false);
  });

  it("gets such a task as a request on stdin too", async () => {
    const script = join(temp(), "stdin.cjs");
    const root = temp();
    const echo = join(root, "echo.json");
    writeFileSync(script, `let input = ""; process.stdin.on("data", (d) => input += d).on("end", () => require("node:fs").writeFileSync(${JSON.stringify(echo)}, JSON.stringify(input)));`);
    await workersFor("artycode", { args: [script] }).run("artycode", "!touch x", runOptions(root));
    expect(JSON.parse(readFileSync(echo, "utf8"))).toBe(" !touch x");
  });

  it("gets any other task unchanged", async () => {
    expect(await workersFor("artycode").run("artycode", "--version \"it's\"\n{task}", runOptions(temp()))).toBe("Asked:--version \"it's\"\n{task}");
  });

  it("leaves no notes of its own in the worktree, which would refuse the next pass", async () => {
    const store = await storeFor("artycode");
    const first = await settled(store, store.create("Fix code", { skill: "code", review: false }).id);
    expect(first.events).toContainEqual(expect.objectContaining({ type: "diff", files: ["M file.txt"] }));
    store.message(first.id, "one more pass");
    const second = await settled(store, first.id);
    const phases = second.events.flatMap((event) => (event.type === "subscription" ? [event.phase] : []));
    expect(phases).toEqual(["started", "finished", "started", "finished"]);
  }, 20_000);
});
