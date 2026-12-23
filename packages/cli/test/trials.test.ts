import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { chat, chatTurn } from "../../core/src/llm.js";

const TRIALS = fileURLToPath(new URL("../../../scripts/trials", import.meta.url));
const TRIAL_LIMIT_MS = 60_000;
const trialModule = (name: string) => pathToFileURL(join(TRIALS, name)).href;
const top = mkdtempSync(join(tmpdir(), "annex-trials-test-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

function runScript(file: string, env: Record<string, string> = {}) {
  const temporary = mkdtempSync(join(top, "tmp-"));
  const ended = spawnSync(process.execPath, [file], { encoding: "utf8", env: { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary, ...env } });
  return { code: ended.status, lines: ended.stdout.trim().split("\n"), left: readdirSync(temporary) };
}

function runSteps(steps: string) {
  const file = join(mkdtempSync(join(top, "steps-")), "steps.mjs");
  writeFileSync(file, `import { writeFileSync } from "node:fs"; import { spawn } from "node:child_process"; import { check, runTrial } from ${JSON.stringify(trialModule("trial.mjs"))};\nawait runTrial("A trial", async (trial) => { const folder = trial.temporaryFolder(); writeFileSync(folder + "/made", "x"); ${steps} });\n`);
  return runScript(file);
}

describe("a trial script", () => {
  it("prints PASS for each step and leaves nothing behind", () => {
    expect(runSteps(`await trial.step("one", () => 1); await trial.step("two", async () => check(true, "no"));`)).toEqual({ code: 0, lines: ["A trial", "PASS  one", "PASS  two", "PASS  clean up", "PASS: every step"], left: [] });
  });

  it("stops at the first step that fails, says why, ends with 1 and still cleans up", () => {
    const { code, lines, left } = runSteps(`await trial.step("one", async () => check(false, "it is broken")); await trial.step("two", () => 1);`);
    expect(code).toBe(1);
    expect(lines).toEqual(["A trial", "FAIL  one", "      it is broken", "PASS  clean up", "FAIL: stopped at the first step that failed"]);
    expect(left).toEqual([]);
  });

  it("fails when something could not be cleaned up", () => {
    const { code, lines } = runSteps(`trial.onEnd(() => { throw new Error("still there"); }); await trial.step("one", () => 1);`);
    expect(code).toBe(1);
    expect(lines).toContain("FAIL  clean up");
  });

  it("does not hand the caller's keys to what it starts", () => {
    const { lines } = runSteps(`const { environmentFor } = await import(${JSON.stringify(trialModule("trial.mjs"))}); process.env.SOME_API_KEY = "x"; process.env.ANNEX_TOKEN = "x"; const made = environmentFor("/h"); await trial.step([made.HOME, made.SOME_API_KEY, made.ANNEX_TOKEN, "PATH" in made || "Path" in made].join(), () => 1);`);
    expect(lines).toContain("PASS  /h,,,true");
  });
});

describe("the stand-in model", () => {
  it("answers the core's own model client, at once and as a stream", async () => {
    const { ANSWER, startStandIn } = (await import(/* @vite-ignore */ trialModule("stand-in-model.mjs"))) as { ANSWER: string; startStandIn: () => Promise<{ url: string; stop: () => void }> };
    const model = await startStandIn();
    try {
      const asked = { provider: { id: "trial", baseUrl: model.url }, model: "stand-in", messages: [{ role: "user" as const, content: "Hi" }] };
      expect(await chat(asked)).toBe(ANSWER);
      const heard: string[] = [];
      expect((await chatTurn({ ...asked, onText: (text) => heard.push(text) })).content).toBe(ANSWER);
      expect(heard.join("")).toBe(ANSWER);
    } finally {
      model.stop();
    }
  });
});

describe("the docs site's trial", () => {
  it("passes on the docs as they are", () => {
    const { code, lines, left } = runScript(join(TRIALS, "docs-site.mjs"));
    expect(lines.filter((line) => !line.startsWith("PASS"))).toEqual(["The docs site on a static host, under a sub-path"]);
    expect(code).toBe(0);
    expect(left).toEqual([]);
  }, TRIAL_LIMIT_MS);
});

describe.skipIf(process.platform === "win32")("the Docker trial", () => {
  it("removes only what it made when the image does not build", () => {
    const bin = join(top, "bin");
    const log = join(top, "docker.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *" build "*) echo "no such base image" >&2; exit 17 ;; esac\n`, { mode: 0o755 });
    const { code, lines } = runScript(join(TRIALS, "docker.mjs"), { PATH: `${bin}${delimiter}${process.env.PATH}` });
    expect(code).toBe(1);
    const name = /annex-trial-[0-9a-f]{8}/.exec(lines[0]!)![0];
    expect(lines).toContain("FAIL  the image builds");
    expect(lines).toContain("      no such base image");
    const calls = readFileSync(log, "utf8").trim().split("\n");
    expect(calls.slice(-2)).toEqual([`compose -p ${name} -f compose.yaml -f scripts/trials/compose.yaml down --volumes --remove-orphans`, `image rm annex-core:${name}`]);
    expect(calls.filter((call) => call.startsWith("compose -p")).every((call) => call.startsWith(`compose -p ${name} `))).toBe(true);
    for (const file of ["compose.yaml", "docker-config.yaml", "stand-in-model.mjs"]) expect(existsSync(join(TRIALS, file))).toBe(true);
  }, TRIAL_LIMIT_MS);
});
