import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { DEFAULT_CONTAINER, type JobContainer } from "../src/containers.js";
import { SubscriptionRefusedError, SubscriptionWorkers } from "../src/subscriptions.js";

const launching = vi.hoisted(() => ({ problem: null as string | null }));
vi.mock("../src/delegates.js", async (original) => {
  const real = await original<typeof import("../src/delegates.js")>();
  const resolveLaunch: typeof real.resolveLaunch = (...given) => {
    if (launching.problem) throw new Error(launching.problem);
    return real.resolveLaunch(...given);
  };
  return { ...real, resolveLaunch };
});

const LONGEST_ARGUMENT_BYTES = 128 * 1024 - 1;
const temp = () => mkdtempSync(join(tmpdir(), "annex-subscription-refusals-"));
const program = (source: string) => {
  const file = join(temp(), "program.cjs");
  writeFileSync(file, source);
  return file;
};
const sayLength = program("process.stdout.write(String(Buffer.byteLength(process.argv.at(-1))))");
const runOptions = (root = temp()) => ({ root, signal: new AbortController().signal, jailAvailable: () => false });

function opencode(settings: Record<string, unknown> = {}): SubscriptionWorkers {
  const cfg = normalizeConfig({ dataDir: temp(), subscriptions: { opencode: { enabled: true, command: process.execPath, args: [sayLength, "--", "{task}"], allowUnsandboxed: true, ...settings } } });
  return new SubscriptionWorkers(cfg.subscriptions, cfg.dataDir, undefined, () => false);
}

async function refusedUncounted(workers: SubscriptionWorkers, task: string, reason: RegExp, options: Parameters<SubscriptionWorkers["run"]>[2] = runOptions()) {
  const run = workers.run("opencode", task, options);
  await expect(run).rejects.toBeInstanceOf(SubscriptionRefusedError);
  await expect(run).rejects.toThrow(reason);
  expect(workers.status("opencode").hour).toBe(0);
}

it("refuses, without counting a run, a task the CLI cannot be started with, so another worker takes it", async () => {
  launching.problem = "a .cmd file cannot take a line break";
  try {
    await refusedUncounted(opencode(), "one\ntwo", /cannot take a line break/);
  } finally {
    launching.problem = null;
  }
  await refusedUncounted(opencode({ command: "no-such-cli-here" }), "task", /not installed/);
});

it.skipIf(process.platform === "win32")("passes a task of exactly the most bytes one argument may have, and refuses one byte more", async () => {
  const workers = opencode();
  expect(await workers.run("opencode", "x".repeat(LONGEST_ARGUMENT_BYTES), runOptions())).toBe(String(LONGEST_ARGUMENT_BYTES));
  await refusedUncounted(opencode(), "x".repeat(LONGEST_ARGUMENT_BYTES + 1), /too long/);
  await refusedUncounted(opencode(), "é".repeat((LONGEST_ARGUMENT_BYTES + 1) / 2), /too long/);
});

it("runs in a container whatever is in the folders above, which it cannot see, but not with settings in the worktree", async () => {
  const above = temp();
  const root = join(above, "job");
  mkdirSync(root);
  writeFileSync(join(above, "opencode.json"), "{}");
  const runtime = program("if (process.argv[2] === 'run') process.stdout.write('ran in the container')");
  const container: JobContainer = { runtime: { name: "docker", command: process.execPath, prefix: [runtime] }, settings: { ...DEFAULT_CONTAINER, network: true }, taskId: "job" };
  await refusedUncounted(opencode(), "task", /above/, runOptions(root));
  expect(await opencode().run("opencode", "task", { ...runOptions(root), container })).toBe("ran in the container");
  writeFileSync(join(root, "opencode.json"), "{}");
  await refusedUncounted(opencode(), "task", /worktree has its own/, { ...runOptions(root), container });
});

it("does not start opencode in the sandbox, where it would retry until the time limit, and says what to do", async () => {
  const root = temp();
  const started = program("require('node:fs').writeFileSync('started', '')");
  const workers = opencode({ args: [started, "--", "{task}"] });
  await refusedUncounted(workers, "task", /no network.*Choose another worker.*subscriptions\.opencode\.enabled to false/, { ...runOptions(root), jailAvailable: () => true });
  expect(existsSync(join(root, "started"))).toBe(false);
});

it("does not start opencode in a task container without network either, and names the setting", async () => {
  const root = temp();
  const runtime = program("if (process.argv[2] === 'run') require('node:fs').writeFileSync('started', '')");
  const container: JobContainer = { runtime: { name: "docker", command: process.execPath, prefix: [runtime] }, settings: DEFAULT_CONTAINER, taskId: "job" };
  await refusedUncounted(opencode(), "task", /no network.*tasks\.container\.network/, { ...runOptions(root), container });
  expect(existsSync(join(root, "started"))).toBe(false);
});
