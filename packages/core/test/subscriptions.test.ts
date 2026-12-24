import { serve } from "@hono/node-server";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTAINER } from "../src/containers.js";
import { Guard } from "../src/guard.js";
import { createApp } from "../src/server.js";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { hostLaunch, SubscriptionWorkers } from "../src/subscriptions.js";
import { DEFAULT_SUBSCRIPTIONS } from "../src/subscription-config.js";
import { watchSubscriptionSwitch } from "../src/subscription-switch.js";
import { TaskStore, type Task } from "../src/tasks.js";

vi.mock("../src/jail.js", async (original) => ({ ...await original<object>(), jailAvailable: () => false }));

const temp = () => mkdtempSync(join(tmpdir(), "annex-subscription-"));
const entry = (extra = {}) => ({ enabled: true, command: process.execPath, args: ["--", "{task}"], routeLabel: "Owner CLI", runsPerHour: 2, runsPerDay: 3, maxRunTimeMs: 60_000, allowUnsandboxed: true, ...extra });
const config = (extra = {}) => normalizeConfig({ dataDir: temp(), subscriptions: { "codex-cli": entry(extra) } });
const fake = (source: string) => {
  const file = join(temp(), "fake.cjs");
  writeFileSync(file, source);
  return file;
};
const runOptions = () => ({ root: temp(), signal: new AbortController().signal, jailAvailable: () => false });

async function finished(store: TaskStore, id: string): Promise<Task> {
  await vi.waitFor(() => expect(["queued", "running"]).not.toContain(store.get(id)!.status), { timeout: 60_000 });
  return store.get(id)!;
}

function repo(): string {
  const path = temp();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: path });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "file.txt"), "before\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  return path;
}

describe("subscription configuration", () => {
  it("defaults both routes to disabled and preserves explicit settings", () => {
    const cfg = normalizeConfig({});
    expect(Object.keys(cfg.subscriptions)).toEqual(["claude-code", "codex-cli", "opencode", "artycode"]);
    expect(Object.values(cfg.subscriptions).every((s) => !s.enabled)).toBe(true);
    expect(config().subscriptions["codex-cli"].routeLabel).toBe("Owner CLI");
  });

  it("gives opencode and ArtyCode the task as one argument they cannot read as an option", () => {
    const { opencode, artycode } = normalizeConfig({}).subscriptions;
    expect(opencode.command).toBe("opencode");
    expect(opencode.args.indexOf("--")).toBeLessThan(opencode.args.indexOf("{task}"));
    expect(artycode.command).toBe("arty");
    expect(artycode.args).toContain("-p{task}");
    expect(artycode.args.join(" ")).toContain("--permission-mode auto-edit");
  });

  it.each([
    { enabled: "yes" }, { command: "" }, { command: "./bin/codex" }, { command: "bin\\codex.cmd" }, { args: "-p" }, { args: ["{task}"] }, { args: ["-p", "{task}", "--"] },
    { routeLabel: "" }, { runsPerHour: 0 }, { runsPerDay: -1 }, { maxRunTimeMs: Infinity },
    { allowUnsandboxed: "yes" }, { maxOutputBytes: 0 }, { typo: true },
  ])("refuses only the worker with invalid settings %j, and does not judge it while it is off", async (bad) => {
    const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { "codex-cli": entry(bad), "claude-code": { enabled: true, allowUnsandboxed: true } } });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const setting = `subscriptions.codex-cli.${Object.keys(bad)[0]}`;
    expect(workers.status("codex-cli")).toMatchObject({ enabled: true, available: false, reason: expect.stringContaining(setting) });
    expect(workers.problems()).toEqual([workers.status("codex-cli").reason]);
    await expect(workers.run("codex-cli", "task", runOptions())).rejects.toThrow(setting);
    expect(workers.status("codex-cli").hour).toBe(0);
    expect(workers.status("claude-code").available).toBe(true);
    if ("enabled" in bad) return;
    const off = config({ ...bad, enabled: false });
    expect(new SubscriptionWorkers(off.subscriptions, off.dataDir).problems()).toEqual([]);
  });

  it.each([true, 5, ["-p"]])("refuses only the worker whose entry is %j and not a settings map", (bad) => {
    const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { "codex-cli": bad } });
    expect(new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir).problems()).toEqual([expect.stringContaining("subscriptions.codex-cli must be a settings map")]);
  });

  it("reports an entry for a worker it does not know, unless it is off, and rejects reserved provider ids", () => {
    const problemsOf = (other: unknown) => new Registry(normalizeConfig({ dataDir: temp(), subscriptions: { other } })).subscriptions.problems();
    expect(problemsOf(entry())).toEqual([expect.stringContaining("subscriptions.other is not a worker Annex knows")]);
    expect(problemsOf(entry({ enabled: false }))).toEqual([]);
    expect(() => normalizeConfig({ providers: [{ id: "subscription", baseUrl: "http://localhost/v1" }] })).toThrow();
  });
});

