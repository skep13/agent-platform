import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { ComputerError, type Act, type Computer, type Look } from "./computer.js";
import { ownerOnly } from "./ops-routes.js";
import type { Env, RouteMount } from "./server.js";

const ACTS = new Set(["click", "double_click", "right_click", "drag", "type", "key", "scroll"]);

/** Its settings, its screen live, and the owner's own hands on it. The owner only. */
export function computerRoutes(computer: Computer): RouteMount {
  const tried = async (c: Context<Env>, work: () => unknown) => {
    try {
      return c.json((await work()) ?? { ok: true });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, e instanceof ComputerError ? 409 : 500);
    }
  };
  const bodyOf = async (c: Context<Env>): Promise<Record<string, unknown>> => {
    const body: unknown = await c.req.json().catch(() => ({}));
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  };
  return (app: Hono<Env>) => {
    app.get("/api/computer", ownerOnly((c) => c.json(computer.settings)));
    app.post("/api/computer", ownerOnly((c) =>
      tried(c, async () => {
        const { host, isOn } = await bodyOf(c);
        computer.set({ ...(typeof host === "string" ? { host } : {}), ...(typeof isOn === "boolean" ? { isOn } : {}) });
        return computer.settings;
      }),
    ));
    // A look says whether all of it works: ssh, the two programs and a screen.
    app.post("/api/computer/check", ownerOnly((c) => tried(c, () => computer.look(c.req.raw.signal))));
    app.get("/api/chats/:id/computer", ownerOnly((c) => c.json({ host: computer.settings.host, waiting: computer.isWaiting(c.req.param("id")!), mine: computer.isTakenIn(c.req.param("id")!) })));
    app.get("/api/chats/:id/computer/live", ownerOnly((c) =>
      streamSSE(c, async (stream) => {
        let latest: Look | undefined;
        let sent = "";
        const stop = computer.watch((look) => (latest = look));
        stream.onAbort(stop);
        let quiet = 0;
        while (!stream.aborted) {
          if (latest && latest.picture !== sent) {
            sent = latest.picture;
            await stream.writeSSE({ event: "size", data: `${latest.width} ${latest.height}` });
            await stream.writeSSE({ event: "frame", data: sent });
            quiet = 0;
          } else if (++quiet > 75) {
            await stream.writeSSE({ event: "ping", data: "" });
            quiet = 0;
          }
          await stream.sleep(200);
        }
        stop();
      }),
    ));
    app.post("/api/chats/:id/computer/take", ownerOnly((c) => tried(c, () => computer.take(c.req.param("id")!))));
    app.post("/api/chats/:id/computer/done", ownerOnly((c) => tried(c, () => ({ handedBack: computer.handBack(c.req.param("id")!) }))));
    app.post("/api/chats/:id/computer/input", ownerOnly((c) =>
      tried(c, async () => {
        const act = await bodyOf(c);
        if (!ACTS.has(String(act.type))) throw new ComputerError("That is not something to do there.");
        await computer.byOwner(c.req.param("id")!, { ...act, text: String(act.text ?? ""), key: String(act.key ?? "") } as unknown as Act);
      }),
    ));
  };
}
