import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { CODE_MINUTES, freePhoneName, isHomeAddress, MAX_WRONG_CODES, PairingCodes, phoneAddresses } from "../src/pairing.js";
import { ProjectStore } from "../src/projects.js";
import { qrRows } from "../src/qr.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const LOCAL = "http://127.0.0.1:4400";
const PUBLIC_NAME = "annex.example.com";
const WRONG = "00000-00000";
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-pairing-${name}-`));

async function setup({ hosts = [PUBLIC_NAME], host = "127.0.0.1", mode = "token" }: { hosts?: string[]; host?: string; mode?: "token" | "off" } = {}) {
  const config = normalizeConfig({ server: { host, auth: mode, ...(hosts.length ? { allowedHosts: hosts } : {}) }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }] });
  const registry = new Registry(config, async () => []);
  const dataDir = tmp("data");
  const auth = mode === "token" ? new Auth(dataDir) : undefined;
  const tasks = new TaskStore(registry, async () => "", null, 1, config.tasks.split);
  const projects = new ProjectStore(dataDir, tmp("home"), auth ? { knownToken: (name) => auth.listTokens().some((t) => t.name === name) } : {});
  const app = createApp(config, registry, tasks, auth, undefined, undefined, undefined, undefined, null, undefined, undefined, projects);
  const owner = auth ? readFileSync(auth.ownerTokenPath, "utf8").trim() : "";
  const post = async (path: string, body?: unknown, token = "", headers: Record<string, string> = {}) => {
    const res = await app.request(`${LOCAL}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any> };
  };
  const info = async (token: string) => (await app.request(`${LOCAL}/api/info`, { headers: { authorization: `Bearer ${token}` } })).status;
  return { app, auth, owner, post, info, projects, dataDir };
}

describe("pairing a phone", () => {
  it("turns a one-time code into a named token that can be revoked, and never into the owner token", async () => {
    const { auth, owner, post, info, dataDir } = await setup();
    const made = await post("/api/pairing", {}, owner);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ name: "phone", address: `https://${PUBLIC_NAME}` });
    expect(made.json.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    const link = new URL(made.json.link);
    expect([link.protocol, link.host, link.searchParams.get("address"), link.searchParams.get("code")]).toEqual(["annex:", "pair", `https://${PUBLIC_NAME}`, made.json.code]);
    expect(made.json.qr).toEqual(qrRows(made.json.link));
    expect(made.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(made.json)).not.toContain(owner);

    const paired = await post("/api/pair", { code: made.json.code });
    expect(paired.status).toBe(201);
    expect(paired.json.name).toBe("phone");
    expect(paired.json.token).not.toBe(owner);
    expect(auth!.authenticate(paired.json.token)).toEqual({ kind: "named", name: "phone" });
    expect(readFileSync(join(dataDir, "tokens.json"), "utf8")).not.toContain(paired.json.token);
    expect(await info(paired.json.token)).toBe(200);
    expect((await post("/api/pairing", {}, paired.json.token)).status).toBe(403);

    expect((await post("/api/pair", { code: made.json.code })).status).toBe(403);
    auth!.revokeToken("phone");
    expect(await info(paired.json.token)).toBe(401);
  });

  it("gives a code to the owner only", async () => {
    const { app, auth, owner, post } = await setup();
    const addressesFor = (token: string) => app.request(`${LOCAL}/api/pairing`, { headers: { authorization: `Bearer ${token}` } });
    const named = auth!.createToken("laptop").token;
    expect((await post("/api/pairing", {})).status).toBe(401);
    expect((await post("/api/pairing", {}, named)).status).toBe(403);
    expect((await post("/api/pair", { code: WRONG })).status).toBe(403);
    expect((await addressesFor(named)).status).toBe(403);
    expect(await (await addressesFor(owner)).json()).toEqual({ addresses: [`https://${PUBLIC_NAME}`] });
    expect(auth!.listTokens().map((t) => t.name)).toEqual(["laptop"]);
  });

  it("refuses a code from another site's page, a wrong shape and a body that is too large", async () => {
    const { owner, post } = await setup();
    const { json } = await post("/api/pairing", {}, owner);
    expect((await post("/api/pair", { code: json.code }, "", { origin: "https://evil.example" })).status).toBe(403);
    for (const body of [{}, { code: 5 }, { code: [json.code] }, [json.code], null]) expect((await post("/api/pair", body)).status).toBe(403);
    expect((await post("/api/pair", { code: "x".repeat(5000) })).status).toBe(413);
    expect((await post("/api/pair", { code: json.code.toLowerCase().replace("-", " ") })).status).toBe(201);
  });

  it("offers only addresses a phone may use, and says so when there is none", async () => {
    const { owner, post } = await setup({ hosts: [PUBLIC_NAME, "192.168.1.20"], host: "0.0.0.0" });
    expect((await post("/api/pairing", { address: "http://192.168.1.20:4400" }, owner)).json.address).toBe("http://192.168.1.20:4400");
    expect((await post("/api/pairing", { address: "https://elsewhere.example" }, owner)).status).toBe(400);
    const none = await setup({ hosts: [] });
    const refused = await none.post("/api/pairing", {}, none.owner);
    expect([refused.status, refused.json.error]).toEqual([409, expect.stringContaining("server.allowedHosts")]);
  });

  it("refuses a name that is taken, reserved or malformed before it makes a code", async () => {
    const { auth, owner, post } = await setup();
    auth!.createToken("phone");
    expect((await post("/api/pairing", { name: "Phone" }, owner)).status).toBe(409);
    for (const name of ["owner", "my phone", "../x"]) expect((await post("/api/pairing", { name }, owner)).status, name).toBe(400);
    expect((await post("/api/pairing", {}, owner)).json.name).toBe("phone-2");
  });

  it("has nothing to pair with sign-in off", async () => {
    const { post } = await setup({ hosts: [], mode: "off" });
    for (const path of ["/api/pairing", "/api/pair", "/api/unpair"]) expect((await post(path, { code: WRONG })).status, path).toBe(409);
  });

  it("lets a phone end its own token and its project grants, and nobody else's", async () => {
    const { auth, owner, post, info, projects } = await setup();
    projects.create({ id: "shop" }, "owner");
    const phone = auth!.createToken("phone").token;
    const laptop = auth!.createToken("laptop").token;
    projects.grant("shop", "phone");
    expect((await post("/api/unpair", {}, owner)).status).toBe(403);
    expect((await post("/api/unpair", { name: "laptop" }, phone)).json).toEqual({ revoked: "phone" });
    expect([await info(phone), await info(laptop)]).toEqual([401, 200]);
    auth!.createToken("phone");
    expect(projects.get("shop")!.tokens).toEqual([]);
  });
});

