import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { ChatService } from "../src/chat-service.js";
import { DEFAULT_CONTAINER, detectRuntime, loadInstanceId, NO_CONTAINER_GIT, removeLeftoverContainers, runArgs, type ContainerRuntime, type ContainerSettings, type JobContainer } from "../src/containers.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskOptions } from "../src/tasks.js";
import { jailAvailable, NO_JAIL } from "../src/jail.js";
import { DEFAULT_COMMAND_POLICY, TOOLS, type ToolContext } from "../src/tools.js";

const sandbox = vi.hoisted(() => ({ forceMissing: false }));
vi.mock("../src/jail.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/jail.js")>();
  return { ...real, jailAvailable: () => !sandbox.forceMissing && real.jailAvailable() };
});

const FAKE_RUNTIME = fileURLToPath(new URL("./fixtures/fake-runtime.mjs", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-ctr-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "make.js"), 'require("fs").writeFileSync("made.txt", String(process.env.HOME));\n');
  writeFileSync(join(dir, "hang.js"), 'require("fs").writeFileSync("pid.txt", String(process.pid));\nsetTimeout(() => {}, 60000);\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

function fakeRuntime(): { runtime: ContainerRuntime; calls: () => string[][] } {
  const state = mkdtempSync(join(tmpdir(), "annex-ctr-state-"));
  mkdirSync(join(state, "running"), { recursive: true });
  const log = join(state, "calls.jsonl");
  return {
    runtime: { name: "docker", command: process.execPath, prefix: [FAKE_RUNTIME, state] },
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []),
  };
}

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

const script = (commands: string[]): TurnFn => async (req) => {
  const results = req.messages.filter((m) => m.role === "tool").length;
  if (results < commands.length) return call("run_command", { command: commands[results] });
  return { content: "Done.", toolCalls: [] };
};

async function setup(opts: { commands: string[]; runtime: ContainerRuntime | null; settings?: (workspaceName: string) => Partial<ContainerSettings>; instance?: string }) {
  const workspace = repo();
  const cfg = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  const chat: ChatFn = async () => '{"verdict":"approve","notes":"ok"}';
  const store = new TaskStore(reg, chat, mkdtempSync(join(tmpdir(), "annex-ctr-data-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 2, maxConcurrency: 1 }, {
    turn: script(opts.commands),
    workspace,
    sandboxDir: mkdtempSync(join(tmpdir(), "annex-ctr-sbx-")),
    container: { ...DEFAULT_CONTAINER, ...opts.settings?.(workspace.split(/[\\/]/).pop()!) },
    detectRuntime: async () => opts.runtime,
    instance: opts.instance,
  });
  return { store, workspace };
}

const until = async <T>(fn: () => T | undefined | false, tries = 1000): Promise<T> => {
  for (let i = 0; i < tries; i++) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

const settled = (store: TaskStore, id: string) => until(() => (["queued", "running"].includes(store.get(id)!.status) ? undefined : store.get(id)!));
const worktreeOf = (t: Task) => (t.events.find((e) => e.type === "sandbox") as { path: string }).path;
const containerEvent = (t: Task) => t.events.find((e) => e.type === "container");
const CODE: TaskOptions = { skill: "code", review: false, interactive: true };
const UNWATCHED: TaskOptions = { skill: "code", review: false };

describe("containers left from before a restart", () => {
  const ON = { ...DEFAULT_CONTAINER, enabled: true };

  it("are removed when the service starts, only the ones this core made", async () => {
    const fake = fakeRuntime();
    const state = fake.runtime.prefix[1]!;
    const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const gone = new Promise((r) => sleeper.on("exit", r));
    const plant = (name: string, pid: number, labels: string[]) => writeFileSync(join(state, "running", name), JSON.stringify({ pid, labels }));
    plant("annex-old-1", sleeper.pid!, ["annex.task=old-task", "annex.instance=mine"]);
    plant("annex-other-core", 0, ["annex.task=t", "annex.instance=theirs"]);
    plant("annex-unlabelled", 0, ["annex.task=t"]);
    plant("someone-else", 0, ["other=1"]);
    expect(await removeLeftoverContainers(ON, "mine", async () => fake.runtime)).toEqual(["annex-old-1"]);
    await gone;
    expect(readdirSync(join(state, "running")).sort()).toEqual(["annex-other-core", "annex-unlabelled", "someone-else"]);
    expect(fake.calls()).toContainEqual(["ps", "-aq", "--filter", "label=annex.instance=mine"]);
    expect(await removeLeftoverContainers(ON, "mine", async () => null)).toEqual([]);
  });

  it("does not look for a container runtime at all when containers are off", async () => {
    let probed = 0;
    const detect = async () => (probed++, null);
    expect(await removeLeftoverContainers(DEFAULT_CONTAINER, "mine", detect)).toEqual([]);
    expect(probed).toBe(0);
    await removeLeftoverContainers({ ...DEFAULT_CONTAINER, repos: ["api"] }, "mine", detect);
    expect(probed).toBe(1);
  });

  it("labels each job's container with this core's id, which stays the same across restarts", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "annex-ctr-id-"));
    const id = loadInstanceId(dataDir);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(loadInstanceId(dataDir)).toBe(id);
    expect(runArgs({ runtime: { name: "docker", command: "docker", prefix: [] }, settings: DEFAULT_CONTAINER, taskId: "t1", instance: id }, "/w", "n", ["ls"])).toContain(`annex.instance=${id}`);
    const fake = fakeRuntime();
    const { store } = await setup({ commands: ["node make.js"], runtime: fake.runtime, instance: id });
    await settled(store, store.create("make it", { ...CODE, container: true }).id);
    expect(fake.calls().find((c) => c[0] === "run")).toContain(`annex.instance=${id}`);
  });
});