describe("subscription accounting and selection", () => {
  it("persists rolling limits, counts failures, and releases hourly then daily capacity", async () => {
    const cfg = config();
    let now = 100_000_000;
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir, () => now);
    for (let i = 0; i < 2; i++) await workers.run("codex-cli", fake("process.exit(1)"), runOptions()).catch(() => undefined);
    expect(workers.status("codex-cli")).toMatchObject({ available: false, hour: 2, day: 2 });
    const reopened = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir, () => now);
    expect(reopened.status("codex-cli").hour).toBe(2);
    await expect(reopened.run("codex-cli", "", runOptions())).rejects.toThrow(/hour/i);
    now += 3_600_000;
    await reopened.run("codex-cli", fake("process.stdout.write('ok')"), runOptions());
    expect(reopened.status("codex-cli")).toMatchObject({ available: false, day: 3 });
    now += 86_400_000;
    expect(reopened.status("codex-cli").available).toBe(true);
  });

  it("reserves capacity before concurrent launches", async () => {
    const cfg = config({ runsPerHour: 1 });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const result = await Promise.allSettled([1, 2].map(() => workers.run("codex-cli", fake("setTimeout(() => process.stdout.write('ok'), 100)"), runOptions())));
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(workers.status("codex-cli").hour).toBe(1);
  });

  it("registers only worker/code roles and dynamically skips disabled and exhausted routes", async () => {
    const cfg = config({ runsPerHour: 1 });
    cfg.providers = [{ id: "local", baseUrl: "http://localhost/v1" }];
    cfg.models = { "local/fallback": { roles: ["router", "worker", "overseer"] }, "subscription/codex-cli": { roles: ["router", "overseer"], skills: ["answer"], score: 1 } };
    cfg.slots = { worker: "subscription/codex-cli", router: "subscription/codex-cli", overseer: "subscription/codex-cli" };
    const registry = new Registry(cfg, async () => ["fallback"]);
    await registry.refresh();
    expect(registry.pickTaskWorker("code", true)?.id).toBe("subscription/codex-cli");
    expect(registry.pick("router")?.provider).toBe("local");
    expect(registry.pick("overseer")?.provider).toBe("local");
    expect(registry.pick("worker", "answer")?.provider).toBe("local");
    await registry.subscriptions.run("codex-cli", fake("process.stdout.write('ok')"), runOptions());
    expect(registry.pickTaskWorker("code", true)?.provider).toBe("local");
    registry.subscriptions.setEnabled("codex-cli", false);
    expect(registry.list().find((m) => m.id === "subscription/codex-cli")).toMatchObject({ online: false, routeLabel: "Owner CLI", usage: { hour: 1 } });
  });

  it("keeps the general worker slot on API models, since only coding tasks can use a CLI", async () => {
    const cfg = config();
    cfg.providers = [{ id: "local", baseUrl: "http://localhost/v1" }];
    cfg.models = { "local/fallback": { roles: ["worker"], score: 0.1 }, "subscription/codex-cli": { score: 1 } };
    const registry = new Registry(cfg, async () => ["fallback"]);
    await registry.refresh();
    expect(registry.pickTaskWorker("code", true)?.id).toBe("subscription/codex-cli");
    expect(registry.slots().worker).toBe("local/fallback");
  });
});

