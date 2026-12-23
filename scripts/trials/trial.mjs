import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const START_LIMIT_MS = 60_000;
const STOP_LIMIT_MS = 10_000;
const POLL_MS = 250;
const LAST_LINES = 12;
const STOP_SIGNALS = ["SIGINT", "SIGTERM"];
const KEPT_FROM_THE_ENVIRONMENT = /^(PATH|PATHEXT|SystemRoot|windir|ComSpec|TEMP|TMP|TMPDIR|LANG|DOCKER_\w+|npm_config_\w+|https?_proxy|no_proxy)$/i;

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const CORE = join(ROOT, "packages/core/dist/main.js");
export const CLI = join(ROOT, "packages/cli/dist/main.js");

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export function check(isTrue, problem) {
  if (!isTrue) throw new Error(problem);
}

export async function until(condition, problem, limitMs = START_LIMIT_MS) {
  for (const end = Date.now() + limitMs; Date.now() < end; await pause(POLL_MS)) {
    const found = await condition();
    if (found) return found;
  }
  throw new Error(problem);
}

export function environmentFor(home, extra = {}) {
  const kept = Object.entries(process.env).filter(([name]) => KEPT_FROM_THE_ENVIRONMENT.test(name));
  return { ...Object.fromEntries(kept), HOME: home, USERPROFILE: home, ...extra };
}

export function ask(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((done, failed) => {
    const sent = body === undefined ? undefined : JSON.stringify(body);
    const outgoing = request(url, { method, headers: { ...(sent ? { "content-type": "application/json" } : {}), ...headers }, agent: false }, (reply) => {
      let text = "";
      reply.setEncoding("utf8").on("data", (part) => (text += part)).on("error", failed).on("end", () => done({ status: reply.statusCode, headers: reply.headers, text }));
    });
    outgoing.on("error", failed).setTimeout(START_LIMIT_MS, () => outgoing.destroy(new Error(`${url} did not answer`)));
    outgoing.end(sent);
  });
}

export const bearer = (token) => ({ authorization: `Bearer ${token}` });

export async function isHealthy(url) {
  return (await ask(`${url}/api/health`).catch(() => undefined))?.status === 200;
}

export function freePort() {
  return new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const lastLines = (text) => text.trim().split("\n").slice(-LAST_LINES).join("\n");

class Trial {
  endings = [];

  onEnd(ending) {
    this.endings.push(ending);
  }

  temporaryFolder() {
    const folder = mkdtempSync(join(tmpdir(), "annex-trial-"));
    this.onEnd(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    return folder;
  }

  async step(name, work) {
    try {
      const result = await work();
      console.log(`PASS  ${name}`);
      return result;
    } catch (error) {
      console.log(`FAIL  ${name}\n      ${error.message.replaceAll("\n", "\n      ")}`);
      throw error;
    }
  }

  run(command, args, { exitCodes = [0], ...options } = {}) {
    return new Promise((done, failed) => {
      const child = spawn(command, args, { cwd: ROOT, windowsHide: true, ...options, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part) => (output += part));
      this.onEnd(() => child.exitCode === null && child.kill());
      child.on("error", (error) => failed(new Error(`${command} could not be started: ${error.message}`)));
      child.on("close", (code) => (exitCodes.includes(code) ? done(output) : failed(new Error(`${[command, ...args].join(" ")} ended with ${code}\n${lastLines(output)}`))));
    });
  }

  async startCore(command, args, { home, config }) {
    const child = spawn(command, args, { cwd: home, windowsHide: true, env: environmentFor(home, { AGENT_PLATFORM_CONFIG: config, ANNEX_EXIT_WITH_PARENT: "1" }) });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part) => (output += part));
    child.stdin.on("error", () => undefined);
    const ended = new Promise((done) => child.on("close", done).on("error", (error) => done(error.message)));
    const stop = async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_LIMIT_MS);
      const code = await ended;
      clearTimeout(timer);
      check(code === 0, `the core ended with ${code} instead of 0\n${lastLines(output)}`);
    };
    this.onEnd(() => stop().catch(() => undefined));
    const hasEnded = ended.then(() => true);
    const url = await until(async () => {
      check(!(await Promise.race([hasEnded, pause(0)])), `the core stopped before it was ready\n${lastLines(output)}`);
      return /^annex-ready (\S+)$/m.exec(output)?.[1];
    }, `the core was not ready in time\n${lastLines(output)}`);
    return { url, stop, token: readFileSync(join(dirname(config), "data/owner-token"), "utf8").trim() };
  }

  async end() {
    const problems = [];
    for (const ending of this.endings.splice(0).reverse()) {
      try {
        await ending();
      } catch (error) {
        problems.push(error.message);
      }
    }
    return problems;
  }
}

export async function runTrial(title, work) {
  const trial = new Trial();
  const stopOnSignal = async () => {
    console.log("FAIL  stopped before the end");
    await trial.end();
    process.exit(1);
  };
  for (const signal of STOP_SIGNALS) process.once(signal, stopOnSignal);
  console.log(title);
  const hasFailed = await work(trial).then(() => false, () => true);
  const leftBehind = await trial.end();
  console.log(leftBehind.length ? `FAIL  clean up\n      ${leftBehind.join("\n      ")}` : "PASS  clean up");
  console.log(hasFailed ? "FAIL: stopped at the first step that failed" : leftBehind.length ? "FAIL: something was left behind" : "PASS: every step");
  process.exit(hasFailed || leftBehind.length ? 1 : 0);
}

export function writeConfig(home, port, modelUrl, { server = {}, ...settings } = {}) {
  const config = join(home, "config.yaml");
  writeFileSync(config, JSON.stringify({ server: { host: "127.0.0.1", port, auth: "token", ...server }, dataDir: "./data", providers: [{ id: "trial", baseUrl: modelUrl }], ...settings }), { mode: 0o600 });
  return config;
}

export async function finishedTask(url, token, prompt) {
  const made = await ask(`${url}/api/tasks`, { method: "POST", headers: bearer(token), body: { prompt } });
  check(made.status === 201, `the job was not taken: ${made.status} ${made.text}`);
  const { id } = JSON.parse(made.text);
  return until(async () => {
    const task = JSON.parse((await ask(`${url}/api/tasks/${id}`, { headers: bearer(token) })).text);
    check(task.status !== "failed", `the job failed: ${JSON.stringify(task.events?.at(-1))}`);
    return ["done", "awaiting_approval"].includes(task.status) && task;
  }, "the job did not finish in time");
}
