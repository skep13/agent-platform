import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MlflowTracker, normalizeTrackers, TensorboardTracker, TrackerError, trackersFrom, WandbTracker, wandbMetrics } from "../src/trackers.js";

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
const servers: { close: () => void }[] = [];

async function fakeServer(handler: Handler): Promise<{ url: string; seen: { url: string; auth: string | undefined; body: string }[] }> {
  const seen: { url: string; auth: string | undefined; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push({ close: () => server.close() });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const json = (res: ServerResponse, value: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(typeof value === "string" ? value : JSON.stringify(value));
};

afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

describe("MLflow", () => {
  it("reads a run's status, params and each metric's history over the REST API", async () => {
    const fake = await fakeServer((req, _body, res) => {
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/api/2.0/mlflow/runs/get") return json(res, { run: { info: { status: "FAILED" }, data: { metrics: [{ key: "loss" }, { key: "acc" }], params: [{ key: "lr", value: "0.1" }] } } });
      if (url.pathname === "/api/2.0/mlflow/metrics/get-history") {
        const key = url.searchParams.get("metric_key");
        return json(res, `{"metrics":[{"key":"${key}","value":0.5,"step":2},{"key":"${key}","value":${key === "loss" ? '"NaN"' : 0.9},"step":3},{"key":"${key}","value":1,"step":1}]}`);
      }
      json(res, { error_code: "ENDPOINT_NOT_FOUND" }, 404);
    });
    const snapshot = await new MlflowTracker(fake.url, "tok").read("abc");
    expect(snapshot.state).toBe("failed");
    expect(snapshot.params).toEqual({ lr: "0.1" });
    expect(snapshot.metrics.acc!.map((p) => p.step)).toEqual([1, 2, 3]);
    expect(Number.isNaN(snapshot.metrics.loss!.at(-1)!.value)).toBe(true);
    expect(fake.seen[0]!.url).toBe("/api/2.0/mlflow/runs/get?run_id=abc");
    expect(fake.seen.every((s) => s.auth === "Bearer tok")).toBe(true);
  });

  it("reads the largest number as infinite, which is how a real server stores infinity", async () => {
    const fake = await fakeServer((req, _body, res) => {
      if (req.url!.includes("/runs/get?")) return json(res, { run: { info: { status: "RUNNING" }, data: { metrics: [{ key: "loss" }] } } });
      json(res, '{"metrics":[{"key":"loss","value":1.7976931348623157e+308,"step":1},{"key":"loss","value":-1.7976931348623157e+308,"step":2}]}');
    });
    expect((await new MlflowTracker(fake.url, null).read("abc")).metrics.loss!.map((p) => p.value)).toEqual([Infinity, -Infinity]);
  });

  it("says when the server refuses, without repeating the token", async () => {
    const fake = await fakeServer((_req, _body, res) => json(res, { message: "bad token tok" }, 401));
    const err = await new MlflowTracker(fake.url, "tok").read("abc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TrackerError);
    expect(String(err)).toContain("HTTP 401");
    expect(String(err)).not.toContain("bad token");
  });

  it("pings the experiments search", async () => {
    const fake = await fakeServer((_req, _body, res) => json(res, { experiments: [] }));
    expect(await new MlflowTracker(fake.url, null).ping()).toContain("MLflow answers");
    expect(fake.seen[0]!.url).toBe("/api/2.0/mlflow/experiments/search?max_results=1");
    expect(fake.seen[0]!.auth).toBeUndefined();
  });
});

describe("Weights & Biases", () => {
  it("reads a run through the GraphQL API with the API key as basic auth", async () => {
    const fake = await fakeServer((_req, body, res) => {
      const { variables } = JSON.parse(body) as { variables: Record<string, unknown> };
      json(res, {
        data: {
          project: {
            run: {
              name: variables.name,
              state: "crashed",
              config: JSON.stringify({ lr: { value: 0.01 }, _wandb: { value: {} } }),
              summaryMetrics: "{}",
              history: ['{"_step": 0, "loss": 2.5, "_runtime": 3}', '{"_step": 1, "loss": NaN}', "not json"],
            },
          },
        },
      });
    });
    const snapshot = await new WandbTracker(fake.url, "k3y").read("me/proj/run1");
    expect(snapshot.state).toBe("failed");
    expect(snapshot.params).toEqual({ lr: "0.01" });
    expect(snapshot.metrics.loss!.map((p) => p.step)).toEqual([0, 1]);
    expect(Number.isNaN(snapshot.metrics.loss![1]!.value)).toBe(true);
    expect(snapshot.metrics._runtime).toBeUndefined();
    expect(fake.seen[0]!.url).toBe("/graphql");
    expect(fake.seen[0]!.auth).toBe(`Basic ${Buffer.from("api:k3y").toString("base64")}`);
    expect(JSON.parse(fake.seen[0]!.body).variables).toMatchObject({ entity: "me", project: "proj", name: "run1" });
  });

  it("refuses a run name that is not entity/project/run and reports GraphQL errors", async () => {
    const fake = await fakeServer((_req, _body, res) => json(res, { errors: [{ message: "permission denied for k3y" }] }));
    const tracker = new WandbTracker(fake.url, "k3y");
    await expect(tracker.read("just-a-run")).rejects.toThrow(/entity\/project\/run-id/);
    const err = String(await tracker.read("a/b/c").catch((e: unknown) => e));
    expect(err).toContain("refused the query");
    expect(err).not.toContain("k3y");
  });

  it("keeps the latest points and skips private keys", () => {
    const rows = Array.from({ length: 600 }, (_, i) => JSON.stringify({ _step: i, loss: i }));
    const metrics = wandbMetrics(rows);
    expect(metrics.loss).toHaveLength(500);
    expect(metrics.loss![0]!.step).toBe(100);
  });
});

describe("TensorBoard", () => {
  it("reads scalar tags and points for one run", async () => {
    const fake = await fakeServer((req, _body, res) => {
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/data/plugin/scalars/tags") return json(res, { train: { loss: {}, acc: {} }, eval: { loss: {} } });
      if (url.pathname === "/data/plugin/scalars/scalars") return json(res, [[1.0, 10, 0.5], [2.0, 20, url.searchParams.get("tag") === "loss" ? 0.4 : 0.8]]);
      if (url.pathname === "/data/runs") return json(res, ["train", "eval"]);
      json(res, {}, 404);
    });
    const tracker = new TensorboardTracker(fake.url);
    const snapshot = await tracker.read("train");
    expect(snapshot.state).toBe("unknown");
    expect(snapshot.metrics).toEqual({ loss: [{ step: 10, value: 0.5 }, { step: 20, value: 0.4 }], acc: [{ step: 10, value: 0.5 }, { step: 20, value: 0.8 }] });
    expect(fake.seen.some((s) => s.url === "/data/plugin/scalars/scalars?run=train&tag=loss")).toBe(true);
    await expect(tracker.read("missing")).rejects.toThrow(/no run "missing"/);
    expect(await tracker.ping()).toContain("TensorBoard answers");
  });
});

describe("tracker settings", () => {
  it("reads the trackers section", () => {
    expect(normalizeTrackers(undefined)).toEqual({ mlflow: null, wandb: null, tensorboard: null });
    expect(normalizeTrackers({ mlflow: { url: "http://mlflow.test:5000/" }, wandb: {}, tensorboard: { url: "http://tb.test:6006" } })).toEqual({
      mlflow: { url: "http://mlflow.test:5000", tokenEnv: null },
      wandb: { url: "https://api.wandb.ai", apiKeyEnv: "WANDB_API_KEY" },
      tensorboard: { url: "http://tb.test:6006" },
    });
  });

  it("refuses bad settings", () => {
    expect(() => normalizeTrackers({ comet: {} })).toThrow(/unknown keys: comet/);
    expect(() => normalizeTrackers({ mlflow: { url: "ftp://x" } })).toThrow(/http or https/);
    expect(() => normalizeTrackers({ mlflow: { url: "http://u:p@x" } })).toThrow(/user name or password/);
    expect(() => normalizeTrackers({ wandb: { apiKeyEnv: "not a name" } })).toThrow(/environment variable/);
  });

  it("leaves out Weights & Biases when its key is missing, and says so", () => {
    const set = trackersFrom(normalizeTrackers({ wandb: {}, mlflow: { url: "http://m.test" } }), {});
    expect(Object.keys(set.trackers)).toEqual(["mlflow"]);
    expect(set.problems[0]).toContain("WANDB_API_KEY");
  });
});