describe("bounded CLI execution", () => {
  it("scrubs API keys and the owner token and keeps stderr out of the answer", async () => {
    vi.stubEnv("OPENAI_API_KEY", "not-forwarded");
    vi.stubEnv("ANTHROPIC_API_KEY", "not-forwarded");
    vi.stubEnv("ANNEX_TOKEN", "not-forwarded");
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    try {
      const answer = await workers.run("codex-cli", fake("process.stderr.write('diagnostic'); process.stdout.write(JSON.stringify([process.env.OPENAI_API_KEY, process.env.ANTHROPIC_API_KEY, process.env.ANNEX_TOKEN, !!process.env.PATH]));"), runOptions());
      expect(answer).toBe('[null,null,null,true]');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a pre-aborted run without charging it", async () => {
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    await expect(workers.run("codex-cli", "", { root: temp(), signal: AbortSignal.abort() })).rejects.toThrow(/stop/i);
    expect(workers.status("codex-cli").hour).toBe(0);
  });

  it("kills on timeout", async () => {
    const cfg = config({ maxRunTimeMs: 100 });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    await expect(workers.run("codex-cli", fake("setInterval(() => {}, 1000)"), runOptions())).rejects.toThrow(/time/i);
  });

  it.each(["stdout", "stderr"])("caps %s", async (stream) => {
    const cfg = config({ maxOutputBytes: 32 });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    await expect(workers.run("codex-cli", fake(`process.${stream}.write('x'.repeat(1000));`), runOptions())).rejects.toThrow(/output/i);
  });

  it.each(["stop", "disable"])("kills the worker and its child on %s", async (action) => {
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const root = temp();
    const controller = new AbortController();
    const program = fake("const {spawn}=require('node:child_process'); const fs=require('node:fs'); const child=spawn(process.execPath,['-e',\"setTimeout(() => require('node:fs').writeFileSync('escaped', 'bad'), 700)\"], {stdio:'ignore'}); fs.writeFileSync('ready', String(child.pid)); setInterval(() => {}, 1000);");
    const promise = workers.run("codex-cli", program, { root, signal: controller.signal });
    const checked = promise.then(() => "unexpected success", (error: Error) => error.message);
    await vi.waitFor(() => expect(existsSync(join(root, "ready"))).toBe(true));
    if (action === "stop") controller.abort();
    else workers.setEnabled("codex-cli", false);
    expect(await checked).toMatch(/stop|disabled/i);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(existsSync(join(root, "escaped"))).toBe(false);
  });

  it("refuses a CLI that is not installed before charging a run", async () => {
    const cfg = config({ command: "annex-test-no-such-cli" });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    await expect(workers.run("codex-cli", "task", runOptions())).rejects.toThrow(/not installed/);
    expect(workers.status("codex-cli").hour).toBe(0);
  });

  it("refuses unavailable sandbox without explicit permission", async () => {
    const cfg = config({ allowUnsandboxed: false });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    await expect(workers.run("codex-cli", "", { ...runOptions(), jailAvailable: () => false })).rejects.toThrow(/sandbox/i);
    expect(workers.status("codex-cli").hour).toBe(0);
  });

  it("finds a Windows .cmd CLI on PATH and launches it through cmd.exe with quoted arguments", () => {
    const bin = temp();
    writeFileSync(join(bin, "codex.cmd"), "@echo off\r\n");
    const launch = hostLaunch("codex", ["exec", "a&b %PATH%"], { PATH: bin, PATHEXT: ".EXE;.CMD" }, "win32", "C:\\Windows\\System32\\cmd.exe");
    expect(launch.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(launch.windowsVerbatimArguments).toBe(true);
    expect(launch.args.at(-1)).toContain(join(bin, "codex.cmd"));
    expect(launch.args.at(-1)).toContain("%%cd:~,%PATH%%cd:~,%");
  });

  it("runs a Windows npm shim's script with node instead of cmd.exe", () => {
    const bin = temp();
    writeFileSync(join(bin, "claude.cmd"), '@"%~dp0\\node_modules\\cli.js" %*\r\n');
    mkdirSync(join(bin, "node_modules"));
    writeFileSync(join(bin, "node_modules", "cli.js"), "");
    const launch = hostLaunch("claude", ["-p"], { PATH: bin, PATHEXT: ".CMD" }, "win32", "C:\\Windows\\System32\\cmd.exe");
    expect(launch).toEqual({ command: process.execPath, args: [join(bin, "node_modules", "cli.js"), "-p"], windowsVerbatimArguments: false });
  });

  it("sends the task on stdin when no argument names it, so task text never becomes a CLI option", async () => {
    const cfg = config({ args: [fake("let input=''; process.stdin.on('data', (d) => input += d).on('end', () => process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input })));")] });
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const answer = await workers.run("codex-cli", "--dangerously-bypass-approvals-and-sandbox", runOptions());
    expect(JSON.parse(answer)).toEqual({ argv: [], input: "--dangerously-bypass-approvals-and-sandbox" });
  });

  it("ships defaults that keep the task out of the command line and never prompt", () => {
    const claude = DEFAULT_SUBSCRIPTIONS["claude-code"].args;
    const codex = DEFAULT_SUBSCRIPTIONS["codex-cli"].args;
    expect([...claude, ...codex].some((arg) => arg.includes("{task}"))).toBe(false);
    expect(claude).toEqual(expect.arrayContaining(["-p", "--input-format", "text", "--permission-prompts", "none"]));
    expect(codex.slice(0, 3)).toEqual(["-a", "never", "exec"]);
    expect(codex.at(-1)).toBe("-");
  });
});

describe("task integration", () => {
  it("captures CLI final answer and worktree diff without touching the checkout", async () => {
    const cfg = config();
    const registry = new Registry(cfg);
    await registry.refresh();
    const workspace = repo();
    const program = fake("require('node:fs').writeFileSync('file.txt', 'after\\n'); process.stdout.write('Finished');");
    const store = new TaskStore(registry, async () => { throw new Error("No API call allowed"); }, cfg.dataDir, 0, undefined, { workspace, turn: async () => { throw new Error("No model turn allowed"); } });
    const task = await finished(store, store.create(program, { skill: "code", review: false }).id);
    expect(task.status).toBe("awaiting_approval");
    expect(task.result).toContain("Finished");
    expect(task.result).toContain("+after");
    expect(task.events).toContainEqual(expect.objectContaining({ type: "subscription", routeLabel: "Owner CLI", phase: "started", usage: expect.objectContaining({ hour: 1 }) }));
    expect(task.events).toContainEqual(expect.objectContaining({ type: "diff", files: ["M file.txt"] }));
    expect(readFileSync(join(workspace, "file.txt"), "utf8")).toBe("before\n");
  });

  it("writes each finished CLI run to the usage ledger as free", async () => {
    const cfg = config();
    const registry = new Registry(cfg);
    await registry.refresh();
    const guard = new Guard(() => registry.list(), cfg, null);
    const program = fake("process.stdout.write('Finished');");
    const store = new TaskStore(registry, async () => { throw new Error("No API call allowed"); }, cfg.dataDir, 0, undefined, { workspace: repo(), turn: async () => { throw new Error("No model turn allowed"); } }, undefined, guard);
    const task = await finished(store, store.create(program, { skill: "code", review: false }).id);
    expect(task.status).toBe("awaiting_approval");
    expect(guard.ledger.since(0)).toEqual([expect.objectContaining({ provider: "subscription", model: "subscription/codex-cli", by: "owner", job: task.id, cost: 0, costFrom: "free" })]);
  });

  it("records an exhausted pinned route and falls back without running it", async () => {
    const cfg = config({ runsPerHour: 1 });
    cfg.providers = [{ id: "local", baseUrl: "http://localhost/v1" }];
    cfg.models = { "local/fallback": { roles: ["worker"], skills: ["code"] } };
    cfg.slots = { worker: "subscription/codex-cli" };
    const registry = new Registry(cfg, async () => ["fallback"]);
    await registry.refresh();
    await registry.subscriptions.run("codex-cli", fake("process.stdout.write('used')"), runOptions());
    const store = new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace: repo(), turn: async () => ({ content: "Local finished", toolCalls: [] }) });
    const task = await finished(store, store.create("Fix code", { skill: "code", review: false }).id);
    expect(task.status).toBe("awaiting_approval");
    expect(task.events).toContainEqual(expect.objectContaining({ type: "subscription", phase: "refused", reason: expect.stringMatching(/hour/i) }));
    expect(task.events).toContainEqual(expect.objectContaining({ type: "assigned", model: "local/fallback" }));
  });
});