describe("the container a job's commands run in", () => {
  const job: JobContainer = { runtime: { name: "docker", command: "docker", prefix: [] }, settings: DEFAULT_CONTAINER, taskId: "0b0c8f2e-5f2a" };

  it("mounts only the worktree, cuts the network, limits CPU and memory, and keeps the host home out", () => {
    const args = runArgs(job, "/srv/sandboxes/abc", "annex-abc-1", ["npm", "test"]);
    expect(args.slice(0, 3)).toEqual(["run", "--rm", "--name"]);
    expect(args.join(" ")).toContain("--network none");
    expect(args.join(" ")).toContain("--cpus 2 --memory 2g");
    expect(args.join(" ")).toContain("--cap-drop ALL --security-opt no-new-privileges --read-only");
    expect(args).toContain("type=bind,source=/srv/sandboxes/abc,target=/work");
    expect(args.filter((a) => a.startsWith("type=bind"))).toHaveLength(1);
    expect(args).toContain("HOME=/tmp");
    expect(args).toContain("annex.task=0b0c8f2e-5f2a");
    expect(args.slice(-3)).toEqual(["node:22-bookworm-slim", "npm", "test"]);
  });

  it("lets the network in only when the settings say so, and uses keep-id on podman", () => {
    const open = runArgs({ ...job, settings: { ...DEFAULT_CONTAINER, network: true } }, "/w", "n", ["ls"]);
    expect(open).not.toContain("none");
    const podman = runArgs({ ...job, runtime: { name: "podman", command: "podman", prefix: [] } }, "/w", "n", ["ls"]);
    expect(podman).toContain("--userns=keep-id");
    expect(podman).not.toContain("--user");
  });

  it("finds Docker first, then Podman, or nothing", async () => {
    const probe = (present: string[]) => async (command: string) => present.includes(command);
    expect((await detectRuntime("auto", probe(["docker", "podman"])))?.name).toBe("docker");
    expect((await detectRuntime("auto", probe(["podman"])))?.name).toBe("podman");
    expect(await detectRuntime("auto", probe([]))).toBeNull();
    expect(await detectRuntime("podman", probe(["docker"]))).toBeNull();
  });

  it("checks the container settings in config", () => {
    expect(normalizeConfig({ tasks: { container: { enabled: true, image: "alpine:3", cpus: 1.5, memory: "512m" } } }).tasks.container).toMatchObject({ enabled: true, image: "alpine:3", cpus: 1.5, network: false });
    expect(() => normalizeConfig({ tasks: { container: { runtime: "lxc" } } })).toThrow(/runtime must be/);
    expect(() => normalizeConfig({ tasks: { container: { memory: "lots" } } })).toThrow(/memory must be/);
    expect(() => normalizeConfig({ tasks: { container: { image: "--privileged" } } })).toThrow(/image must be/);
    expect(() => normalizeConfig({ tasks: { container: { cpus: 0 } } })).toThrow(/cpus must be/);
    expect(() => normalizeConfig({ tasks: { container: { mounts: ["/"] } } })).toThrow(/not a known setting/);
  });
});

