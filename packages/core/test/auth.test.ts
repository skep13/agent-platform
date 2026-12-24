import { mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Auth, newSecret, OWNER_TOKEN_FILE, SESSION_COOKIE, TOKENS_FILE } from "../src/auth.js";
import { isLoopbackHost, normalizeConfig, pageUrl } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const posix = process.platform !== "win32";
const tempDir = () => mkdtempSync(join(tmpdir(), "annex-auth-"));
const ownerToken = (auth: Auth) => readFileSync(auth.ownerTokenPath, "utf8").trim();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const json = { "content-type": "application/json" };

async function setup() {
  const dir = tempDir();
  const config = normalizeConfig({});
  const registry = new Registry(config, async () => []);
  const store = new TaskStore(registry, async () => "x", null);
  const auth = new Auth(dir);
  const app = createApp(config, registry, store, auth);
  const owner = ownerToken(auth);
  const makeNamed = async (name: string) => {
    const res = await app.request("/api/tokens", { method: "POST", headers: { ...bearer(owner), ...json }, body: JSON.stringify({ name }) });
    return ((await res.json()) as { token: string }).token;
  };
  return { dir, auth, app, owner, makeNamed };
}

describe("owner token file", () => {
  it("is created on first start with at least 32 random bytes as base64url", () => {
    const auth = new Auth(tempDir());
    const token = ownerToken(auth);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(32);
  });

  it("is kept across restarts", () => {
    const dir = tempDir();
    const first = ownerToken(new Auth(dir));
    expect(ownerToken(new Auth(dir))).toBe(first);
  });

  it.runIf(posix)("has mode 0600 on POSIX, and the directory is private", () => {
    const dir = join(tempDir(), "data");
    const auth = new Auth(dir);
    expect(statSync(auth.ownerTokenPath).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.runIf(posix)("tightens a token file that was left readable by others", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    chmodSync(auth.ownerTokenPath, 0o644);
    new Auth(dir);
    expect(statSync(join(dir, OWNER_TOKEN_FILE)).mode & 0o777).toBe(0o600);
  });

  it("refuses a file that does not hold a token", () => {
    const dir = tempDir();
    writeFileSync(join(dir, OWNER_TOKEN_FILE), "short");
    expect(() => new Auth(dir)).toThrow(/valid owner token/);
  });
});

describe("named tokens", () => {
  it("stores only a hash, the name and the creation time", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const made = auth.createToken("laptop");
    const stored = readFileSync(join(dir, TOKENS_FILE), "utf8");
    expect(stored).not.toContain(made.token);
    const [entry] = JSON.parse(stored) as Record<string, string>[];
    expect(Object.keys(entry!).sort()).toEqual(["createdAt", "hash", "name"]);
    expect(entry!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(auth.listTokens()).toEqual([{ name: "laptop", createdAt: made.createdAt }]);
    expect(new Auth(dir).authenticate(made.token)).toEqual({ kind: "named", name: "laptop" });
  });

  it.runIf(posix)("keeps the token list private to the user", () => {
    const dir = tempDir();
    new Auth(dir).createToken("laptop");
    expect(statSync(join(dir, TOKENS_FILE)).mode & 0o777).toBe(0o600);
  });

  it("rejects bad, reserved and repeated names", () => {
    const auth = new Auth(tempDir());
    auth.createToken("ci");
    expect(() => auth.createToken("")).toThrow(/token name/);
    expect(() => auth.createToken("a b")).toThrow(/token name/);
    expect(() => auth.createToken("Owner")).toThrow(/reserved/);
    expect(() => auth.createToken("CI")).toThrow(/already exists/);
  });

  it("stops working once revoked, and survives a restart", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const { token } = auth.createToken("ci");
    expect(auth.revokeToken("ci")).toBe(true);
    expect(auth.revokeToken("ci")).toBe(false);
    expect(auth.authenticate(token)).toBeNull();
    expect(new Auth(dir).authenticate(token)).toBeNull();
  });
});

describe("constant-time compare", () => {
  beforeEach(() => {
    vi.mocked(timingSafeEqual).mockClear();
  });

  it("checks a wrong token against the owner token and every named token with timingSafeEqual", () => {
    const auth = new Auth(tempDir());
    auth.createToken("a");
    auth.createToken("b");
    vi.mocked(timingSafeEqual).mockClear();
    expect(auth.authenticate("wrong")).toBeNull();
    expect(timingSafeEqual).toHaveBeenCalledTimes(3);
  });

  it("does not stop early when the owner token matches", () => {
    const auth = new Auth(tempDir());
    auth.createToken("a");
    vi.mocked(timingSafeEqual).mockClear();
    expect(auth.authenticate(ownerToken(auth))).toEqual({ kind: "owner" });
    expect(timingSafeEqual).toHaveBeenCalledTimes(2);
  });
});

describe("http auth", () => {
  it("answers 401 in the usual error shape with no token", async () => {
    const { app } = await setup();
    const res = await app.request("/api/tasks");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(await res.json()).toEqual({ error: expect.stringContaining("missing token") });
  });

  it("answers 401 for a wrong token and for a malformed header", async () => {
    const { app } = await setup();
    const wrong = await app.request("/api/tasks", { headers: bearer("nope") });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "invalid token" });
    expect((await app.request("/api/tasks", { headers: { authorization: "Basic abc" } })).status).toBe(401);
  });

  it("protects every method, unknown paths included", async () => {
    const { app } = await setup();
    for (const [method, path] of [["POST", "/api/tasks"], ["POST", "/api/stop"], ["GET", "/api/events"], ["GET", "/api/nothing"], ["GET", "/api/info"], ["DELETE", "/api/tokens/x"]]) {
      expect((await app.request(path!, { method })).status, `${method} ${path}`).toBe(401);
    }
  });

  it("leaves the health route open", async () => {
    const { app } = await setup();
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("accepts the owner token", async () => {
    const { app, owner } = await setup();
    const res = await app.request("/api/tasks", { headers: bearer(owner) });
    expect(res.status).toBe(200);
  });

  it("keeps the host and origin guard in front of the token check", async () => {
    const { app, owner } = await setup();
    const host = await app.request("http://evil.test/api/tasks", { headers: { ...bearer(owner), host: "evil.test" } });
    expect(host.status).toBe(403);
    const origin = await app.request("/api/stop", { method: "POST", headers: { ...bearer(owner), origin: "http://evil.test" } });
    expect(origin.status).toBe(403);
  });

  it("accepts a named token, then refuses it after revoke", async () => {
    const { app, owner, makeNamed } = await setup();
    const token = await makeNamed("laptop");
    expect((await app.request("/api/tasks", { headers: bearer(token) })).status).toBe(200);
    const revoke = await app.request("/api/tokens/laptop", { method: "DELETE", headers: bearer(owner) });
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toEqual({ revoked: "laptop" });
    expect((await app.request("/api/tasks", { headers: bearer(token) })).status).toBe(401);
  });

  it("lets only the owner token manage tokens", async () => {
    const { app, owner, makeNamed } = await setup();
    const named = await makeNamed("laptop");
    const refused = [
      await app.request("/api/tokens", { headers: bearer(named) }),
      await app.request("/api/tokens", { method: "POST", headers: { ...bearer(named), ...json }, body: '{"name":"x"}' }),
      await app.request("/api/tokens/laptop", { method: "DELETE", headers: bearer(named) }),
    ];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
    expect((await app.request("/api/tokens", { headers: bearer(owner) })).status).toBe(200);
  });

  it("lists names and dates only, and says where the owner token lives", async () => {
    const { app, owner, makeNamed, auth } = await setup();
    const secret = await makeNamed("laptop");
    const text = await (await app.request("/api/tokens", { headers: bearer(owner) })).text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain(owner);
    const body = JSON.parse(text) as { ownerTokenFile: string; tokens: Record<string, string>[] };
    expect(body.ownerTokenFile).toBe(auth.ownerTokenPath);
    expect(Object.keys(body.tokens[0]!).sort()).toEqual(["createdAt", "name"]);
  });

  it("validates token creation", async () => {
    const { app, owner, makeNamed } = await setup();
    await makeNamed("laptop");
    const create = (body: string) => app.request("/api/tokens", { method: "POST", headers: { ...bearer(owner), ...json }, body });
    expect((await create("{}")).status).toBe(400);
    expect((await create('{"name":"bad name"}')).status).toBe(400);
    expect((await create('{"name":"laptop"}')).status).toBe(409);
    expect((await app.request("/api/tokens/ghost", { method: "DELETE", headers: bearer(owner) })).status).toBe(404);
  });

  it("refuses to be built without an Auth when tokens are on", async () => {
    const config = normalizeConfig({});
    const registry = new Registry(config, async () => []);
    expect(() => createApp(config, registry, new TaskStore(registry, async () => "x", null))).toThrow(/needs an Auth/);
  });
});

describe("web login cookie", () => {
  const login = (app: ReturnType<typeof createApp>, token: string) =>
    app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token }) });
  const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

  it("refuses a wrong token and sets no cookie", async () => {
    const { app } = await setup();
    const res = await login(app, "nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("issues an HttpOnly, SameSite=Strict cookie that is not the raw token", async () => {
    const { app, owner } = await setup();
    const res = await login(app, owner);
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie")!;
    expect(header).toMatch(new RegExp(`^${SESSION_COOKIE}=`));
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    expect(header).toMatch(/Path=\//);
    expect(header).not.toContain(owner);
  });

  it("marks the cookie Secure behind https", async () => {
    const { app, owner } = await setup();
    const res = await app.request("/api/login", { method: "POST", headers: { ...json, "x-forwarded-proto": "https" }, body: JSON.stringify({ token: owner }) });
    expect(res.headers.get("set-cookie")).toMatch(/Secure/i);
  });

  it("authenticates later requests, and logout ends the session", async () => {
    const { app, owner } = await setup();
    const cookie = cookieOf(await login(app, owner));
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(200);
    expect((await app.request("/api/logout", { method: "POST", headers: { cookie } })).status).toBe(200);
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(401);
  });

  it("does not accept a made-up cookie or the raw token as a cookie", async () => {
    const { app, owner } = await setup();
    expect((await app.request("/api/tasks", { headers: { cookie: `${SESSION_COOKIE}=${owner}` } })).status).toBe(401);
    expect((await app.request("/api/tasks", { headers: { cookie: `${SESSION_COOKIE}=forged` } })).status).toBe(401);
  });

  it("ends a named token's sessions when it is revoked", async () => {
    const { app, owner, makeNamed } = await setup();
    const cookie = cookieOf(await login(app, await makeNamed("phone")));
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(200);
    await app.request("/api/tokens/phone", { method: "DELETE", headers: bearer(owner) });
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(401);
  });

  it("still applies the origin guard to a cookie login", async () => {
    const { app, owner } = await setup();
    const res = await app.request("/api/login", { method: "POST", headers: { ...json, origin: "http://evil.test" }, body: JSON.stringify({ token: owner }) });
    expect(res.status).toBe(403);
  });
});

