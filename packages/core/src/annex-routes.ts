import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AnnexError, type AnnexNetwork } from "./annex-network.js";
import type { Env, RouteMount } from "./server.js";

const limitBody = bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: "request body is too large" }, 413) });
const OWNER_ONLY = "only the owner can use the Annex link";

function ownerOnly(handler: (c: Context<Env>) => Response | Promise<Response>) {
  return (c: Context<Env>) => (c.get("principal").kind === "owner" ? handler(c) : c.json({ error: OWNER_ONLY }, 403));
}

async function answer(c: Context, action: () => Promise<unknown> | unknown): Promise<Response> {
  try {
    return c.json((await action()) as object);
  } catch (e) {
    if (!(e instanceof AnnexError)) throw e;
    return c.json({ error: e.message }, e.status as 400);
  }
}

async function bodyOf(c: Context): Promise<Record<string, unknown>> {
  const body = (await c.req.json().catch(() => ({}))) as unknown;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** The Global tab: link Oriel to Annex and use the shared sandbox. Owner only. */
export function annexRoutes(network: AnnexNetwork): RouteMount {
  return (app) => {
    app.get("/api/annex", ownerOnly((c) => answer(c, () => network.status())));
    app.post("/api/annex/link", limitBody, ownerOnly(async (c) => {
      const body = await bodyOf(c);
      return answer(c, () => network.link(String(body.token ?? "")));
    }));
    app.post("/api/annex/unlink", ownerOnly((c) => answer(c, () => { network.unlink(); return { ok: true }; })));
    app.post("/api/annex/sandbox", limitBody, ownerOnly(async (c) => {
      const body = await bodyOf(c);
      return answer(c, () => network.sandboxRun(body.files as never, String(body.title ?? "")));
    }));
    app.get("/api/annex/sandbox/:id", ownerOnly((c) => answer(c, () => network.sandboxResult(Number(c.req.param("id"))))));
  };
}