describe("a coding job in a container", () => {
  it("runs its commands in the container when the task asks, but git on the host", async () => {
    const fake = fakeRuntime();
    const { store } = await setup({ commands: ["node make.js", "git status"], runtime: fake.runtime });
    const task = store.create("make it", { ...CODE, container: true });
    const done = await settled(store, task.id);
    expect(containerEvent(done)).toMatchObject({ runtime: "docker", image: "node:22-bookworm-slim", network: false });
    const runs = fake.calls().filter((c) => c[0] === "run");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.slice(-3)).toEqual(["node:22-bookworm-slim", "node", "make.js"]);
    expect(readFileSync(join(worktreeOf(done), "made.txt"), "utf8")).toBe("/tmp");
    expect(done.events.filter((e) => e.type === "tool").every((e) => (e as { ok: boolean }).ok)).toBe(true);
  });

  it("uses a container for a repository the config names, with no option on the task", async () => {
    const fake = fakeRuntime();
    const { store } = await setup({ commands: ["node make.js"], runtime: fake.runtime, settings: (name) => ({ repos: [name] }) });
    const done = await settled(store, store.create("make it", CODE).id);
    expect(containerEvent(done)).toMatchObject({ runtime: "docker" });
    expect(fake.calls().filter((c) => c[0] === "run")).toHaveLength(1);
  });

  it("carries on in the worktree with a clear notice when there is no runtime", async () => {
    const { store } = await setup({ commands: ["node make.js"], runtime: null, settings: () => ({ enabled: true }) });
    const task = store.create("make it", CODE);
    const done = await settled(store, task.id);
    const event = containerEvent(done) as { runtime: null; notice: string };
    expect(event.runtime).toBeNull();
    expect(event.notice).toMatch(/No Docker or Podman was found/);
    expect(readFileSync(join(worktreeOf(done), "made.txt"), "utf8")).not.toBe("/tmp");
  });

  it("does not use a container unless the task, the repository or the config asks", async () => {
    const fake = fakeRuntime();
    const { store } = await setup({ commands: ["node make.js"], runtime: fake.runtime });
    const done = await settled(store, store.create("make it", { ...CODE, container: false }).id);
    expect(containerEvent(done)).toBeUndefined();
    expect(fake.calls()).toEqual([]);
  });

  it("removes the container when the job is stopped mid-command", async () => {
    const fake = fakeRuntime();
    const { store } = await setup({ commands: ["node hang.js"], runtime: fake.runtime });
    const task = store.create("hang", { ...CODE, container: true });
    const run = await until(() => fake.calls().find((c) => c[0] === "run"));
    const worktree = await until(() => store.get(task.id)!.events.find((e) => e.type === "sandbox") as { path: string } | undefined);
    const pid = Number(await until(() => existsSync(join(worktree.path, "pid.txt")) && readFileSync(join(worktree.path, "pid.txt"), "utf8")));
    store.stop(task.id);
    const name = run[run.indexOf("--name") + 1]!;
    await until(() => fake.calls().some((c) => c[0] === "rm" && c.at(-1) === name));
    const gone = () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    expect(await until(gone)).toBe(true);
  });
});

describe.skipIf(!process.env.ANNEX_CONTAINER_SMOKE)("a real container runtime (ANNEX_CONTAINER_SMOKE)", () => {
  it("runs a command in the image with the worktree mounted and no network", async (ctx) => {
    const runtime = await detectRuntime("auto");
    if (!runtime) return ctx.skip();
    const root = mkdtempSync(join(tmpdir(), "annex-ctr-smoke-"));
    writeFileSync(join(root, "hello.txt"), "hi\n");
    const run = TOOLS.find((t) => t.spec.name === "run_command")!;
    const ctxFor: ToolContext = { root, policy: { allow: { ls: true, cat: true, wget: true, id: true } }, commandTimeoutMs: 300_000, approve: async () => true, container: { runtime, settings: { ...DEFAULT_CONTAINER, image: "alpine:3" }, taskId: "smoke" } as JobContainer };
    const listed = await run.run({ command: "ls" }, ctxFor);
    expect(listed).toMatchObject({ ok: true });
    expect(listed.output).toContain("hello.txt");
    expect((await run.run({ command: "cat hello.txt" }, ctxFor)).output).toBe("hi");
    expect((await run.run({ command: "wget -q -T 5 -O - http://example.com" }, ctxFor)).ok).toBe(false);
    const uid = process.getuid?.();
    if (uid !== undefined) expect((await run.run({ command: "id -u" }, ctxFor)).output).toBe(String(uid));
  }, 600_000);
});

