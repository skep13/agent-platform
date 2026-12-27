import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AnnexError, handoffPrompt, type AnnexNetwork } from "./annex-network.js";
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

/** Starts an Oriel task that asks the owner before every action; returns its id. */
export type StartAskingTask = (prompt: string) => string;

/** What `annex network` uses: link Oriel to Annex, use the shared sandbox, run fixes written there. Owner only. */
export function annexRoutes(network: AnnexNetwork, startTask?: StartAskingTask): RouteMount {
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
    app.post("/api/annex/tools/:name", limitBody, ownerOnly(async (c) => {
      const name = c.req.param("name");
      const body = await bodyOf(c);
      return answer(c, () => {
        if (name !== "search" && name !== "read-page" && name !== "read-document") throw new AnnexError("no such tool", 404);
        return network.tool(name, { query: String(body.query ?? ""), url: String(body.url ?? ""), name: String(body.name ?? ""), data: String(body.data ?? "") });
      });
    }));
    app.get("/api/annex/shop", ownerOnly((c) => answer(c, async () => ({ tools: await network.shop() }))));
    app.get("/api/annex/handoffs", ownerOnly((c) => answer(c, async () => ({ handoffs: await network.handoffs() }))));
    app.post("/api/annex/handoffs/:id/run", ownerOnly((c) => answer(c, async () => {
      if (!startTask) throw new AnnexError("Set tasks.workspace in config.yaml to run fixes", 409);
      const id = Number(c.req.param("id"));
      const h = (await network.handoffs()).find((x) => x.id === id);
      if (!h) throw new AnnexError("no such handoff waiting", 404);
      if (h.status === "waiting") await network.handoffStep(id, "take");
      return { task: startTask(handoffPrompt(h)) };
    })));
    app.post("/api/annex/handoffs/:id/report", limitBody, ownerOnly(async (c) => {
      const body = await bodyOf(c);
      return answer(c, async () => {
        await network.handoffStep(Number(c.req.param("id")), "report", { ok: body.ok === true, note: String(body.note ?? "").slice(0, 4000) });
        return { ok: true };
      });
    }));
    app.post("/api/annex/handoffs/:id/decline", ownerOnly((c) => answer(c, async () => {
      await network.handoffStep(Number(c.req.param("id")), "decline");
      return { ok: true };
    })));
    app.get("/api/annex/sandbox/:id", ownerOnly((c) => answer(c, () => network.sandboxResult(Number(c.req.param("id"))))));
  };
}
