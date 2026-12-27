import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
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

const FAKE_CORE = `const fs = require("node:fs"); fs.mkdirSync("data"); fs.writeFileSync("data/owner-token", "t"); console.log("annex-ready http://127.0.0.1:1"); process.stdin.on("end", () => process.exit(Number(process.argv[1]))).resume();`;
const stopACoreThatEndsWith = (code: number) => `const core = await trial.startCore(process.execPath, ["-e", ${JSON.stringify(FAKE_CORE)}, "${code}"], { home: folder, config: folder + "/config.yaml" }); await trial.step("the core stops", core.stop);`;

function stepsFile(steps: string) {
  const file = join(mkdtempSync(join(top, "steps-")), "steps.mjs");
  writeFileSync(file, `import { writeFileSync } from "node:fs"; import { spawn } from "node:child_process"; import { check, runTrial } from ${JSON.stringify(trialModule("trial.mjs"))};\nawait runTrial("A trial", async (trial) => { const folder = trial.temporaryFolder(); writeFileSync(folder + "/made", "x"); ${steps} });\n`);
  return file;
}

const runSteps = (steps: string) => runScript(stepsFile(steps));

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

  it("fails when the core does not end with 0 on a stop", () => {
    expect(runSteps(stopACoreThatEndsWith(0)).lines).toContain("PASS  the core stops");
    const { code, lines } = runSteps(stopACoreThatEndsWith(3));
    expect(lines).toContain("      the core ended with 3 instead of 0");
    expect(code).toBe(1);
  }, TRIAL_LIMIT_MS);

  it("names a folder that it could not remove", () => {
    const { code, lines } = runSteps(`trial.onEnd(() => { throw new Error("it is busy"); }, "the folder /x"); await trial.step("one", () => 1);`);
    expect(code).toBe(1);
    expect(lines).toContain("      the folder /x may be left: it is busy");
  });

  it.skipIf(process.platform === "win32")("starts nothing more once it was stopped", () => {
    const late = (what: string) => `await ${what}.catch((error) => console.log("not started:", error.message));`;
    const { code, lines } = runSteps(`trial.onEnd(() => new Promise((done) => setTimeout(done, 500))); process.kill(process.pid, "SIGTERM"); await new Promise((done) => setTimeout(done, 100)); ${late('trial.step("late", () => 1)')} ${late('trial.run(process.execPath, ["-e", ""])')} ${late('trial.startCore(process.execPath, ["-e", ""], { home: folder, config: folder })')}`);
    expect(lines.filter((line) => line === "not started: the trial was stopped")).toHaveLength(3);
    expect(lines.at(-1)).toBe("FAIL: stopped before the end");
    expect(code).toBe(1);
  });

  it.skipIf(process.platform === "win32")("cleans up too when its terminal is closed", () => {
    const { code, lines, left } = runSteps(`process.kill(process.pid, "SIGHUP"); await new Promise((done) => setTimeout(done, 2000));`);
    expect(lines.slice(-2)).toEqual(["PASS  clean up", "FAIL: stopped before the end"]);
    expect(left).toEqual([]);
    expect(code).toBe(1);
  });

  it.skipIf(process.platform === "win32")("cleans up when nobody can read its lines any more", async () => {
    const file = stepsFile(`await trial.step("one", () => 1); await trial.step("two", () => new Promise(() => setInterval(() => console.log("still here"), 50)));`);
    const temporary = mkdtempSync(join(top, "tmp-"));
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary } });
    await new Promise((seen) => child.stdout.once("data", seen));
    child.stdout.destroy();
    child.stderr.destroy();
    await new Promise((done) => setTimeout(done, 300));
    child.kill("SIGHUP");
    expect(await new Promise((ended) => child.once("exit", ended))).toBe(1);
    expect(readdirSync(temporary)).toEqual([]);
  }, TRIAL_LIMIT_MS);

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
  const COMPOSE_FILES = "-f compose.yaml -f scripts/trials/compose.yaml";
  const DOWN_MS = 1000;

  function fakeDocker({ build, down = "", first = "" }: { build: string; down?: string; first?: string }) {
    const bin = mkdtempSync(join(top, "bin-"));
    const log = join(bin, "docker") + ".log";
    const say = (text: string) => `echo ${text} >> '${log}'`;
    writeFileSync(log, "");
    writeFileSync(join(bin, "docker"), `#!/bin/sh\n${first}\n${say('"$*"')}\ncase "$*" in\n*" build "*) ${build} ;;\n*" down "*) sleep ${DOWN_MS / 1000}; ${down || say("removed")} ;;\n"image ls "*) echo 0123abcd ;;\nesac\n`, { mode: 0o755 });
    return { env: { PATH: `${bin}${delimiter}${process.env.PATH}` }, calls: () => readFileSync(log, "utf8").trim().split("\n") };
  }

  async function stopDuringTheBuild(docker: ReturnType<typeof fakeDocker>, { signal = "SIGINT", onlyTheScript = false, alsoDuringCleanUp = false }: { signal?: NodeJS.Signals; onlyTheScript?: boolean; alsoDuringCleanUp?: boolean } = {}) {
    const child = spawn(process.execPath, [join(TRIALS, "docker.mjs")], { detached: true, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...docker.env } });
    let output = "";
    child.stdout.on("data", (part: Buffer) => (output += part.toString("utf8")));
    const ended = new Promise<number | null>((done) => child.on("close", done));
    const reaches = (call: string) => vi.waitFor(() => expect(docker.calls().some((made) => made.includes(call))).toBe(true), { timeout: TRIAL_LIMIT_MS / 2, interval: 20 });
    await reaches(" build ");
    process.kill(onlyTheScript ? child.pid! : -child.pid!, signal);
    if (alsoDuringCleanUp) {
      await reaches(" down ");
      child.kill("SIGINT");
    }
    const code = await ended;
    return { code, lines: output.trim().split("\n"), name: /annex-trial-[0-9a-f]{8}/.exec(output)![0] };
  }

  it("removes only what it made when the image does not build", () => {
    const docker = fakeDocker({ build: 'echo "no such base image" >&2; exit 17' });
    const { code, lines } = runScript(join(TRIALS, "docker.mjs"), docker.env);
    expect(code).toBe(1);
    const name = /annex-trial-[0-9a-f]{8}/.exec(lines[0]!)![0];
    expect(lines).toContain("FAIL  the image builds");
    expect(lines).toContain("      no such base image");
    const calls = docker.calls();
    expect(calls.slice(-4)).toEqual([`compose -p ${name} ${COMPOSE_FILES} down --volumes --remove-orphans`, "removed", `image ls --quiet annex-core:${name}`, `image rm annex-core:${name}`]);
    expect(calls.filter((call) => call.startsWith("compose -p")).every((call) => call.startsWith(`compose -p ${name} `))).toBe(true);
    for (const file of ["compose.yaml", "docker-config.yaml", "stand-in-model.mjs"]) expect(existsSync(join(TRIALS, file))).toBe(true);
  }, TRIAL_LIMIT_MS);

  it.each([["once", false], ["again during the clean up", true]])("on Ctrl+C, pressed %s, waits until all is removed before it says so", async (_how, alsoDuringCleanUp) => {
    const docker = fakeDocker({ build: "exec sleep 30" });
    const { code, lines, name } = await stopDuringTheBuild(docker, { alsoDuringCleanUp });
    expect(docker.calls().slice(-3)).toEqual(["removed", `image ls --quiet annex-core:${name}`, `image rm annex-core:${name}`]);
    expect(lines.slice(-2)).toEqual(["PASS  clean up", "FAIL: stopped before the end"]);
    expect(code).toBe(1);
  }, TRIAL_LIMIT_MS);

  it("ends a build that goes on after the stop before it removes anything", async () => {
    const docker = fakeDocker({ first: `trap 'sleep 0.3; echo build ended >> "$0.log"; exit 143' TERM`, build: "while :; do sleep 0.05; done" });
    await stopDuringTheBuild(docker, { signal: "SIGTERM", onlyTheScript: true });
    const calls = docker.calls();
    expect(calls).toContain("build ended");
    expect(calls.indexOf("build ended")).toBeLessThan(calls.findIndex((call) => call.includes(" down ")));
  }, TRIAL_LIMIT_MS);

  it("on Ctrl+C, says what is left when it cannot be removed", async () => {
    const docker = fakeDocker({ build: "exec sleep 30", down: 'echo "no answer from the daemon" >&2; exit 1' });
    const { code, lines, name } = await stopDuringTheBuild(docker);
    const from = lines.indexOf("FAIL  clean up");
    expect(lines.slice(from + 1)).toEqual([expect.stringContaining(`containers, networks or volumes of ${name} may be left: docker compose -p ${name}`), "      no answer from the daemon", "FAIL: stopped before the end"]);
    expect(docker.calls().at(-1)).toBe(`image rm annex-core:${name}`);
    expect(code).toBe(1);
  }, TRIAL_LIMIT_MS);
});
