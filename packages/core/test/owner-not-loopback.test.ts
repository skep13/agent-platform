import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig, type AuthMode } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const json = { "content-type": "application/json" };
const fromLoopback = (remoteAddress = "127.0.0.1") => ({ incoming: { socket: { remoteAddress } } });
const VISITOR = "203.0.113.7";
const TUNNEL_HEADERS: Record<string, string>[] = [
  { "x-forwarded-for": VISITOR },
  { forwarded: `for=${VISITOR}` },
  { "cf-connecting-ip": VISITOR },
  { "x-real-ip": VISITOR },
  { "true-client-ip": VISITOR },
  { "x-forwarded-host": "annex.example.com" },
  { "x-forwarded-proto": "https" },
  { via: "1.1 proxy.example.com" },
];
const OPEN_ROUTES = ["GET /api/health", "GET /api/core-proof", "POST /api/login", "POST /api/logout", "POST /api/pair", "POST /api/hooks/x/x"];

async function build(mode: AuthMode) {
  const home = tempDir("annex-owner-home-");
  const config = normalizeConfig({
    server: { auth: mode },
    providers: [{ id: "home", baseUrl: "http://home.test/v1" }],
    models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } },
  });
  const registry = new Registry(config, async () => ["coder"]);
  await registry.refresh();
  const tasks = new TaskStore(registry, async () => "", null);
  const chats = new ChatService({
    registry,
    turn: async () => ({ content: "ok", toolCalls: [] }),
    home,
    sandboxDir: join(home, "sandboxes"),
    repos: () => [],
    resolveRepo: () => null,
  });
  const auth = mode === "token" ? new Auth(tempDir("annex-owner-data-")) : undefined;
  const assistant = createAssistant(chats, home);
  const app = createApp(config, registry, tasks, auth, chats, { ...assistant, home });
  const owner = auth ? readFileSync(auth.ownerTokenPath, "utf8").trim() : "";
  return { app, owner, scheduler: assistant.scheduler };
}

type App = Awaited<ReturnType<typeof build>>["app"];

function ownerRoutes(app: App): { method: string; path: string }[] {
  const seen = new Set<string>();
  return app.routes
    .filter((route) => route.method !== "ALL" && route.path.startsWith("/api/"))
    .map((route) => ({ method: route.method, path: route.path.replace(/:[^/]+/g, "x") }))
    .filter((route) => {
      const key = `${route.method} ${route.path}`;
      if (OPEN_ROUTES.includes(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function hit(app: App, route: { method: string; path: string }, headers: Record<string, string> = {}) {
  const body = ["GET", "HEAD", "DELETE"].includes(route.method) ? undefined : "{}";
  const res = await app.request(route.path, { method: route.method, headers: { ...json, host: "127.0.0.1:4400", ...headers }, body }, fromLoopback());
  return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "" };
}

describe("owner rights never come from a loopback address (token mode)", () => {
  it("covers the routes that matter", async () => {
    const { app } = await build("token");
    const routes = ownerRoutes(app).map((r) => `${r.method} ${r.path}`);
    for (const route of ["GET /api/tokens", "POST /api/chats", "POST /api/files", "PUT /api/memory", "PUT /api/telegram", "POST /api/tasks"]) expect(routes).toContain(route);
  });

  it("runs a webhook from 127.0.0.1 only with its secret, never with a token's say-so", async () => {
    const { app, scheduler } = await build("token");
    const job = scheduler.add({ name: "on push", prompt: "summarise", every: "hook" });
    expect((await hit(app, { method: "POST", path: `/api/hooks/${job.id}/${"0".repeat(job.hook!.length)}` })).status).toBe(404);
    expect((await hit(app, { method: "POST", path: `/api/hooks/${job.id}/${job.hook}` })).status).toBe(202);
  });

  it("refuses every owner route from 127.0.0.1 without a token", async () => {
    const { app } = await build("token");
    for (const route of ownerRoutes(app)) expect((await hit(app, route)).status, `${route.method} ${route.path}`).toBe(401);
  });

  it("refuses every owner route from 127.0.0.1 without a token when a tunnel forwarded it", async () => {
    const { app } = await build("token");
    for (const headers of TUNNEL_HEADERS) {
      for (const route of ownerRoutes(app)) expect((await hit(app, route, headers)).status, `${route.method} ${route.path} ${Object.keys(headers)[0]}`).toBe(401);
    }
  });

  it("opens an unlisted folder for the owner token on a direct local connection, as the CLI does", async () => {
    const { app, owner } = await build("token");
    const folder = tempDir("annex-owner-folder-");
    const made = await app.request("/api/chats", { method: "POST", headers: { ...json, authorization: `Bearer ${owner}` }, body: JSON.stringify({ repo: folder }) }, fromLoopback());
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ repo: expect.stringContaining("annex-owner-folder-"), branch: "" });
  });

  it("does not open an unlisted folder when the request came through a tunnel, even with the owner token", async () => {
    const { app, owner } = await build("token");
    const folder = tempDir("annex-owner-folder-");
    for (const headers of TUNNEL_HEADERS) {
      const res = await app.request("/api/chats", { method: "POST", headers: { ...json, authorization: `Bearer ${owner}`, ...headers }, body: JSON.stringify({ repo: folder }) }, fromLoopback());
      expect(res.status, Object.keys(headers)[0]).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/not on this server's list/);
    }
  });

  it("keeps the web login working from this machine and through a tunnel", async () => {
    const { app, owner } = await build("token");
    const directAndTunnelled: Record<string, string>[] = [{}, { "x-forwarded-for": VISITOR, "x-forwarded-proto": "https" }];
    for (const headers of directAndTunnelled) {
      const login = await app.request("/api/login", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ token: owner }) }, fromLoopback());
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      expect((await app.request("/api/tokens", { headers: { cookie, ...headers } }, fromLoopback())).status).toBe(200);
      expect((await app.request("/api/memory", { headers: { cookie, ...headers } }, fromLoopback())).status).toBe(200);
      expect((await app.request("/api/tokens", { headers }, fromLoopback())).status).toBe(401);
    }
  });
});

describe("auth off trusts only direct local connections", () => {
  it("still lets a direct request from this machine in without a token", async () => {
    const { app } = await build("off");
    expect((await hit(app, { method: "GET", path: "/api/tasks" })).status).toBe(200);
    expect((await hit(app, { method: "GET", path: "/api/memory" })).status).toBe(200);
    const folder = tempDir("annex-owner-folder-");
    const made = await app.request("/api/chats", { method: "POST", headers: json, body: JSON.stringify({ repo: folder }) }, fromLoopback("::1"));
    expect(made.status).toBe(201);
  });

  it("refuses a webhook with its right secret when a proxy or tunnel forwarded it", async () => {
    const { app, scheduler } = await build("off");
    const job = scheduler.add({ name: "on push", prompt: "summarise", every: "hook" });
    for (const headers of TUNNEL_HEADERS) {
      const res = await hit(app, { method: "POST", path: `/api/hooks/${job.id}/${job.hook}` }, headers);
      expect(res.status, Object.keys(headers)[0]).toBe(403);
    }
  });

  it("refuses every route, open ones included, when a proxy or tunnel forwarded the request", async () => {
    const { app } = await build("off");
    const routes = [...ownerRoutes(app), { method: "GET", path: "/api/health" }];
    for (const headers of TUNNEL_HEADERS) {
      for (const route of routes) {
        const res = await hit(app, route, headers);
        expect(res.status, `${route.method} ${route.path} ${Object.keys(headers)[0]}`).toBe(403);
        expect(res.error).toMatch(/server\.auth "token"/);
      }
    }
  });
});
