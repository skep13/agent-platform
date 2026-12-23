import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const START_MS = 90_000;
const coreDir = resolve(import.meta.dirname, "..");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const listening = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

/** A model server that lists one model and never finishes an answer. */
async function slowModel(): Promise<string> {
  const server = createServer((req, res) => {
    if (req.url?.endsWith("/models")) res.end(JSON.stringify({ data: [{ id: "slow" }] }));
  });
  const port = await listening(server);
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${port}/v1`;
}

/** The real core on `home`'s data folder, started as the desktop app starts it. */
function startCore(home: string, port: number, model: string) {
  const config = join(home, `config-${port}-${Math.random().toString(16).slice(2)}.yaml`);
  writeFileSync(config, `server:\n  port: ${port}\n  auth: token\ndataDir: ./data\ntasks:\n  queue:\n    perModel: 1\nproviders:\n  - id: test\n    baseUrl: ${model}\n`);
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: config, ANNEX_EXIT_WITH_PARENT: "1", ANNEX_STORAGE: "files" },
  });
  const core = { output: "", errors: "", stop: () => child.stdin.end(), kill: () => child.kill("SIGKILL") };
  const exit = new Promise<number | null>((done) => child.on("close", done));
  const ready = new Promise<string | null>((done) => {
    child.stdout.on("data", (d: Buffer) => {
      core.output += d.toString("utf8");
      const line = /^annex-ready (\S+)$/m.exec(core.output);
      if (line) done(line[1]!);
    });
    void exit.then(() => done(null));
  });
  child.stderr.on("data", (d: Buffer) => (core.errors += d.toString("utf8")));
  child.stdin.on("error", () => undefined);
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exit;
  });
  return Object.assign(core, { exit, ready });
}

const newHome = () => mkdtempSync(join(tmpdir(), "annex-one-"));
const stored = (home: string) => readFileSync(join(home, "data", "tasks.json"), "utf8");
const until = async (what: () => boolean | Promise<boolean>) => {
  while (!(await what())) await new Promise((r) => setTimeout(r, 50));
};

describe("one core on a data folder", () => {
  it("a second core changes no job, on the same port or another, and the folder is free again after a crash", async () => {
    const home = newHome();
    const model = await slowModel();
    const first = startCore(home, 0, model);
    const url = (await first.ready)!;
    const headers = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(home, "data", "owner-token"), "utf8").trim()}` };
    for (const prompt of ["one", "two"]) await fetch(`${url}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ prompt }) });
    const states = async () => ((await (await fetch(`${url}/api/tasks`, { headers })).json()) as { tasks: { status: string }[] }).tasks.map((t) => t.status).sort();
    await until(async () => (await states()).join() === "queued,running");
    const before = stored(home);

    for (const port of [Number(new URL(url).port), 0]) {
      const second = startCore(home, port, model);
      expect(await second.ready).toBeNull();
      expect(await second.exit).toBe(1);
      expect(stored(home)).toBe(before);
      expect(second.errors.trim()).toMatch(/^data error: another core is using .*data/i);
    }
    expect(await states()).toEqual(["queued", "running"]);

    first.kill();
    await first.exit;
    const next = startCore(home, 0, model);
    expect(await next.ready).not.toBeNull();
  }, START_MS);

  it("a core whose port is taken leaves its stored jobs as they were", async () => {
    const home = newHome();
    const model = await slowModel();
    const other = createServer(() => undefined);
    const port = await listening(other);
    cleanups.push(() => other.close());
    mkdirSync(join(home, "data"));
    const jobs = [{ id: "0b7a73c8-0000-4000-8000-000000000001", prompt: "one", createdAt: "2026-12-22T10:00:00.000Z", status: "queued", events: [{ type: "created", at: "2026-12-22T10:00:00.000Z" }] }];
    writeFileSync(join(home, "data", "tasks.json"), JSON.stringify(jobs));
    const before = stored(home);
    const core = startCore(home, port, model);
    expect(await core.exit).toBe(1);
    expect(stored(home)).toBe(before);
    expect(core.errors.trim()).toMatch(new RegExp(`^port error: .*${port}.*in use`));
    expect(existsSync(join(home, "data", "owner-token"))).toBe(false);
    expect(readdirSync(join(home, "data")).sort()).toEqual(["core.lock", "tasks.json"]);
  }, START_MS);
});
