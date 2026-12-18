import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { Alerts } from "../src/alerts.js";
import type { Principal } from "../src/auth.js";
import { runRoutes } from "../src/ops-routes.js";
import { RunStore } from "../src/runs.js";
import type { Env } from "../src/server.js";
import type { RemoteApprover, TaskOptions } from "../src/tasks.js";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-runfix-${name}-`));

async function until(check: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const quick = [process.execPath, "-e", 'console.log("loss=1")'];

function approverSaying(yes: boolean | null): RemoteApprover & { asked: string[] } {
  const asked: string[] = [];
  return { asked, reachable: () => yes !== null, channel: () => "discord", confirm: async (q) => (asked.push(q), { yes: yes === true, who: "owner" }), };
}

function setup(principal: Principal, opts: { approver?: RemoteApprover; listed?: () => boolean; noJobs?: boolean } = {}) {
  const repo = tmp("repo");
  const jobs: { prompt: string; options: TaskOptions }[] = [];
  const alerts = new Alerts(() => []);
  const listed = opts.listed ?? (() => true);
  const runs = new RunStore({
    dataDir: tmp("data"),
    resolveRepo: (given) => (listed() && (given === undefined || given === repo) ? repo : null),
    trackers: () => ({}),
    alerts,
    approver: () => opts.approver,
    ...(opts.noJobs ? {} : { startJob: (prompt: string, options: TaskOptions) => (jobs.push({ prompt, options }), { id: `job-${jobs.length}` }) }),
  });
  const hono = new Hono<Env>();
  hono.use("*", async (c, next) => (c.set("principal", principal), next()));
  runRoutes(runs, alerts)(hono);
  const call = async (method: string, path: string) => {
    const res = await hono.request(path, { method });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const start = async (actions: string[]) => {
    const run = runs.start({ name: "sweep", command: quick, actions });
    await until(() => runs.get(run.id).status === "finished");
    return run;
  };
  return { runs, call, jobs, start };
}

describe("asking for a fix by hand", () => {
  it("starts the fix job once the owner says yes, like a rule would", async () => {
    const approver = approverSaying(true);
    const { runs, call, jobs, start } = setup({ kind: "owner" }, { approver });
    const run = await start(["fix"]);
    const res = await call("POST", `/api/runs/${run.id}/fix`);
    expect(res.status).toBe(202);
    await until(() => jobs.length === 1);
    expect(approver.asked[0]).toContain("sweep");
    expect(jobs[0]!.options).toMatchObject({ skill: "code", repo: run.repo });
    expect(jobs[0]!.prompt).toContain("loss: ");
    expect(runs.get(run.id).notes.at(-1)!.text).toContain("job-1");
  });

  it("starts no job when the owner says no or nobody can be asked", async () => {
    const no = setup({ kind: "owner" }, { approver: approverSaying(false) });
    const run = await no.start(["fix"]);
    expect((await no.call("POST", `/api/runs/${run.id}/fix`)).status).toBe(202);
    await until(() => no.runs.get(run.id).notes.some((n) => /chose not to/.test(n.text)));
    expect(no.jobs).toEqual([]);
    const nobody = setup({ kind: "owner" }, { approver: approverSaying(null) });
    const other = await nobody.start(["fix"]);
    expect((await nobody.call("POST", `/api/runs/${other.id}/fix`)).status).toBe(503);
    expect(nobody.jobs).toEqual([]);
  });

  it("refuses a named token before anything is asked", async () => {
    const approver = approverSaying(true);
    const { call, jobs, start } = setup({ kind: "named", name: "laptop" }, { approver });
    const run = await start(["fix"]);
    expect((await call("POST", `/api/runs/${run.id}/fix`)).status).toBe(403);
    expect(approver.asked).toEqual([]);
    expect(jobs).toEqual([]);
  });

  it("refuses a run that does not allow fixes, a repository that is no longer listed, and a server without a coding agent", async () => {
    const approver = approverSaying(true);
    let listed = true;
    const { call, jobs, start } = setup({ kind: "owner" }, { approver, listed: () => listed });
    const plain = await start([]);
    expect((await call("POST", `/api/runs/${plain.id}/fix`)).status).toBe(409);
    const allowed = await start(["fix"]);
    listed = false;
    expect((await call("POST", `/api/runs/${allowed.id}/fix`)).status).toBe(409);
    expect((await call("POST", "/api/runs/nope/fix")).status).toBe(404);
    expect(approver.asked).toEqual([]);
    expect(jobs).toEqual([]);
    const bare = setup({ kind: "owner" }, { approver, noJobs: true });
    const run = await bare.start(["fix"]);
    expect((await bare.call("POST", `/api/runs/${run.id}/fix`)).status).toBe(503);
  });

  it("does not ask twice while a question is open", async () => {
    let answer: (value: { yes: boolean; who: string }) => void = () => undefined;
    const approver: RemoteApprover = { reachable: () => true, channel: () => "discord", confirm: () => new Promise((resolve) => (answer = resolve)) };
    const { call, jobs, start } = setup({ kind: "owner" }, { approver });
    const run = await start(["fix"]);
    expect((await call("POST", `/api/runs/${run.id}/fix`)).status).toBe(202);
    expect((await call("POST", `/api/runs/${run.id}/fix`)).status).toBe(409);
    answer({ yes: true, who: "owner" });
    await until(() => jobs.length === 1);
    expect((await call("POST", `/api/runs/${run.id}/fix`)).status).toBe(202);
  });
});