describe("a one-time code", () => {
  it("ends by itself", () => {
    const clock = { now: 0 };
    const codes = new PairingCodes(() => clock.now);
    const { code } = codes.make("phone");
    clock.now = CODE_MINUTES * 60_000 - 1;
    expect(new PairingCodes(() => clock.now).redeem(code)).toBeNull();
    expect(codes.redeem(code)).toEqual({ name: "phone", browser: false });
    const late = codes.make("phone").code;
    clock.now += CODE_MINUTES * 60_000;
    expect(codes.redeem(late)).toBeNull();
  });

  it("holds off a restart until it is used or has ended", () => {
    const clock = { now: 0 };
    const codes = new PairingCodes(() => clock.now);
    expect(codes.isWaiting).toBe(false);
    const { code } = codes.make("phone");
    expect(codes.isWaiting).toBe(true);
    codes.redeem(code);
    expect(codes.isWaiting).toBe(false);
    codes.make("phone");
    clock.now += CODE_MINUTES * 60_000;
    expect(codes.isWaiting).toBe(false);
  });

  it("is thrown away after too many wrong tries", () => {
    const codes = new PairingCodes();
    const { code } = codes.make("phone");
    for (let tries = 1; tries < MAX_WRONG_CODES; tries++) expect(codes.redeem(WRONG)).toBeNull();
    expect(codes.redeem(code)).toEqual({ name: "phone", browser: false });
    const second = codes.make("phone").code;
    for (let tries = 0; tries < MAX_WRONG_CODES; tries++) codes.redeem(WRONG);
    expect(codes.redeem(second)).toBeNull();
  });

  it("is replaced by the next one", () => {
    const codes = new PairingCodes();
    const first = codes.make("phone").code;
    const second = codes.make("tablet").code;
    expect(codes.redeem(first)).toBeNull();
    expect(codes.redeem(second)).toEqual({ name: "tablet", browser: false });
  });
});

describe("phone addresses", () => {
  const { home, elsewhere } = JSON.parse(readFileSync(new URL("../../../apps/mobile/src-tauri/link/tests/addresses.json", import.meta.url), "utf8")) as { home: string[]; elsewhere: string[] };

  it("calls the same addresses private as the app does", () => {
    for (const host of home) expect(isHomeAddress(host), host).toBe(true);
    for (const host of elsewhere) expect(isHomeAddress(host), host).toBe(false);
  });

  it("uses https for names and http only for a private address the core listens on", () => {
    const allowedHosts = [PUBLIC_NAME, "192.168.1.20", "100.64.0.9:8080", "127.0.0.1", "localhost:4400", "fd00::5", "8.8.8.8", "not a host"];
    expect(phoneAddresses({ host: "0.0.0.0", port: 4400, allowedHosts })).toEqual([`https://${PUBLIC_NAME}`, "http://192.168.1.20:4400", "http://100.64.0.9:8080", "http://[fd00::5]:4400", "https://8.8.8.8"]);
    for (const host of ["127.0.0.1", "localhost", "::1"]) expect(phoneAddresses({ host, port: 4400, allowedHosts }), host).toEqual([`https://${PUBLIC_NAME}`, "https://8.8.8.8"]);
  });

  it("numbers phones that were not given a name", () => {
    expect(freePhoneName([])).toBe("phone");
    expect(freePhoneName(["Phone", "phone-2"])).toBe("phone-3");
  });
});

