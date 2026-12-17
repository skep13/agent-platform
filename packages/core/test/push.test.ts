import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { contentKeys, encryptPush, parseSubscription, vapidAuthorization } from "../src/push-crypto.js";
import { MAX_SUBSCRIPTIONS, PushService, sendPush, validatePushEndpoint, type PushTransport } from "../src/push.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore, type TaskEvent } from "../src/tasks.js";

const tempDir = () => mkdtempSync(join(tmpdir(), "annex-push-"));
const b64 = (value: string) => Buffer.from(value.replace(/\s+/g, ""), "base64url");

const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  ecdhSecret: "kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs",
  ikm: "S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg",
  cek: "oIhVW04MRdy2XN9CiKLxTg",
  nonce: "4h_95klXJ5E_qnoN",
  body: `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
         mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
         pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`,
};

const ENDPOINT = "https://push.example.test/send/one";
const PUBLIC_ADDRESS = "93.184.216.34";
const subscription = { endpoint: ENDPOINT, keys: { p256dh: RFC.receiverPublic, auth: RFC.auth } };
const publicDns = async () => [PUBLIC_ADDRESS];
const SUBJECT = "https://annex.example.test";

function decryptAsUserAgent(body: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body[20]!;
  const senderPublic = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  const receiver = createECDH("prime256v1");
  receiver.setPrivateKey(b64(RFC.receiverPrivate));
  const { key, nonce } = contentKeys(receiver.computeSecret(senderPublic), b64(RFC.auth), receiver.getPublicKey(), senderPublic, salt);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  expect(padded.at(-1)).toBe(2);
  return padded.subarray(0, -1).toString("utf8");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RFC 8291 aes128gcm encryption", () => {
  it("derives the RFC 8291 appendix A intermediate values", () => {
    const sender = createECDH("prime256v1");
    sender.setPrivateKey(b64(RFC.senderPrivate));
    expect(sender.getPublicKey().toString("base64url")).toBe(RFC.senderPublic);
    const shared = sender.computeSecret(b64(RFC.receiverPublic));
    expect(shared.toString("base64url")).toBe(RFC.ecdhSecret);
    const keys = contentKeys(shared, b64(RFC.auth), b64(RFC.receiverPublic), sender.getPublicKey(), b64(RFC.salt));
    expect(keys.ikm.toString("base64url")).toBe(RFC.ikm);
    expect(keys.key.toString("base64url")).toBe(RFC.cek);
    expect(keys.nonce.toString("base64url")).toBe(RFC.nonce);
  });

  it("produces the RFC 8291 section 5 encrypted body byte for byte", () => {
    const body = encryptPush(Buffer.from(RFC.plaintext), subscription, b64(RFC.salt), b64(RFC.senderPrivate));
    expect(body.toString("base64url")).toBe(RFC.body.replace(/\s+/g, ""));
  });

  it("uses a fresh salt and sender key per message, and the user agent can decrypt it", () => {
    const one = encryptPush(Buffer.from("x"), subscription);
    const two = encryptPush(Buffer.from("x"), subscription);
    expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false);
    expect(one.subarray(21, 86).equals(two.subarray(21, 86))).toBe(false);
    expect(one.readUInt32BE(16)).toBe(4096);
    expect(decryptAsUserAgent(one)).toBe("x");
  });

  it("refuses oversized payloads and malformed subscription keys", () => {
    expect(() => encryptPush(Buffer.alloc(2049), subscription)).toThrow(/2048/);
    expect(() => parseSubscription({ ...subscription, keys: { ...subscription.keys, p256dh: Buffer.alloc(65).toString("base64url") } })).toThrow(/P-256/);
    expect(() => parseSubscription({ ...subscription, keys: { ...subscription.keys, auth: "short" } })).toThrow();
    expect(() => parseSubscription({ endpoint: ENDPOINT })).toThrow();
    expect(() => parseSubscription(null)).toThrow();
    expect(() => parseSubscription({ ...subscription, endpoint: `https://push.example.test/${"a".repeat(2048)}` })).toThrow();
  });
});

