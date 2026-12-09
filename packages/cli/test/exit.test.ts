import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settled, startCore, type Core } from "./harness.js";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const IDLE_LIMIT_SECONDS = "20";
const EXIT_GRACE_MS = 2000;
const KILL_AFTER_MS = 12_000;
const TEST_TIMEOUT_MS = 30_000;

interface Finished {
  code: number | null;
  killed: boolean;
  out: string;
  msFromLastOutputToExit: number;
}

function runTether(args: string[], server: string): Promise<Finished> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", MAIN, ...args], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, TETHER_SERVER: server },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let lastOutputAt = Date.now();
    let killed = false;
    child.stdout.on("data", (chunk) => {
      out += chunk;
      lastOutputAt = Date.now();
    });
    const killer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, KILL_AFTER_MS);
    child.on("close", (code) => {
      clearTimeout(killer);
      resolve({ code, killed, out, msFromLastOutputToExit: Date.now() - lastOutputAt });
    });
  });
}

let core: Core;
beforeAll(async () => {
  core = await startCore();
});
afterAll(async () => {
  await core.close();
});

describe("exit after the outcome", () => {
  it(
    "watch --timeout on a settled task exits at once instead of waiting out the limit",
    async () => {
      const id = core.store.create("what is tea").id;
      await settled(core, id);
      const r = await runTether(["watch", id, "--timeout", IDLE_LIMIT_SECONDS], core.url);
      expect(r.killed).toBe(false);
      expect(r.code).toBe(0);
      expect(r.out).toContain("answer");
      expect(r.msFromLastOutputToExit).toBeLessThan(EXIT_GRACE_MS);
    },
    TEST_TIMEOUT_MS,
  );
  it(
    "start --watch --timeout on a fast task exits at once instead of waiting out the limit",
    async () => {
      const r = await runTether(["start", "--watch", "--timeout", IDLE_LIMIT_SECONDS, "what is tea"], core.url);
      expect(r.killed).toBe(false);
      expect(r.code).toBe(0);
      expect(r.out).toContain("answer");
      expect(r.msFromLastOutputToExit).toBeLessThan(EXIT_GRACE_MS);
    },
    TEST_TIMEOUT_MS,
  );
  it(
    "watch without --timeout exits at once on a settled task",
    async () => {
      const id = core.store.create("what is tea").id;
      await settled(core, id);
      const r = await runTether(["watch", id], core.url);
      expect(r.killed).toBe(false);
      expect(r.code).toBe(0);
      expect(r.msFromLastOutputToExit).toBeLessThan(EXIT_GRACE_MS);
    },
    TEST_TIMEOUT_MS,
  );
});
