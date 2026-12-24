import { bodyLimit } from "hono/body-limit";
import type { ProviderConfig } from "./config.js";
import { listModels } from "./llm.js";
import { ownerOnly } from "./ops-routes.js";
import { discoverProviders, ProviderBook, SERVICES, type Discovered } from "./providers.js";
import type { Registry } from "./registry.js";
import type { RouteMount } from "./server.js";

const limitBody = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "request body is too large" }, 413) });
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export interface ProviderRoutesOptions {
  /** The core's own list. What is connected here is added to it, so every part of the core sees it at once. */
  providers: ProviderConfig[];
  registry: Pick<Registry, "refresh" | "forget" | "providers">;
  book: ProviderBook;
  env?: Record<string, string | undefined>;
  discover?: () => Promise<Discovered[]>;
  list?: (provider: ProviderConfig) => Promise<string[]>;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const here = (baseUrl: string): boolean => LOOPBACK.includes(new URL(baseUrl).hostname);

/** What went wrong, for someone who may never have seen an HTTP status. */
function plainly(e: unknown): string {
  const said = e instanceof Error ? e.message : String(e);
  if (/\b(401|403)\b/.test(said)) return "That key wasn't accepted. Check it was copied whole, and that it is still switched on.";
  if (/\b404\b/.test(said)) return "Something answers there, but it has no list of models. Most addresses end in /v1.";
  if (/fetch failed|ECONN|ENOTFOUND|timed? ?out|aborted/i.test(said)) return "Nothing answered there. Check it is running and that the address is right.";
  return `It answered with an error: ${said}`;
}

/** Puts back what was connected earlier. The config file wins when both name the same provider. */
export function addConnected(providers: ProviderConfig[], book: ProviderBook): void {
  for (const p of book.list()) if (!providers.some((x) => x.id === p.id)) providers.push(p);
}

export function providerRoutes({ providers, registry, book, env = process.env, discover = () => discoverProviders(env), list = (p) => listModels(p) }: ProviderRoutesOptions): RouteMount {
  const mine = (id: string) => book.list().some((p) => p.id === id);
  const same = (a: string, b: string) => a.replace("localhost", "127.0.0.1") === b.replace("localhost", "127.0.0.1");
  const waiting = async () => (await discover()).filter((d) => !providers.some((p) => p.id === d.provider.id || same(p.baseUrl, d.provider.baseUrl)));

  return (app) => {
    app.get("/api/providers", ownerOnly(async (c) =>
      c.json({
        connected: registry.providers().map((p) => ({ ...p, mine: mine(p.id) })),
        found: (await waiting()).map((d) => ({ id: d.provider.id, label: d.label, how: d.how, models: d.models.length })),
        services: SERVICES.filter((s) => !providers.some((p) => p.id === s.id)).map(({ id, label, keys }) => ({ id, label, keys })),
      }),
    ));

    app.post("/api/providers", limitBody, ownerOnly(async (c) => {
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const apiKey = text(body.apiKey);
      const refuse = (error: string) => c.json({ error }, 400);
      let wanted: Parameters<ProviderBook["add"]>[0];
      if (body.found !== undefined) {
        const d = (await waiting()).find((x) => x.provider.id === body.found);
        if (!d) return refuse("That isn't running any more. Start it, then look again.");
        wanted = { ...d.provider, ...(d.how === "running" ? { data: "local-only" as const } : {}) };
      } else if (body.service !== undefined) {
        const s = SERVICES.find((x) => x.id === body.service);
        if (!s) return refuse("Pick a service from the list.");
        if (!apiKey) return refuse(`Paste your ${s.label} key.`);
        wanted = { id: s.id, ...(s.kind ? { kind: s.kind } : {}), baseUrl: s.baseUrl, apiKey };
      } else {
        wanted = { id: text(body.id), baseUrl: text(body.baseUrl), ...(apiKey ? { apiKey } : {}) };
      }
      if (providers.some((p) => p.id === wanted.id)) return refuse(`"${wanted.id}" is connected already. Pick another name, or remove that one first.`);
      let added: ProviderConfig;
      try {
        added = book.add(wanted);
        if (here(added.baseUrl) && !added.data) added = book.add({ ...wanted, data: "local-only" });
      } catch (e) {
        return refuse(e instanceof Error ? e.message : String(e));
      }
      try {
        const models = await list(added);
        if (!models.length) throw new Error("it has no models yet");
        providers.push(added);
        await registry.refresh();
        return c.json({ id: added.id, models }, 201);
      } catch (e) {
        book.remove(added.id);
        if (providers.includes(added)) providers.splice(providers.indexOf(added), 1);
        return refuse(plainly(e));
      }
    }));

    app.delete("/api/providers/:id", ownerOnly((c) => {
      const id = c.req.param("id") ?? "";
      if (!mine(id)) return c.json({ error: "That one is in config.yaml. Take it out there." }, 400);
      book.remove(id);
      const at = providers.findIndex((p) => p.id === id);
      if (at >= 0) providers.splice(at, 1);
      registry.forget(id);
      return c.json({ ok: true });
    }));
  };
}