describe("RFC 8292 VAPID", () => {
  it("signs an ES256 JWT for the endpoint origin with a 12 hour expiry", () => {
    const dir = tempDir();
    const service = new PushService(dir);
    const publicKey = service.publicKey();
    const stored = JSON.parse(readFileSync(join(dir, "push-vapid.json"), "utf8"));
    const header = vapidAuthorization(ENDPOINT, stored.privateKey, publicKey, SUBJECT, 1_000_000);
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header)!;
    expect(match[2]).toBe(publicKey);
    const [head, claims, signature] = match[1]!.split(".");
    expect(JSON.parse(Buffer.from(head!, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({ aud: "https://push.example.test", exp: 1000 + 12 * 60 * 60, sub: SUBJECT });
    const { d: _secret, ...publicJwk } = stored.privateKey;
    const key = createPublicKey({ key: publicJwk, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });
});

describe("push endpoint boundary", () => {
  it.each([
    "http://push.example.test/a",
    "https://127.0.0.1/a",
    "https://10.0.0.1/a",
    "https://169.254.169.254/a",
    "https://[::1]/a",
    "https://[::ffff:127.0.0.1]/a",
    "https://[fd00::1]/a",
    "https://[fe80::1]/a",
    "https://[2001:db8::1]/a",
    "https://user:pass@push.example.test/a",
    "https://push.example.test:8443/a",
    "https://push.example.test/a#fragment",
    "not a url",
  ])("refuses %s", async (endpoint) => {
    await expect(validatePushEndpoint(endpoint, publicDns)).rejects.toThrow();
  });

  it.each(["127.0.0.1", "192.0.2.10", "203.0.113.5", "192.168.1.1", "172.16.0.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:7f00:1", "fe80::1", "fd00::1", "2002:a00:1::1"])("refuses a name that resolves to %s", async (address) => {
    await expect(validatePushEndpoint(ENDPOINT, async () => [PUBLIC_ADDRESS, address])).rejects.toThrow(/public/);
  });

  it("accepts a name that resolves only to public addresses, including 2001::/16 global ones", async () => {
    await expect(validatePushEndpoint(ENDPOINT, async () => [PUBLIC_ADDRESS, "2001:4860:4860::8888"])).resolves.toMatchObject({ address: PUBLIC_ADDRESS });
  });

  it("refuses empty or failed lookups and gives up on a stalled one", async () => {
    await expect(validatePushEndpoint(ENDPOINT, async () => [])).rejects.toThrow();
    await expect(validatePushEndpoint(ENDPOINT, async () => { throw new Error("no such host"); })).rejects.toThrow();
    await expect(validatePushEndpoint(ENDPOINT, () => new Promise(() => undefined), AbortSignal.timeout(20))).rejects.toThrow();
  });
});

describe("push storage", () => {
  it("keeps the VAPID key across restarts, in private files", async () => {
    const dir = tempDir();
    const service = new PushService(dir, { resolve: publicDns });
    const key = service.publicKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(new PushService(dir).publicKey()).toBe(key);
    await service.subscribe(subscription);
    expect(JSON.parse(readFileSync(join(dir, "push-subscriptions.json"), "utf8"))).toEqual([subscription]);
    if (process.platform !== "win32") {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "push-vapid.json")).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "push-subscriptions.json")).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === "win32")("refuses a symbolic link in place of the key file or the push folder", () => {
    const dir = tempDir();
    symlinkSync(join(tempDir(), "elsewhere"), join(dir, "push-vapid.json"));
    expect(() => new PushService(dir).publicKey()).toThrow(/symbolic/);
    const parent = tempDir();
    const real = tempDir();
    symlinkSync(real, join(parent, "push"));
    expect(() => new PushService(join(parent, "push")).publicKey()).toThrow(/symbolic/);
  });

  it("refuses a corrupt key file without echoing its content", () => {
    const dir = tempDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "push-vapid.json"), '{"privateKey":"SECRET-VALUE"}', { mode: 0o600 });
    expect(() => new PushService(dir).publicKey()).toThrow(/^invalid push key file$/);
  });

  it("caps subscriptions, replaces a repeated endpoint and persists unsubscribe", async () => {
    const dir = tempDir();
    const service = new PushService(dir, { resolve: publicDns });
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) await service.subscribe({ ...subscription, endpoint: `${ENDPOINT}/${i}` });
    await service.subscribe({ ...subscription, endpoint: `${ENDPOINT}/0` });
    await expect(service.subscribe(subscription)).rejects.toThrow(/limit/);
    service.unsubscribe(`${ENDPOINT}/0`);
    expect(new PushService(dir).subscriptionCount()).toBe(MAX_SUBSCRIPTIONS - 1);
  });

  it("does not create the push folder when nothing is subscribed", async () => {
    const parent = tempDir();
    const service = new PushService(join(parent, "push"), { transport: vi.fn<PushTransport>() });
    expect(await service.notify("t", { type: "done", at: "now", result: "r" }, SUBJECT)).toEqual({ sent: 0, failed: 0 });
    expect(() => statSync(join(parent, "push"))).toThrow();
  });
});

