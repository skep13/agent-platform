import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { whatChanged } from "./listed-program.js";
import { briefHelpersDone, runningUnshielded, StillRunning, stopUnshielded } from "./running.js";
import { SecretError, type SecretStore, type SecretView } from "./secret-store.js";
import type { Env, RouteMount } from "./server.js";

const MAX_BODY_BYTES = 32 * 1024;
const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const STATUS = { invalid: 400, unavailable: 409, not_found: 404 } as const;
const OWNER_ONLY = "only the owner token can see or change secrets";
const NOT_SECURE = "This connection is not encrypted, so a secret is not taken over it. Use https, or do it on the server itself.";
const NO_OWNER_TOKEN = "With server.auth off anyone on this computer counts as the owner, an agent's command too, so no secret can be stored or used. Set server.auth to token first.";

function changedPrograms({ files }: SecretView): { program: string; path: string; what: string }[] {
  return files.flatMap((file) => {
    const what = whatChanged(file);
    return what === null ? [] : [{ program: file.name, path: file.path, what }];
  });
}

function isSecure(c: Context): boolean {
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwarded !== undefined) return forwarded === "https";
  if (new URL(c.req.url).protocol === "https:") return true;
  const visitor = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  const isPassedOn = c.req.header("x-forwarded-for") !== undefined || c.req.header("forwarded") !== undefined;
  return !isPassedOn && (visitor === undefined || LOOPBACK.includes(visitor));
}

const STILL_RUNS = "These programs were started before a secret was stored, so nothing keeps them from reading it. Stop them (stopRunning), or say that they may go on (keepRunning, with their ids). No secret was stored.";

interface Choice {
  settings: unknown;
  stopsAll: boolean;
  kept: string[];
}

function choiceIn(body: unknown): Choice {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { settings: body, stopsAll: false, kept: [] };
  const { stopRunning = false, keepRunning = [], ...settings } = body as Record<string, unknown>;
  if (typeof stopRunning !== "boolean") throw new SecretError("stopRunning must be true or false.", "invalid");
  if (!Array.isArray(keepRunning) || keepRunning.some((id) => typeof id !== "string")) throw new SecretError("keepRunning must be a list of ids.", "invalid");
  return { settings, stopsAll: stopRunning, kept: keepRunning as string[] };
}

async function orRefuse(waiting: Promise<void>): Promise<void> {
  try {
    await waiting;
  } catch (e) {
    if (e instanceof StillRunning) throw new SecretError(e.message, "unavailable");
    throw e;
  }
}

export function secretRoutes(store: SecretStore, isOwnerKnown: boolean): RouteMount {
  const owned = (handler: (c: Context<Env>) => Response | Promise<Response>) => async (c: Context<Env>) => {
    c.header("cache-control", "no-store");
    if (c.get("principal").kind !== "owner") return c.json({ error: OWNER_ONLY }, 403);
    try {
      return await handler(c);
    } catch (e) {
      if (e instanceof SecretError) return c.json({ error: e.message }, STATUS[e.kind]);
      throw e;
    }
  };
  const nameOf = (c: Context): string => c.req.param("name") ?? "";

  return (app) => {
    app.get("/api/secrets", owned((c) => c.json({ secrets: store.list().map((secret) => ({ ...secret, changed: changedPrograms(secret) })), canStore: isOwnerKnown && store.canStore, problem: isOwnerKnown ? (store.problem ?? store.listProblem) : NO_OWNER_TOKEN, running: runningUnshielded() })));
    app.put("/api/secrets/:name", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "request body is too large" }, 413) }), owned(async (c) => {
      if (!isOwnerKnown) return c.json({ error: NO_OWNER_TOKEN }, 409);
      if (!isSecure(c)) return c.json({ error: NOT_SECURE }, 403);
      const { settings, stopsAll, kept } = choiceIn(await c.req.json().catch(() => null));
      store.checked(nameOf(c), settings);
      await orRefuse(stopsAll ? stopUnshielded() : briefHelpersDone());
      const running = runningUnshielded().filter(({ id }) => !kept.includes(id));
      if (running.length) return c.json({ error: STILL_RUNS, running }, 409);
      return c.json({ secret: store.set(nameOf(c), settings) });
    }));
    app.post("/api/secret-stores/repair", owned((c) => (isOwnerKnown ? c.json(store.repairList()) : c.json({ error: NO_OWNER_TOKEN }, 409))));
    app.delete("/api/secrets/:name", owned((c) => {
      store.remove(nameOf(c));
      return c.json({ ok: true });
    }));
  };
}
