import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Alerts } from "./alerts.js";
import type { Bottleneck } from "./bottlenecks.js";
import { encodeValue, type StoredValue } from "./run-files.js";
import { RunError, type Run, type RunStore } from "./runs.js";
import type { Env, RouteMount } from "./server.js";
import { WatcherError, type Watchers } from "./watchers.js";

const RUN_STATUS = { invalid: 400, not_found: 404, conflict: 409, unavailable: 503 } as const;
const MAX_COMPARED = 10;
const MAX_BODY_BYTES = 256 * 1024;
const limitBody = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "request body is too large" }, 413) });
const OWNER_ONLY = "only the owner token can use runs, watchers and alerts";

export function ownerOnly(handler: (c: Context<Env>) => Response | Promise<Response>) {
  return (c: Context<Env>) => (c.get("principal").kind === "owner" ? handler(c) : c.json({ error: OWNER_ONLY }, 403));
}

const idOf = (c: Context): string => c.req.param("id") ?? "";

async function bodyOf(c: Context): Promise<Record<string, unknown>> {
  const body = (await c.req.json().catch(() => ({}))) as unknown;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function runCall(c: Context, action: () => unknown, status = 200): Response {
  try {
    return c.json(action() as object, status as 200);
  } catch (e) {
    if (!(e instanceof RunError)) throw e;
    return c.json({ error: e.message }, RUN_STATUS[e.kind]);
  }
}

function listed(run: Run): Omit<Run, "metrics"> & { latest: Record<string, StoredValue | null> } {
  const { metrics, ...rest } = run;
  return { ...rest, latest: Object.fromEntries(Object.entries(metrics).map(([name, points]) => { const last = points.at(-1); return [name, last ? encodeValue(last.value) : null]; })) };
}

function shown(run: Run): Omit<Run, "metrics"> & { metrics: Record<string, { step: number; value: StoredValue }[]> } {
  return { ...run, metrics: Object.fromEntries(Object.entries(run.metrics).map(([name, points]) => [name, points.map((p) => ({ step: p.step, value: encodeValue(p.value) }))])) };
}

export function runRoutes(runs: RunStore, alerts: Alerts): RouteMount {
  return (app) => {
    app.get("/api/alerts", ownerOnly((c) => c.json({ alerts: alerts.recent() })));
    app.get("/api/runs", ownerOnly((c) => runCall(c, () => ({ runs: runs.list().map(listed) }))));
    app.get("/api/runs/compare", ownerOnly((c) => {
      const ids = (c.req.query("ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean);
      if (ids.length < 2 || ids.length > MAX_COMPARED) return c.json({ error: `ids must name 2 to ${MAX_COMPARED} runs, separated by commas` }, 400);
      return runCall(c, () => runs.compare(ids));
    }));
    app.post("/api/runs", limitBody, ownerOnly(async (c) => {
      const body = await bodyOf(c);
      return runCall(c, () => shown(runs.start(body)), 201);
    }));
    app.post("/api/runs/track", limitBody, ownerOnly(async (c) => {
      const body = await bodyOf(c);
      return runCall(c, () => shown(runs.track(body)), 201);
    }));
    app.get("/api/runs/:id", ownerOnly((c) => runCall(c, () => ({ ...shown(runs.get(idOf(c))), log: runs.logTail(idOf(c)) }))));
    app.post("/api/runs/:id/stop", limitBody, ownerOnly((c) => runCall(c, () => shown(runs.stop(idOf(c), "by the owner")))));
    app.post("/api/runs/:id/fix", limitBody, ownerOnly((c) => runCall(c, () => shown(runs.requestFix(idOf(c))), 202)));
    app.post("/api/runs/:id/restart", limitBody, ownerOnly((c) => runCall(c, () => shown(runs.restart(idOf(c))), 201)));
  };
}

const WATCHER_STATUS = { not_found: 404, conflict: 409 } as const;

export function watcherRoutes(watchers: Watchers): RouteMount {
  return (app) => {
    app.get("/api/watchers", ownerOnly((c) => c.json({ watchers: watchers.list() })));
    app.post("/api/watchers/:name/check", limitBody, ownerOnly(async (c) => {
      try {
        return c.json(await watchers.check(c.req.param("name") ?? ""));
      } catch (e) {
        if (!(e instanceof WatcherError)) throw e;
        return c.json({ error: e.message }, WATCHER_STATUS[e.kind]);
      }
    }));
  };
}

export function bottleneckRoutes(bottlenecks: () => Bottleneck[]): RouteMount {
  return (app) => {
    app.get("/api/bottlenecks", ownerOnly((c) => c.json({ bottlenecks: bottlenecks() })));
  };
}