describe("event stream auth", () => {
  const firstChunk = async (res: Response) => {
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    return { text: new TextDecoder().decode(value), reader };
  };

  it("is refused without a token and not opened", async () => {
    const { app } = await setup();
    expect((await app.request("/api/events")).status).toBe(401);
  });

  it("streams for a request carrying the session cookie, as EventSource sends it", async () => {
    const { app, owner } = await setup();
    const login = await app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token: owner }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const res = await app.request("/api/events", { headers: { cookie } });
    expect(res.status).toBe(200);
    const { text, reader } = await firstChunk(res);
    expect(text).toContain("event: ping");
    await reader.cancel();
  });

  it("streams for a Bearer token", async () => {
    const { app, owner } = await setup();
    const res = await app.request("/api/events", { headers: bearer(owner) });
    const { text, reader } = await firstChunk(res);
    expect(text).toContain("event: ping");
    await reader.cancel();
  });

  it("closes an open stream when its token is revoked", async () => {
    const { app, owner, makeNamed } = await setup();
    const named = await makeNamed("watcher");
    const res = await app.request("/api/events", { headers: bearer(named) });
    const { reader } = await firstChunk(res);
    await app.request("/api/tokens/watcher", { method: "DELETE", headers: bearer(owner) });
    const ended = await Promise.race([reader.read().then((r) => r.done), new Promise((resolve) => setTimeout(() => resolve("open"), 2000))]);
    expect(ended).toBe(true);
  });
});