describe("the QR code", () => {
  const digest = (rows: string[]) => createHash("sha256").update(rows.join("\n")).digest("hex");

  it("is the one an independent encoder makes for the same text and mask", () => {
    expect(digest(qrRows("annex://pair?address=https%3A%2F%2Fannex.example.com&code=ABCDE-FGHJK", 0))).toBe("55295508dd3d8929f6d1de263ac8542e78e25207a3751bf86aec95e173ad6cc2");
    expect(digest(qrRows("x".repeat(150), 3))).toBe("dd8bc6552402d546eac3223a890a1c66065984e643b6ecb8bc59a5859e4ae03b");
  });

  it("refuses more text than it can hold", () => {
    expect(qrRows("x".repeat(213))).toHaveLength(57);
    expect(() => qrRows("x".repeat(214))).toThrow(/too many/);
  });
});

describe("pairing a phone's browser", () => {
  async function paired() {
    const s = await setup();
    const made = await s.post("/api/pairing", { browser: true }, s.owner);
    const used = await s.post("/api/pair", { code: made.json.code }, "", { "x-forwarded-proto": "https" });
    const set = used.headers.get("set-cookie") ?? "";
    const cookie = set.split(";")[0]!;
    const as = (method: string, path: string, body?: unknown, given = cookie) =>
      s.app.request(`${LOCAL}${path}`, { method, headers: { cookie: given, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { ...s, made, used, set, cookie, secret: cookie.split("=")[1]!, as };
  }

  it("gives the owner's access in a cookie, and shows the secret and the owner token to no one", async () => {
    const { made, used, set, secret, owner, as, post, auth, info, dataDir } = await paired();
    expect(made.json.link).toBe(`https://${PUBLIC_NAME}/#pair=${made.json.code}`);
    expect(made.json.qr).toEqual(qrRows(made.json.link));
    expect(JSON.stringify(made.json)).not.toContain(owner);
    expect(used.json).toEqual({ name: "phone" });
    for (const part of ["annex_device=", "HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(set).toContain(part);
    expect(secret).not.toBe(owner);
    expect(readFileSync(join(dataDir, "tokens.json"), "utf8")).not.toContain(secret);
    expect((await as("GET", "/api/evals")).status).not.toBe(403);
    expect(auth!.devicePrincipal(secret)).toEqual({ kind: "owner", device: "phone" });
    expect(await info(secret)).toBe(401); // a cookie only, never a token
    expect((await post("/api/login", { token: secret })).status).toBe(401);
  });

  it("works after the core restarts", async () => {
    const { secret, dataDir } = await paired();
    expect(new Auth(dataDir).devicePrincipal(secret)).toEqual({ kind: "owner", device: "phone" });
  });

  it("refuses a used, ended or wrong code, and sets no cookie", async () => {
    const { made, post } = await paired();
    const again = await post("/api/pair", { code: made.json.code });
    expect([again.status, again.headers.get("set-cookie")]).toEqual([403, null]);
    let now = 0;
    const codes = new PairingCodes(() => now);
    const { code } = codes.make("phone", true);
    now = CODE_MINUTES * 60_000;
    expect(codes.redeem(code)).toBeNull();
    expect(codes.redeem(WRONG)).toBeNull();
  });

  it("can't let others in or take them out", async () => {
    const { as, auth } = await paired();
    auth!.createToken("laptop");
    for (const [method, path, body] of [["GET", "/api/pairing"], ["POST", "/api/pairing", { browser: true }], ["GET", "/api/tokens"], ["POST", "/api/tokens", { name: "x" }], ["DELETE", "/api/tokens/laptop"], ["POST", "/api/server/allowed-hosts", { host: "a.example.com" }]] as const)
      expect((await as(method, path, body)).status, `${method} ${path}`).toBe(403);
    expect(auth!.listTokens()).toHaveLength(1);
  });

  it("is out at once when removed at the computer, also from what it had open", async () => {
    const { app, owner, as, auth } = await paired();
    const listed = await app.request(`${LOCAL}/api/tokens`, { headers: { authorization: `Bearer ${owner}` } });
    expect(await listed.json()).toMatchObject({ tokens: [], devices: [{ name: "phone" }] });
    const open = (await as("GET", "/api/events")).body!.getReader();
    await open.read();
    expect((await app.request(`${LOCAL}/api/tokens/phone`, { method: "DELETE", headers: { authorization: `Bearer ${owner}` } })).status).toBe(200);
    for (;;) if ((await open.read()).done) break;
    expect((await as("GET", "/api/info")).status).toBe(401);
    expect(auth!.listDevices()).toEqual([]);
  });

  it("is unpaired by signing out on it, and by a year passing", async () => {
    const one = await paired();
    expect((await one.as("POST", "/api/logout")).status).toBe(200);
    expect(one.auth!.listDevices()).toEqual([]);
    const two = await paired();
    vi.setSystemTime(Date.now() + 366 * 24 * 60 * 60 * 1000);
    expect(two.auth!.devicePrincipal(two.secret)).toBeNull();
    vi.useRealTimers();
  });

  it("refuses another site's page using the cookie", async () => {
    const { app, cookie } = await paired();
    const res = await app.request(`${LOCAL}/api/logout`, { method: "POST", headers: { cookie, origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });
});
