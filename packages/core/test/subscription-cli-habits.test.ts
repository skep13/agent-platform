import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_SUBSCRIPTIONS } from "../src/subscription-config.js";
import { SubscriptionWorkers } from "../src/subscriptions.js";
import { TaskStore, type Task } from "../src/tasks.js";

vi.mock("../src/jail.js", async (original) => ({ ...await original<object>(), jailAvailable: () => false }));

const temp = () => mkdtempSync(join(tmpdir(), "annex-cli-habits-"));

const OPENCODE = `
const [, , mode, own, end, task] = process.argv;
if (mode !== "run" || own !== "--standalone" || end !== "--") process.exit(64);
require("node:fs").writeFileSync("file.txt", "after\\n");
process.stderr.write("> build\\n");
process.stdout.write("Done: " + task);`;

const ARTYCODE = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const task = args.find((arg) => arg.startsWith("-p")).slice(2).replace(/^=/, "");
if (task.startsWith("/") || task === "?") process.exit(1);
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

describe("opencode", () => {
  it("is refused when its work could go to the background service, out of reach of a stop", () => {
    const withArgs = (args: string[]) => () => normalizeConfig({ subscriptions: { opencode: { args } } });
    expect(withArgs(["run", "--", "{task}"])).toThrow(/--standalone/);
    expect(withArgs(["run", "--", "--standalone", "{task}"])).toThrow(/--standalone/);
    expect(withArgs(["run", "--standalone", "--", "{task}"])).not.toThrow();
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

describe("ArtyCode", () => {
  it.each(["!touch x", "# Fix the page\nmore", "/init", "?", "=x"])("gets the task %j as a request, not as one of its chat commands", async (task) => {
    const root = temp();
    expect(await workersFor("artycode").run("artycode", task, runOptions(root))).toBe(`Asked: ${task}`);
    expect(existsSync(join(root, "command-ran")) || existsSync(join(root, "ARTY.md"))).toBe(false);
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