describe("single-user mode config", () => {
  it("defaults to token auth", () => {
    expect(normalizeConfig({}).server.auth).toBe("token");
  });

  it("accepts off on loopback hosts", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "127.0.0.2"]) {
      expect(normalizeConfig({ server: { host, auth: "off" } }).server.auth, host).toBe("off");
    }
  });

  it("refuses off on any other host with a clear error", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "box.lan"]) {
      expect(() => normalizeConfig({ server: { host, auth: "off" } }), host).toThrow(/server\.auth is "off".*only listens on loopback/);
    }
  });

  it("allows token auth on any host", () => {
    expect(normalizeConfig({ server: { host: "0.0.0.0", auth: "token" } }).server.host).toBe("0.0.0.0");
  });

  it("rejects an unknown mode", () => {
    expect(() => normalizeConfig({ server: { auth: "none" } })).toThrow(/server\.auth must be "token" or "off"/);
    expect(() => normalizeConfig({ server: { auth: true } })).toThrow(/server\.auth/);
  });

  it("does not ask for a token when off, and says token routes are not there", async () => {
    const config = normalizeConfig({ server: { auth: "off" } });
    const registry = new Registry(config, async () => []);
    const app = createApp(config, registry, new TaskStore(registry, async () => "x", null));
    expect((await app.request("/api/tasks")).status).toBe(200);
    expect((await app.request("/api/tokens")).status).toBe(409);
    expect((await app.request("/api/login", { method: "POST", headers: json, body: "{}" })).status).toBe(409);
    const info = (await (await app.request("/api/info")).json()) as { auth: string };
    expect(info.auth).toBe("off");
  });

  it("knows loopback names", () => {
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
  });

  it("gives an address that can be opened whatever the core listens on", () => {
    expect(pageUrl("127.0.0.1", 4400)).toBe("http://127.0.0.1:4400");
    expect(pageUrl("192.168.3.7", 4400)).toBe("http://192.168.3.7:4400");
    expect(pageUrl("0.0.0.0", 4400)).toBe("http://127.0.0.1:4400");
    expect(pageUrl("::", 4400)).toBe("http://127.0.0.1:4400");
    expect(pageUrl("::1", 4400)).toBe("http://[::1]:4400");
    expect(pageUrl("[::1]", 4400)).toBe("http://[::1]:4400");
    for (const everywhere of ["[::]", "::0", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0", "0"]) expect(pageUrl(everywhere, 4400), everywhere).toBe("http://127.0.0.1:4400");
    expect(pageUrl("::ffff:127.0.0.1", 4400)).toBe("http://127.0.0.1:4400");
  });

  it("has no page address for one with a network card in it, which no browser opens", () => {
    expect(pageUrl("fe80::1%eth0", 4400)).toBeNull();
  });
});

it("never makes a token that a command line would read as an option", () => {
  const made = [Buffer.alloc(32, 0xfb), Buffer.alloc(32, 1)]; // 0xfb… encodes as "-_v7…"
  expect(made[0]!.toString("base64url").startsWith("-")).toBe(true);
  expect(newSecret(() => made.shift()!).startsWith("-")).toBe(false);
});