describe("a configured container before the sandbox", () => {
  const run = TOOLS.find((t) => t.spec.name === "run_command")!;

  it("runs a command nobody is watching in the container, with no network and none of the host's files", async () => {
    const fake = fakeRuntime();
    const job: JobContainer = { runtime: fake.runtime, settings: DEFAULT_CONTAINER, taskId: "chat-0" };
    const r = await run.run({ command: "node make.js" }, { root: repo(), policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true, container: job });
    expect(r.ok).toBe(true);
    const started = fake.calls().filter((c) => c[0] === "run");
    expect(started).toHaveLength(1);
    expect(started[0]!.join(" ")).toContain("--network none");
  });

  it.runIf(jailAvailable())("runs git, which cannot go in the container, in the sandbox", async () => {
    const fake = fakeRuntime();
    const job: JobContainer = { runtime: fake.runtime, settings: DEFAULT_CONTAINER, taskId: "chat-00" };
    const r = await run.run({ command: "git status" }, { root: repo(), policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true, container: job });
    expect(r.ok).toBe(true);
    expect(fake.calls()).toEqual([]);
  });
});

describe("a container where there is no sandbox", () => {
  beforeAll(() => {
    sandbox.forceMissing = true;
  });
  afterAll(() => {
    sandbox.forceMissing = false;
  });

  const unattended = (container?: JobContainer, root = repo()): ToolContext => ({ root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true, container });
  const run = TOOLS.find((t) => t.spec.name === "run_command")!;

  it("runs a command nobody is watching in the container, and still refuses it without one", async () => {
    const fake = fakeRuntime();
    const job: JobContainer = { runtime: fake.runtime, settings: DEFAULT_CONTAINER, taskId: "chat-1" };
    const inside = await run.run({ command: "node make.js" }, unattended(job));
    expect(inside.ok).toBe(true);
    expect(fake.calls().some((c) => c[0] === "run")).toBe(true);
    expect(await run.run({ command: "node make.js" }, unattended())).toEqual({ ok: false, output: NO_JAIL, ran: false });
  });

  it("refuses git there, because git would run outside the container", async () => {
    const fake = fakeRuntime();
    const job: JobContainer = { runtime: fake.runtime, settings: DEFAULT_CONTAINER, taskId: "chat-2" };
    expect(await run.run({ command: "git status" }, unattended(job))).toEqual({ ok: false, output: NO_CONTAINER_GIT, ran: false });
    expect(fake.calls()).toEqual([]);
  });

  it("keeps a coding job nobody watches off the host: refused with no container, run in one when it is set", async () => {
    const { store } = await setup({ commands: ["node make.js"], runtime: null });
    const refused = await settled(store, store.create("make it", UNWATCHED).id);
    const tool = refused.events.find((e) => e.type === "tool") as { ok: boolean; output: string };
    expect(tool).toMatchObject({ ok: false, output: NO_JAIL });
    expect(existsSync(join(worktreeOf(refused), "made.txt"))).toBe(false);
    const fake = fakeRuntime();
    const boxed = await setup({ commands: ["node make.js"], runtime: fake.runtime });
    const done = await settled(boxed.store, boxed.store.create("make it", { ...UNWATCHED, container: true }).id);
    expect(fake.calls().filter((c) => c[0] === "run")).toHaveLength(1);
    expect(readFileSync(join(worktreeOf(done), "made.txt"), "utf8")).toBe("/tmp");
  });

  it("still runs a watched coding job's commands in its worktree", async () => {
    const { store } = await setup({ commands: ["node make.js"], runtime: null });
    const done = await settled(store, store.create("make it", CODE).id);
    expect(existsSync(join(worktreeOf(done), "made.txt"))).toBe(true);
  });

  it("puts an unattended chat's commands in the container the config asks for", async () => {
    const fake = fakeRuntime();
    const folder = repo();
    const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
    await reg.refresh();
    const home = mkdtempSync(join(tmpdir(), "annex-ctr-home-"));
    const outputs: string[] = [];
    const turn: TurnFn = async (req) => {
      const results = req.messages.filter((m) => m.role === "tool");
      if (!results.length) return call("run_command", { command: "node make.js" });
      outputs.push(...results.map((m) => (m as { content: string }).content));
      return { content: "Done.", toolCalls: [] };
    };
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => folder, container: { ...DEFAULT_CONTAINER, enabled: true }, detectRuntime: async () => fake.runtime });
    const chat = await chats.create({ repo: folder, anyFolder: true, unattended: true });
    await chats.ask(chat.id, "make it");
    expect(fake.calls().filter((c) => c[0] === "run")).toHaveLength(1);
    expect(outputs.join("\n")).not.toContain(NO_JAIL);
  });
});