describe("config off switch", () => {
  it("disables without a restart and fails closed on invalid config", async () => {
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const path = join(temp(), "config.yaml");
    writeFileSync(path, JSON.stringify({ subscriptions: cfg.subscriptions }));
    const onError = vi.fn();
    const stop = watchSubscriptionSwitch(path, workers, onError);
    try {
      writeFileSync(path, JSON.stringify({ subscriptions: { "codex-cli": { enabled: false } } }));
      await vi.waitFor(() => expect(workers.status("codex-cli").enabled).toBe(false), { timeout: 60_000 });
      workers.setEnabled("codex-cli", true);
      writeFileSync(path, "subscriptions: [");
      await vi.waitFor(() => expect(onError).toHaveBeenCalled(), { timeout: 60_000 });
      expect(workers.status("codex-cli").enabled).toBe(false);
    } finally {
      stop();
    }
  });
});


describe("a worker entry that turns wrong while the core runs", () => {
  const wrong = { args: ["{task}"] };

  async function watching(start: Record<string, unknown>) {
    const path = join(temp(), "config.yaml");
    const write = (settings: Record<string, unknown>) => writeFileSync(path, JSON.stringify({ subscriptions: { "codex-cli": entry(settings) } }));
    write(start);
    const cfg = config(start);
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const onProblem = vi.fn();
    const onError = vi.fn();
    const stop = watchSubscriptionSwitch(path, workers, onError, onProblem);
    const available = (value: boolean) => vi.waitFor(() => expect(workers.status("codex-cli").available).toBe(value), { timeout: 60_000 });
    return { write, workers, onProblem, onError, stop, available };
  }

  it("ends that worker's run, says so once, and lets it work again when corrected", async () => {
    const { write, workers, onProblem, onError, stop, available } = await watching({});
    try {
      const run = workers.run("codex-cli", fake("setInterval(() => {}, 1000)"), runOptions()).catch((error: Error) => error.message);
      write(wrong);
      expect(await run).toMatch(/stopped/);
      expect(workers.status("codex-cli").reason).toContain("subscriptions.codex-cli.args");
      write({ ...wrong, runsPerHour: 3 });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(onProblem.mock.calls).toEqual([[workers.status("codex-cli").reason]]);
      write({});
      await available(true);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("does not run with the wrong settings it started with when it is switched on, or corrected without a restart", async () => {
    const { write, workers, onProblem, stop } = await watching({ ...wrong, enabled: false });
    try {
      expect(workers.problems()).toEqual([]);
      write({});
      await vi.waitFor(() => expect(onProblem).toHaveBeenCalledWith(expect.stringContaining("restart the core")), { timeout: 60_000 });
      expect(workers.status("codex-cli")).toMatchObject({ enabled: true, available: false });
    } finally {
      stop();
    }
  });
});


describe("subscription boundaries", () => {
  it("decodes a final answer split across UTF-8 chunks", async () => {
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const program = fake("const text=Buffer.from('é'); process.stdout.write(text.subarray(0,1)); setTimeout(() => process.stdout.write(text.subarray(1)), 50);");
    expect(await workers.run("codex-cli", program, runOptions())).toBe("é");
  });

  it("uses container limits and mounts with a scrubbed runtime environment", async () => {
    const cfg = config();
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const root = repo();
    const runtime = fake("if(process.argv.includes('run')) { require('node:fs').writeFileSync('launch.json', JSON.stringify(process.argv.slice(2))); process.stdout.write('Container finished'); }");
    const result = await workers.run("codex-cli", "owner request", {
      root, signal: new AbortController().signal,
      container: { runtime: { command: process.execPath, prefix: [runtime], name: "docker" }, settings: DEFAULT_CONTAINER, taskId: "abcd1234" },
    });
    expect(result).toBe("Container finished");
    const args = JSON.parse(readFileSync(join(root, "launch.json"), "utf8")) as string[];
    expect(args).toEqual(expect.arrayContaining(["--read-only", "--network", "none", "--cap-drop", "ALL", "--pids-limit", "512", "HOME=/tmp"]));
    expect(args).toContain(`type=bind,source=${join(realpathSync(root), ".git")},target=/work/.git,readonly`);
    expect(args.slice(-3)).toEqual([process.execPath, "--", "owner request"]);
    expect(args).not.toContain("-i");
  });

  it("does not silently clear a damaged usage ledger", () => {
    const cfg = config();
    const ledger = join(cfg.dataDir, "subscription-usage.json");
    writeFileSync(ledger, '{"codex-cli":["bad"]}');
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    expect(workers.status("codex-cli")).toMatchObject({ available: false, reason: expect.stringContaining(ledger) });
    expect(readFileSync(ledger, "utf8")).toBe('{"codex-cli":["bad"]}');
  });

  it.each(["read-only", "workspace-write", "ask"] as const)("refuses the %s task tier before launch", async (tier) => {
    const cfg = config();
    const registry = new Registry(cfg);
    const store = new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace: repo(), turn: async () => ({ content: "unused", toolCalls: [] }) });
    const task = await finished(store, store.create("Fix code", { skill: "code", tier, review: false }).id);
    expect(task.status).toBe("failed");
    expect(registry.subscriptions.status("codex-cli").hour).toBe(0);
    expect(task.events).toContainEqual(expect.objectContaining({ type: "subscription", phase: "refused", reason: expect.stringMatching(/tiers/) }));
  });

  it("serves route labels and usage through the existing models endpoint", async () => {
    const cfg = config();
    cfg.server.auth = "off";
    const registry = new Registry(cfg);
    const tasks = new TaskStore(registry, async () => "unused", cfg.dataDir);
    const app = createApp(cfg, registry, tasks);
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await once(server, "listening");
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/models`);
      expect(response.status).toBe(200);
      const body = await response.json() as { models: unknown[] };
      expect(body.models).toContainEqual(expect.objectContaining({ id: "subscription/codex-cli", routeLabel: "Owner CLI", usage: expect.objectContaining({ hour: 0, day: 0, available: true }) }));
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});


describe("worker lifecycle safeguards", () => {
  it("counts the two CLIs separately", async () => {
    const cfg = config({ runsPerHour: 1 });
    cfg.subscriptions["claude-code"] = { ...cfg.subscriptions["codex-cli"] };
    const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
    const program = fake("process.stdout.write('done')");
    await workers.run("codex-cli", program, runOptions());
    expect(workers.status("codex-cli").available).toBe(false);
    expect(workers.status("claude-code").hour).toBe(0);
    await workers.run("claude-code", program, runOptions());
    expect(workers.status("claude-code").hour).toBe(1);
  });

  it("transfers a racing task to the fallback model's queue slot", async () => {
    const cfg = config({ runsPerHour: 1 });
    cfg.providers = [{ id: "local", baseUrl: "http://localhost/v1" }];
    cfg.models = { "local/fallback": { roles: ["worker"], skills: ["code"] } };
    cfg.slots = { worker: "subscription/codex-cli" };
    const registry = new Registry(cfg, async () => ["fallback"]);
    await registry.refresh();
    const store = new TaskStore(registry, async () => "unused", cfg.dataDir, 0, undefined, { workspace: repo(), turn: async () => ({ content: "Local finished", toolCalls: [] }) });
    const program = fake("setTimeout(() => process.stdout.write('CLI finished'), 100)");
    const first = store.create(program, { skill: "code", review: false });
    const second = store.create(program, { skill: "code", review: false });
    const tasks = await Promise.all([first, second].map((task) => finished(store, task.id)));
    expect(tasks.map((task) => task.status)).toEqual(["awaiting_approval", "awaiting_approval"]);
    expect(tasks.map((task) => task.started!.model).sort()).toEqual(["local/fallback", "subscription/codex-cli"]);
    expect(registry.subscriptions.status("codex-cli").hour).toBe(1);
    expect(store.queueSnapshot()).toEqual({ slots: [], waiting: [] });
  });

  it("gives the container runtime its connection settings but no API keys, and the task on stdin", async () => {
    const cfg = config({ args: [] });
    const root = temp();
    const runtime = fake(`const fs=require('node:fs'); const path=require('node:path'); if(process.argv.includes('run')) { let input=''; process.stdin.on('data', (d) => input += d).on('end', () => { fs.writeFileSync(path.join(${JSON.stringify(root)}, 'run.json'), JSON.stringify({ key: process.env.OPENAI_API_KEY ?? 'absent', token: process.env.ANNEX_TOKEN ?? 'absent', host: process.env.DOCKER_HOST ?? 'absent', mark: process.env.ANNEX_WORKER_RUN ?? 'absent', interactive: process.argv.includes('-i'), input })); process.stdout.write('done'); }); }`);
    vi.stubEnv("OPENAI_API_KEY", "not-forwarded");
    vi.stubEnv("ANNEX_TOKEN", "not-forwarded");
    vi.stubEnv("DOCKER_HOST", "unix:///run/user/1000/docker.sock");
    try {
      const workers = new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir);
      await workers.run("codex-cli", "owner request", { root, signal: new AbortController().signal, container: { runtime: { name: "docker", command: process.execPath, prefix: [runtime] }, settings: DEFAULT_CONTAINER, taskId: "abcdef" } });
      expect(JSON.parse(readFileSync(join(root, "run.json"), "utf8"))).toEqual({ key: "absent", token: "absent", host: "unix:///run/user/1000/docker.sock", mark: "absent", interactive: true, input: "owner request" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