describe("sending to a local fake push service", () => {
  async function fakePushService() {
    const received: { headers: Record<string, string | string[] | undefined>; body: Buffer }[] = [];
    let status = 201;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(status).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const transport: PushTransport = (url, address, headers, body, signal) => {
      expect(url.href).toMatch(/^https:\/\/push\.example\.test\//);
      expect(address).toBe(PUBLIC_ADDRESS);
      return new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: url.pathname, method: "POST", headers, signal }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode!));
        });
        req.on("error", reject);
        req.end(body);
      });
    };
    const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    return { received, transport, close, setStatus: (next: number) => (status = next) };
  }

  it("delivers an encrypted payload with only a title and the task id", async () => {
    const fake = await fakePushService();
    try {
      const service = new PushService(tempDir(), { resolve: publicDns, transport: fake.transport });
      await service.subscribe(subscription);
      const event: TaskEvent = { type: "approval", at: "now", id: "a1", command: "curl secret-host", reason: "secret reason" };
      expect(await service.notify("task-one", event, SUBJECT)).toEqual({ sent: 1, failed: 0 });
      const [delivery] = fake.received;
      expect(delivery!.headers["content-encoding"]).toBe("aes128gcm");
      expect(delivery!.headers.ttl).toBeDefined();
      expect(String(delivery!.headers.authorization)).toMatch(/^vapid t=.+, k=/);
      expect(delivery!.body.length).toBeLessThan(4096);
      expect(JSON.parse(decryptAsUserAgent(delivery!.body))).toEqual({ title: "Approval requested", taskId: "task-one" });
      expect(delivery!.body.toString("latin1")).not.toContain("secret");
    } finally {
      await fake.close();
    }
  });

  it("titles finished and failed tasks and ignores every other event", async () => {
    const fake = await fakePushService();
    try {
      const service = new PushService(tempDir(), { resolve: publicDns, transport: fake.transport });
      await service.subscribe(subscription);
      await service.notify("t", { type: "done", at: "now", result: "secret result" }, SUBJECT);
      await service.notify("t", { type: "failed", at: "now", error: "secret error" }, SUBJECT);
      expect(await service.notify("t", { type: "created", at: "now", prompt: "secret" }, SUBJECT)).toEqual({ sent: 0, failed: 0 });
      expect(fake.received.map((r) => JSON.parse(decryptAsUserAgent(r.body)).title)).toEqual(["Task finished", "Task failed"]);
    } finally {
      await fake.close();
    }
  });

  it.each([404, 410])("drops a subscription the push service answers %i for", async (status) => {
    const fake = await fakePushService();
    try {
      const dir = tempDir();
      const service = new PushService(dir, { resolve: publicDns, transport: fake.transport });
      await service.subscribe(subscription);
      await service.subscribe({ ...subscription, endpoint: `${ENDPOINT}/kept` });
      fake.setStatus(status);
      await service.notify("t", { type: "done", at: "now", result: "r" }, SUBJECT);
      expect(new PushService(dir).subscriptionCount()).toBe(0);
      fake.setStatus(500);
      await service.subscribe(subscription);
      expect(await service.notify("t", { type: "done", at: "now", result: "r" }, SUBJECT)).toEqual({ sent: 0, failed: 1 });
      expect(new PushService(dir).subscriptionCount()).toBe(1);
    } finally {
      await fake.close();
    }
  });

  it("checks the address again before every send and never follows a redirect", async () => {
    let addresses = [PUBLIC_ADDRESS];
    const transport = vi.fn<PushTransport>(async () => 302);
    const service = new PushService(tempDir(), { resolve: async () => addresses, transport });
    await service.subscribe(subscription);
    expect(await service.notify("t", { type: "failed", at: "now", error: "e" }, SUBJECT)).toEqual({ sent: 0, failed: 1 });
    expect(transport).toHaveBeenCalledTimes(1);
    addresses = ["127.0.0.1"];
    expect(await service.notify("t", { type: "failed", at: "now", error: "e" }, SUBJECT)).toEqual({ sent: 0, failed: 1 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("gives up on a push service that never answers, without holding up the others", async () => {
    const stalled = `${ENDPOINT}/stalled`;
    const transport: PushTransport = async (url) => (url.href === stalled ? new Promise<number>(() => undefined) : 201);
    const service = new PushService(tempDir(), { resolve: publicDns, transport, timeoutMs: 50 });
    await service.subscribe({ ...subscription, endpoint: stalled });
    await service.subscribe(subscription);
    const started = Date.now();
    expect(await service.notify("t", { type: "done", at: "now", result: "r" }, SUBJECT)).toEqual({ sent: 1, failed: 1 });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("the real HTTPS transport", () => {
  it("connects to the checked address, not a fresh lookup, and keeps the name for TLS", async () => {
    const sockets: Socket[] = [];
    const hello = new Promise<Buffer>((resolve) => {
      const server = createTcpServer((socket) => {
        sockets.push(socket);
        socket.once("data", (chunk: Buffer) => resolve(chunk));
      });
      server.listen(0, "127.0.0.1", () => {
        const port = (server.address() as { port: number }).port;
        const sending = sendPush(new URL(`https://push.example.test:${port}/send`), "127.0.0.1", {}, Buffer.from("x"), AbortSignal.timeout(500));
        void sending.catch(() => undefined).finally(() => {
          sockets.forEach((s) => s.destroy());
          server.close();
        });
      });
    });
    expect((await hello).toString("latin1")).toContain("push.example.test");
  });

  it("stops at the deadline when the service accepts but never answers", async () => {
    const sockets: Socket[] = [];
    const server = createTcpServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(sendPush(new URL(`https://push.example.test:${port}/send`), "127.0.0.1", {}, Buffer.from("x"), AbortSignal.timeout(100))).rejects.toThrow();
    } finally {
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("push routes and wiring in the server", () => {
  function setup(brand?: string) {
    const config = normalizeConfig({ dataDir: tempDir(), ...(brand ? { brand: { name: brand } } : {}) });
    const auth = new Auth(config.dataDir);
    const registry = new Registry(config, async () => []);
    const tasks = new TaskStore(registry, async () => "", null);
    const app = createApp(config, registry, tasks, auth);
    const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
    return { app, auth, owner, tasks, config };
  }
  const jsonHeaders = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

  it("keeps every push route for the owner", async () => {
    const { app, auth, owner } = setup();
    const named = auth.createToken("phone").token;
    for (const [method, path] of [["GET", "/api/push/public-key"], ["POST", "/api/push/subscribe"], ["POST", "/api/push/unsubscribe"]] as const) {
      expect((await app.request(path, { method })).status).toBe(401);
      expect((await app.request(path, { method, headers: jsonHeaders(named), body: method === "POST" ? "{}" : undefined })).status).toBe(403);
    }
    const res = await app.request("/api/push/public-key", { headers: { authorization: `Bearer ${owner}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
  });

  it("stores the push state under the data dir's push folder", async () => {
    const { app, owner, config } = setup();
    await app.request("/api/push/public-key", { headers: { authorization: `Bearer ${owner}` } });
    expect(statSync(join(config.dataDir, "push", "push-vapid.json")).isFile()).toBe(true);
  });

  it("answers bad subscriptions with 400 and refuses another origin", async () => {
    const { app, owner } = setup();
    const post = (path: string, body: string, extra: Record<string, string> = {}) => app.request(path, { method: "POST", headers: { ...jsonHeaders(owner), ...extra }, body });
    expect((await post("/api/push/subscribe", "null")).status).toBe(400);
    expect((await post("/api/push/subscribe", JSON.stringify({ ...subscription, endpoint: "https://127.0.0.1/push" }))).status).toBe(400);
    expect((await post("/api/push/subscribe", JSON.stringify({ ...subscription, endpoint: "http://push.example.test/push" }))).status).toBe(400);
    expect((await post("/api/push/unsubscribe", JSON.stringify({ endpoint: 7 }))).status).toBe(400);
    expect((await post("/api/push/unsubscribe", JSON.stringify({ endpoint: ENDPOINT }))).status).toBe(200);
    expect((await post("/api/push/subscribe", JSON.stringify(subscription), { origin: "https://evil.example" })).status).toBe(403);
  });

  it("accepts an owner subscription over a real listener", async () => {
    const { app, owner } = setup();
    const subscribe = vi.spyOn(PushService.prototype, "subscribe").mockResolvedValue();
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/push/subscribe`, { method: "POST", headers: jsonHeaders(owner), body: JSON.stringify(subscription) });
      expect(res.status).toBe(200);
      expect(subscribe).toHaveBeenCalledWith(subscription);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("sends a push when a task asks for approval, finishes or fails, and for nothing else", async () => {
    const { tasks } = setup();
    const notify = vi.spyOn(PushService.prototype, "notify").mockResolvedValue({ sent: 0, failed: 0 });
    const events: TaskEvent[] = [
      { type: "approval", at: "now", id: "a", command: "c", reason: "r" },
      { type: "done", at: "now", result: "r" },
      { type: "failed", at: "now", error: "e" },
      { type: "created", at: "now", prompt: "p" },
      { type: "output", at: "now", model: "m", attempt: 1, text: "t" },
    ];
    for (const event of events) tasks.emit("event", "task-1", event);
    expect(notify.mock.calls.map(([id, event]) => [id, event.type])).toEqual([["task-1", "approval"], ["task-1", "done"], ["task-1", "failed"]]);
  });

  it("serves an install manifest named from the config brand", async () => {
    const { app } = setup("Test Brand");
    const res = await app.request("/manifest.webmanifest");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/manifest+json");
    const manifest = await res.json();
    expect(manifest).toMatchObject({ name: "Test Brand", short_name: "Test Brand", display: "standalone", start_url: "/#phone", scope: "/" });
    expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(["any", "192x192", "512x512"]);
  });

  it("takes a note with an approval answer and refuses a bad one before touching the task", async () => {
    const { app, owner } = setup();
    for (const note of [42, "x".repeat(20_001)]) {
      const res = await app.request("/api/tasks/missing/approvals/missing", { method: "POST", headers: jsonHeaders(owner), body: JSON.stringify({ decision: "deny", note }) });
      expect(res.status).toBe(400);
    }
    const res = await app.request("/api/tasks/missing/approvals/missing", { method: "POST", headers: jsonHeaders(owner), body: JSON.stringify({ decision: "deny", note: "fine" }) });
    expect(res.status).toBe(404);
  });
});
