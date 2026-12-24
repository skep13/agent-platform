import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type ProviderConfig } from "../src/config.js";
import { addConnected, providerRoutes } from "../src/provider-routes.js";
import { ProviderBook } from "../src/providers.js";
import { Registry } from "../src/registry.js";
import type { Env } from "../src/server.js";

const OLLAMA = { provider: { id: "ollama", baseUrl: "http://127.0.0.1:11434/v1" }, label: "Ollama", how: "running" as const, models: ["qwen4"] };

function core(kind: "owner" | "agent" = "owner", lists: Record<string, string[] | Error> = {}, given: ProviderConfig[] = []) {
  const home = mkdtempSync(join(tmpdir(), "annex-providers-"));
  const providers = [...given];
  const list = async (p: ProviderConfig) => {
    const got = lists[p.id] ?? ["m1"];
    if (got instanceof Error) throw got;
    return got;
  };
  const registry = new Registry({ ...DEFAULT_CONFIG, dataDir: join(home, "data"), providers }, list);
  const book = new ProviderBook(home);
  const app = new Hono<Env>();
  app.use("*", (c, next) => (c.set("principal", { kind } as never), next()));
  providerRoutes({ providers, registry, book, discover: async () => [OLLAMA], list })(app);
  const call = async (method: string, path = "", body?: unknown) => {
    const r = await app.request(`/api/providers${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  return { home, providers, registry, book, call };
}

const models = (c: ReturnType<typeof core>) => c.registry.list().map((m) => m.id).filter((id) => !id.startsWith("subscription/"));

describe("connecting models from the page", () => {
  it("offers what is running here, and connects it in one step", async () => {
    const c = core();
    expect((await c.call("GET")).body.found).toEqual([{ id: "ollama", label: "Ollama", how: "running", models: 1 }]);
    expect((await c.call("POST", "", { found: "ollama" })).status).toBe(201);
    expect(models(c)).toEqual(["ollama/m1"]);
    expect(c.providers[0]!.data).toBe("local-only");
    const after = (await c.call("GET")).body;
    expect(after.found).toEqual([]);
    expect(after.connected).toMatchObject([{ id: "ollama", online: true, mine: true }]);
  });

  it("does not offer a server the config already has under another name", async () => {
    const c = core("owner", {}, [{ id: "local", baseUrl: "http://localhost:11434/v1" }]);
    expect((await c.call("GET")).body.found).toEqual([]);
  });

  it("keeps a service's key in its own private file, and never sends it back", async () => {
    const c = core();
    const made = await c.call("POST", "", { service: "openai", apiKey: " sk-secret " });
    expect(made.status).toBe(201);
    const key = join(c.home, "keys", "openai");
    expect(readFileSync(key, "utf8").trim()).toBe("sk-secret");
    if (process.platform !== "win32") expect(statSync(key).mode & 0o077).toBe(0);
    expect(JSON.stringify([made.body, (await c.call("GET")).body]) + readFileSync(join(c.home, "providers.json"), "utf8")).not.toContain("sk-secret");
    const again: ProviderConfig[] = [];
    addConnected(again, c.book);
    expect(again.map((p) => p.id)).toEqual(["openai"]);
    expect((await c.call("DELETE", "/openai")).status).toBe(200);
    expect(existsSync(key)).toBe(false);
    expect([c.providers, models(c), c.registry.providers()]).toEqual([[], [], []]);
  });

  it.each([
    [new Error("HTTP 401"), "wasn't accepted"],
    [new Error("HTTP 404"), "end in /v1"],
    [new Error("fetch failed"), "Nothing answered"],
    [[] as string[], "no models yet"],
  ])("saves nothing when it doesn't work, and says why: %s", async (answer, said) => {
    const c = core("owner", { box: answer });
    const r = await c.call("POST", "", { id: "box", baseUrl: "http://10.0.0.5:8000/v1", apiKey: "k" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain(said);
    expect([c.providers, c.book.list(), existsSync(join(c.home, "keys", "box"))]).toEqual([[], [], false]);
  });

  it("refuses a name in use, a bad address and what is not in the list", async () => {
    const c = core("owner", {}, [{ id: "local", baseUrl: "http://127.0.0.1:1/v1" }]);
    for (const body of [{ id: "local", baseUrl: "http://a/v1" }, { id: "x", baseUrl: "file:///etc" }, { id: "../x", baseUrl: "http://a/v1" }, { service: "nope", apiKey: "k" }, { service: "openai" }, { found: "nope" }, { id: "subscription", baseUrl: "http://a/v1" }]) {
      expect((await c.call("POST", "", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await c.call("DELETE", "/local")).body.error).toContain("config.yaml");
    expect(c.providers).toHaveLength(1);
  });

  it("is for the owner only", async () => {
    const c = core("agent");
    for (const [m, p] of [["GET", ""], ["POST", ""], ["DELETE", "/x"]] as const) expect((await c.call(m, p, m === "POST" ? { found: "ollama" } : undefined)).status).toBe(403);
  });
});
