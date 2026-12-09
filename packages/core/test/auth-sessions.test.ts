import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth, MAX_SESSIONS, MAX_SESSIONS_PER_TOKEN, type Principal } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const tempDir = () => mkdtempSync(join(tmpdir(), "tether-sess-"));
const owner: Principal = { kind: "owner" };
const named = (name: string): Principal => ({ kind: "named", name });
const json = { "content-type": "application/json" };
const FLOOD_LOGINS = 1200;

function build(auth: Auth) {
  const config = normalizeConfig({});
  const registry = new Registry(config, async () => []);
  return createApp(config, registry, new TaskStore(registry, async () => "x", null), auth);
}

const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

async function login(app: ReturnType<typeof build>, token: string): Promise<string> {
  const res = await app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token }) });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

describe("the session cap is per token (L10)", () => {
  it("keeps at most the per-token limit for one token and drops that token's oldest", () => {
    const auth = new Auth(tempDir());
    const ids = Array.from({ length: MAX_SESSIONS_PER_TOKEN + 5 }, () => auth.createSession(owner));
    expect(auth.sessionCount()).toBe(MAX_SESSIONS_PER_TOKEN);
    expect(auth.sessionPrincipal(ids[0])).toBeNull();
    expect(auth.sessionPrincipal(ids[4])).toBeNull();
    expect(auth.sessionPrincipal(ids[5])).toEqual(owner);
    expect(auth.sessionPrincipal(ids.at(-1))).toEqual(owner);
  });

  it("does not let one named token evict the owner's or another token's sessions", () => {
    const auth = new Auth(tempDir());
    const ownerId = auth.createSession(owner);
    const laptopId = auth.createSession(named("laptop"));
    for (let i = 0; i < FLOOD_LOGINS; i++) auth.createSession(named("phone"));
    expect(auth.sessionPrincipal(ownerId)).toEqual(owner);
    expect(auth.sessionPrincipal(laptopId)).toEqual(named("laptop"));
    expect(auth.sessionCount()).toBe(2 + MAX_SESSIONS_PER_TOKEN);
  });

  it("holds a global ceiling that drops named sessions first and never the owner's newest", () => {
    const auth = new Auth(tempDir());
    const ownerIds = Array.from({ length: MAX_SESSIONS_PER_TOKEN }, () => auth.createSession(owner));
    const tokenCount = Math.ceil(MAX_SESSIONS / MAX_SESSIONS_PER_TOKEN) + 10;
    for (let t = 0; t < tokenCount; t++) {
      for (let i = 0; i < MAX_SESSIONS_PER_TOKEN; i++) auth.createSession(named(`token-${t}`));
    }
    expect(auth.sessionCount()).toBe(MAX_SESSIONS);
    for (const id of ownerIds) expect(auth.sessionPrincipal(id)).toEqual(owner);
    const newest = auth.createSession(owner);
    expect(auth.sessionCount()).toBeLessThanOrEqual(MAX_SESSIONS);
    expect(auth.sessionPrincipal(newest)).toEqual(owner);
  });

  it("keeps the owner's web session and event stream working through 1,000+ named logins", async () => {
    const auth = new Auth(tempDir());
    const app = build(auth);
    const ownerSecret = readFileSync(auth.ownerTokenPath, "utf8").trim();
    const phone = auth.createToken("phone").token;
    const ownerCookie = await login(app, ownerSecret);
    const events = await app.request("/api/events", { headers: { cookie: ownerCookie } });
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    await reader.read();

    for (let i = 0; i < FLOOD_LOGINS; i++) await login(app, phone);

    const tasks = await app.request("/api/tasks", { headers: { cookie: ownerCookie } });
    expect(tasks.status).toBe(200);
    const pending = reader.read();
    const outcome = await Promise.race([pending.then(() => "ended-or-data"), new Promise((r) => setTimeout(() => r("still-open"), 150))]);
    expect(outcome).toBe("still-open");
    await reader.cancel();
  }, 60_000);
});
