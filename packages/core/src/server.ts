import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import type { Config } from "./config.js";
import type { Registry } from "./registry.js";
import { TaskStateError, type TaskEvent, type TaskStore } from "./tasks.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

/** The built web UI, if present (apps/web/dist). */
function webDist(): string | null {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const dir = resolve(here, "../../../apps/web/dist");
  return existsSync(join(dir, "index.html")) ? dir : null;
}

const MAX_NOTE_CHARS = 20_000;
const MAX_BODY_BYTES = 256 * 1024;
const STATUS_OF_KIND = { not_found: 404, conflict: 409, unavailable: 503 } as const;
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

function parsedHost(value: string): { host: string; hostname: string } | null {
  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    return { host: url.host.toLowerCase(), hostname: url.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function isListed(entry: { host: string; hostname: string }, allowedHosts: string[]): boolean {
  return allowedHosts.includes(entry.host) || allowedHosts.includes(entry.hostname);
}

function isKnownHost(host: string, allowedHosts: string[]): boolean {
  const parsed = parsedHost(host);
  return parsed !== null && (LOOPBACK_HOSTNAMES.includes(parsed.hostname) || isListed(parsed, allowedHosts));
}

function isOwnOrigin(origin: string | undefined, requestHost: string, allowedHosts: string[]): boolean {
  if (origin === undefined) return true;
  const parsed = parsedHost(origin);
  if (parsed === null || !origin.includes("://")) return false;
  return parsed.host === requestHost.toLowerCase() || isListed(parsed, allowedHosts);
}

export function createApp(config: Config, registry: Registry, tasks: TaskStore): Hono {
  const app = new Hono();

  const { allowedHosts } = config.server;

  app.use("/api/*", async (c, next) => {
    const requestHost = c.req.header("host") ?? new URL(c.req.url).host;
    if (!isKnownHost(requestHost, allowedHosts)) {
      return c.json({ error: `unknown host ${requestHost}: add it to server.allowedHosts in config.yaml` }, 403);
    }
    if (SAFE_METHODS.includes(c.req.method)) return next();
    if (!isOwnOrigin(c.req.header("origin"), requestHost, allowedHosts)) {
      return c.json({ error: "cross-origin request refused" }, 403);
    }
    return next();
  });

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "request body is too large" }, 413),
  });

  const transition = (action: (id: string) => unknown) => (c: Context) => {
    try {
      return c.json(action(c.req.param("id")!));
    } catch (e) {
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message }, STATUS_OF_KIND[e.kind]);
    }
  };

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/info", (c) =>
    c.json({ name: config.brand.name, version: "0.0.1", providers: registry.providers(), slots: registry.slots() }),
  );

  app.get("/api/models", (c) => c.json({ models: registry.list(), slots: registry.slots() }));

  app.post("/api/models/refresh", async (c) => {
    await registry.refresh();
    return c.json({ models: registry.list(), slots: registry.slots(), providers: registry.providers() });
  });

  app.get("/api/tasks", (c) =>
    c.json({
      tasks: tasks.list().map(({ events: _events, ...t }) => t),
    }),
  );

  app.get("/api/tasks/:id", (c) => {
    const t = tasks.get(c.req.param("id"));
    return t ? c.json(t) : c.json({ error: "not found" }, 404);
  });

  app.post("/api/tasks", limitBody, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { prompt?: unknown };
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return c.json({ error: "prompt is required" }, 400);
    if (prompt.length > 20_000) return c.json({ error: "prompt is too long" }, 413);
    const t = tasks.create(prompt);
    return c.json(t, 201);
  });

  app.post("/api/tasks/:id/stop", transition((id) => tasks.stop(id)));
  app.post("/api/tasks/:id/approve", transition((id) => tasks.approve(id)));
  app.post("/api/tasks/:id/reject", transition((id) => tasks.reject(id)));

  app.post("/api/tasks/:id/message", limitBody, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { note?: unknown } | null;
    const note = typeof body?.note === "string" ? body.note.trim() : "";
    if (!note) return c.json({ error: "note is required" }, 400);
    if (note.length > MAX_NOTE_CHARS) return c.json({ error: "note is too long" }, 413);
    return transition((id) => tasks.message(id, note))(c);
  });

  app.post("/api/stop", (c) => c.json({ stopped: tasks.stopAll() }));

  /** Live stream of every task event, for the timeline and the host screen. */
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const onEvent = (taskId: string, event: TaskEvent) => {
        void stream.writeSSE({ event: "task", data: JSON.stringify({ taskId, event }) });
      };
      tasks.on("event", onEvent);
      stream.onAbort(() => {
        tasks.off("event", onEvent);
      });
      while (!stream.aborted) {
        await stream.writeSSE({ event: "ping", data: "" });
        await stream.sleep(15_000);
      }
      tasks.off("event", onEvent);
    }),
  );

  const dist = webDist();
  if (dist) {
    const index = join(dist, "index.html");
    app.get("*", (c) => {
      if (new URL(c.req.url).pathname.startsWith("/api/")) return c.json({ error: "not found" }, 404);
      const rel = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^[/\\]+/, "");
      const file = resolve(dist, rel);
      // Unknown paths and anything outside dist get the app shell.
      const target = file.startsWith(dist + sep) && existsSync(file) && extname(file) ? file : index;
      return c.body(readFileSync(target), 200, {
        "content-type": TYPES[extname(target)] ?? "application/octet-stream",
      });
    });
  }

  return app;
}
