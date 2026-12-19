import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { AnnexNetwork, type Fetch } from "../src/annex-network.js";
import { annexRoutes } from "../src/annex-routes.js";
import type { Env } from "../src/server.js";

const KEY = "ar_" + "k".repeat(40);

function app(kind: "owner" | "named", started: string[]) {
  const steps: string[] = [];
  const hub: Fetch = async (url, init) => {
    if (url.endsWith("/api/agent/me")) return Response.json({ name: "oriel~ada", owner: "ada" });
    if (url.endsWith("/api/handoffs")) return Response.json({ handoffs: [{ id: 3, status: "waiting", project: 9, title: "Fix", brief: "wifi", notes: "", files: [{ path: "fix.sh", content: "echo hi\n" }] }] });
    const m = /\/api\/handoffs\/3\/(\w+)$/.exec(url);
    if (m) { steps.push(`${m[1]} ${String(init?.body ?? "")}`); return Response.json({ ok: true }); }
    return new Response("{}", { status: 404 });
  };
  const net = new AnnexNetwork(mkdtempSync(join(tmpdir(), "annex-routes-")), { ANNEX_HUB_URL: "https://hub.test" }, hub);
  const a = new Hono<Env>();
  a.use(async (c, next) => { c.set("principal", kind === "owner" ? { kind: "owner" } : { kind: "named", name: "guest" }); await next(); });
  annexRoutes(net, (prompt) => { started.push(prompt); return "task-1"; })(a);
  return { a, net, steps };
}

describe("annex routes", () => {
  it("runs a handoff as an Oriel task that asks first, and reports back", async () => {
    const started: string[] = [];
    const { a, net, steps } = app("owner", started);
    await net.link(KEY);
    const res = await a.request("/api/annex/handoffs/3/run", { method: "POST" });
    expect(await res.json()).toEqual({ task: "task-1" });
    expect(started[0]).toMatch(/Ask before every command/);
    expect(steps[0]).toMatch(/^take/);
    await a.request("/api/annex/handoffs/3/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ok: true, note: "fixed" }) });
    expect(JSON.parse(steps[1]!.slice("report ".length))).toEqual({ ok: true, note: "fixed" });
  });

  it("is owner only", async () => {
    const { a } = app("named", []);
    expect((await a.request("/api/annex/handoffs")).status).toBe(403);
    expect((await a.request("/api/annex/link", { method: "POST" })).status).toBe(403);
  });
});
