import { serve } from "@hono/node-server";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Alerts } from "../../core/src/alerts.js";
import { normalizeConfig } from "../../core/src/config.js";
import { runRoutes, watcherRoutes } from "../../core/src/ops-routes.js";
import { Registry } from "../../core/src/registry.js";
import { RunStore } from "../../core/src/runs.js";
import { Watchers } from "../../core/src/watchers.js";
import { createApp } from "../../core/src/server.js";
import { TaskStore } from "../../core/src/tasks.js";
import { parseInvocation } from "../src/args.js";
import { UsageError } from "../src/errors.js";
import { cli, until } from "./harness.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;

describe("run command parsing", () => {
  it("reads run start with options and the command after --", () => {
    expect(parse(["run", "start", "lr-sweep", "--repo", "ml", "--allow", "stop,fix", "--metric", "loss", "--stall", "50", "--", "python", "train.py", "--lr", "0.1"])).toEqual({
      name: "runStart",
      runName: "lr-sweep",
      command: ["python", "train.py", "--lr", "0.1"],
      repo: "ml",
      rules: { metric: "loss", stallPoints: 50 },
      actions: ["stop", "fix"],
    });
  });

  it("reads the other run commands", () => {
    expect(parse(["runs"])).toEqual({ name: "runList" });
    expect(parse(["run", "track", "wandb", "me/proj/abc", "baseline", "--above", "5", "--metric", "loss"])).toEqual({ name: "runTrack", tracker: "wandb", ref: "me/proj/abc", runName: "baseline", rules: { metric: "loss", above: 5 } });
    expect(parse(["run", "show", "ab12"])).toEqual({ name: "runShow", id: "ab12" });
    expect(parse(["run", "compare", "a", "b", "c"])).toEqual({ name: "runCompare", ids: ["a", "b", "c"] });
    expect(parse(["alerts"])).toEqual({ name: "alerts" });
    expect(parse(["watchers"])).toEqual({ name: "watchers" });
    expect(parse(["watcher", "check", "app-ci"])).toEqual({ name: "watcherCheck", watcher: "app-ci" });
    expect(() => parse(["watcher", "app-ci"])).toThrow(/watcher check/);
  });

  it("refuses wrong use", () => {
    expect(() => parse(["run", "start", "x"])).toThrow(UsageError);
    expect(() => parse(["run", "start", "x", "--stall", "5", "--", "python"])).toThrow(/need --metric/);
    expect(() => parse(["run", "start", "x", "--allow", "delete", "--", "python"])).toThrow(/--allow/);
    expect(() => parse(["run", "track", "comet", "r", "n"])).toThrow(/Usage/);
    expect(() => parse(["run", "show", "a", "--allow", "stop"])).toThrow(/applies only/);
    expect(() => parse(["start", "hello", "--metric", "loss"])).toThrow(/does not apply/);
    expect(() => parse(["run", "compare", "a"])).toThrow(/compare/);
    expect(() => parse(["run", "explode"])).toThrow(/Unknown run command/);
  });
});

describe("run commands against a core", () => {
  let server: Server;
  let url = "";
  let runs: RunStore;
  beforeAll(async () => {
    const repo = mkdtempSync(join(tmpdir(), "annex-cli-runs-repo-"));
    const config = normalizeConfig({ server: { auth: "off" } });
    const registry = new Registry(config, async () => []);
    const store = new TaskStore(registry, async () => "", null, 1, config.tasks.split);
    const alerts = new Alerts(() => []);
    const watchers = new Watchers({ dataDir: mkdtempSync(join(tmpdir(), "annex-cli-watchers-")), settings: [{ name: "models", kind: "models", every: 5, actions: [] }], alerts, resolveRepo: () => null, models: { providers: () => [{ id: "gpu", baseUrl: "http://127.0.0.1:1", online: false, models: 0 }], slots: () => ({ router: "a", worker: "a", overseer: "a" }) } });
    runs = new RunStore({ dataDir: mkdtempSync(join(tmpdir(), "annex-cli-runs-data-")), resolveRepo: () => repo, trackers: () => ({}), alerts });
    const app = createApp(config, registry, store, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, { mounts: [runRoutes(runs, alerts), watcherRoutes(watchers)] });
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
    await new Promise<void>((resolve) => server.once("listening", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    runs.stopAll();
    server.closeAllConnections();
    server.close();
  });

  it("starts, lists, shows, compares and stops runs", async () => {
    const started = await cli(["--server", url, "run", "start", "first", "--", process.execPath, "-e", "console.log('step=1 loss=0.5')"], null);
    expect(started.code).toBe(0);
    const first = /Started run (\w+)/.exec(started.out)![1]!;
    await until(() => runs.get(first).status === "finished");
    const second = /Started run (\w+)/.exec((await cli(["--server", url, "run", "start", "second", "--", process.execPath, "-e", "console.log('loss=0.7'); setTimeout(() => {}, 20000)"], null)).out)![1]!;
    await until(() => runs.get(second).metrics.loss !== undefined);
    expect((await cli(["--server", url, "runs"], null)).out).toMatch(new RegExp(`${first}\\s+finished\\s+first\\s+loss 0\\.5`));
    const shown = await cli(["--server", url, "run", "show", first.slice(0, 6)], null);
    expect(shown.out).toContain("loss: 1=0.5");
    expect(shown.out).toContain("may: alert only");
    expect(shown.out).toContain("step=1 loss=0.5");
    expect((await cli(["--server", url, "run", "compare", first, second], null)).out).toContain("loss: ");
    expect((await cli(["--server", url, "run", "stop", second], null)).out).toContain(`Stopping run ${second}`);
    await until(() => runs.get(second).status === "stopped");
    expect((await cli(["--server", url, "alerts"], null)).out).toContain("Run first: finished");
    const missing = await cli(["--server", url, "run", "show", "zzzz"], null);
    expect(missing.code).toBe(1);
  });

  it("lists watchers and checks one now", async () => {
    expect((await cli(["--server", url, "watchers"], null)).out).toMatch(/^models\s+models\s+unknown\s+every 5 min, alert only/);
    const checked = await cli(["--server", url, "watcher", "check", "models"], null);
    expect(checked.out).toContain("Model servers not answering: gpu.");
    expect((await cli(["--server", url, "alerts"], null)).out).toContain("Watcher models: Model servers not answering: gpu.");
    expect((await cli(["--server", url, "watcher", "check", "nope"], null)).code).toBe(1);
  });
});
