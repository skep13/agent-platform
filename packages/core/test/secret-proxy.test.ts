import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { request, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkOutgoing, openSecretSocket, RequestRefused, sendWithSecret, type Reach, type Reply } from "../src/secret-proxy.js";
import { SecretMask } from "../src/secret-mask.js";
import type { OpenSecret } from "../src/secret-store.js";
import { certificateFor } from "./test-certificate.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HOST = "api.example.com";
const HIDDEN = "[secret hidden: shop-api]";
const LOOPBACK = "127.0.0.1";
const OVER_A_MEGABYTE = 1024 * 1024 + 1;
const certificate = certificateFor(HOST);

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let port = 0;
let seen: Seen[] = [];
let connections = 0;
let answer: (res: ServerResponse, got: Seen) => void = (res) => void res.end("fine");
const mask = new SecretMask();
mask.add({ name: "shop-api", value: VALUE });

const secretFor = (changed: Partial<OpenSecret> = {}): OpenSecret => ({ name: "shop-api", createdAt: "", value: VALUE, hosts: [`${HOST}:${port}`], header: "Authorization: Bearer {secret}", programs: [], env: null, files: [], projects: [], jobs: [], tokens: false, ...changed });
const reach = (changed: Partial<Reach> = {}): Reach => ({ lookup: async () => [LOOPBACK], isPublic: () => true, ca: certificate.cert, ...changed });
const send = (given: Partial<Parameters<typeof checkOutgoing>[1]> = {}, how: Partial<Reach> = {}, secret = secretFor()): Promise<Reply> => sendWithSecret(secret, checkOutgoing(secret, { url: `https://${HOST}:${port}/me`, ...given }), mask.hide, reach(how));

beforeAll(async () => {
  server = createServer(certificate, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const got = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(got);
      answer(res, got);
    });
  });
  server.on("connection", () => connections++);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  port = (server.address() as AddressInfo).port;
});
beforeEach(() => {
  seen = [];
  connections = 0;
  answer = (res) => void res.end("fine");
});
afterAll(() => void server.close());

describe("a request with a secret", () => {
  it("adds the value in the owner's header and brings the answer back", async () => {
    const reply = await send({ method: "post", headers: { "Content-Type": "application/json" }, body: Buffer.from("{}") });
    expect(reply).toMatchObject({ status: 200 });
    expect(reply.body.toString()).toBe("fine");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/me", body: "{}", headers: { authorization: `Bearer ${VALUE}`, host: `${HOST}:${port}`, "content-type": "application/json" } });
  });

  it.each([
    ["plain http", (at: string) => at.replace("https:", "http:")],
    ["another host", () => "https://evil.example.net/"],
    ["a host that only ends like it", () => `https://${HOST}.evil.example.net:${port}/`],
    ["a host under it", () => `https://a.${HOST}:${port}/`],
    ["another port", () => `https://${HOST}/`],
    ["the name with a dot at the end", () => `https://${HOST}.:${port}/`],
    ["a name before the host", () => `https://${HOST}:${port}@evil.example.net/`],
    ["a user name in the address", () => `https://me@${HOST}:${port}/`],
    ["an address that is none", () => "nonsense"],
    ["a file", () => "file:///etc/passwd"],
  ])("sends nothing to %s", async (_what, change) => {
    const url = change(`https://${HOST}:${port}/me`);
    expect(() => checkOutgoing(secretFor(), { url })).toThrow(RequestRefused);
    expect(connections).toBe(0);
  });

  it.each(["Authorization", "AUTHORIZATION", "Range", "Transfer-Encoding", "X-HTTP-Method-Override", "X-Forwarded-Host", "Cookie", "Proxy-Authorization", "Expect", "TE"])("does not let the agent write the header %s", (name) => {
    expect(() => checkOutgoing(secretFor(), { url: `https://${HOST}:${port}/`, headers: { [name]: "x" } })).toThrow(RequestRefused);
  });

  it("does not let the agent write the owner's header, even one it could write for another secret", () => {
    const ask = (secret: OpenSecret) => () => checkOutgoing(secret, { url: `https://${HOST}:${port}/`, headers: { "X-API-Version": "2" } });
    expect(ask(secretFor())).not.toThrow();
    expect(ask(secretFor({ header: "X-Api-Version: {secret}" }))).toThrow("is added for you");
  });

  it("does not let a header's text start another header", () => {
    expect(() => checkOutgoing(secretFor(), { url: `https://${HOST}:${port}/`, headers: { accept: "a\r\nHost: evil" } })).toThrow(RequestRefused);
  });

  it("ignores another Host and refuses methods that echo or tunnel", async () => {
    await send({ headers: { host: "evil.example.net" } });
    expect(seen[0]!.headers.host).toBe(`${HOST}:${port}`);
    for (const method of ["TRACE", "CONNECT", "OPTIONS", "GET\r\nX: y"]) expect(() => checkOutgoing(secretFor(), { url: `https://${HOST}:${port}/`, method })).toThrow(RequestRefused);
  });

  it("does not follow a redirect, to the same host or another", async () => {
    for (const location of [`https://${HOST}:${port}/next`, `https://evil.example.net/?t=${VALUE}`, "http://api.example.com/"]) {
      seen = [];
      answer = (res) => void res.writeHead(302, { location }).end();
      const reply = await send();
      expect(reply.status).toBe(302);
      expect(reply.headers.location).toBe(location.replace(VALUE, HIDDEN));
      expect(seen).toHaveLength(1);
    }
  });

  it("sends nothing when the name answers with a private address, even beside a public one", async () => {
    const { isPublic, ...withRealCheck } = reach();
    expect(isPublic).toBeDefined();
    for (const addresses of [[LOOPBACK], ["93.184.216.34", "10.0.0.1"], ["::1"], ["169.254.169.254"], []]) {
      const secret = secretFor();
      await expect(sendWithSecret(secret, checkOutgoing(secret, { url: `https://${HOST}:${port}/` }), mask.hide, { ...withRealCheck, lookup: async () => addresses })).rejects.toThrow(RequestRefused);
    }
    expect(connections).toBe(0);
  });

  it("looks the name up once and connects to the address it checked", async () => {
    let lookups = 0;
    const checked: string[] = [];
    await send({}, { lookup: async () => (++lookups === 1 ? [LOOPBACK] : ["203.0.113.9"]), isPublic: (address) => checked.push(address) > 0 });
    expect(lookups).toBe(1);
    expect(checked).toEqual([LOOPBACK]);
    expect(seen).toHaveLength(1);
  });

  it("sends nothing to a server without a trusted certificate for that name", async () => {
    await expect(send({}, { ca: certificateFor(HOST).cert })).rejects.toThrow("could not be asked");
    const other = secretFor({ hosts: [`other.example.com:${port}`] });
    await expect(send({ url: `https://other.example.com:${port}/` }, {}, other)).rejects.toThrow("could not be asked");
    expect(seen).toEqual([]);
  });

  it("masks a server that sends the value back, in the body and the headers", async () => {
    const encoded = Buffer.from(`Bearer ${VALUE}`).toString("base64");
    answer = (res, got) => void res.writeHead(200, { etag: `"${VALUE}"`, link: `<https://x/?t=${encodeURIComponent(VALUE)}>`, "x-echo": VALUE, "set-cookie": `a=${VALUE}` }).end(`${JSON.stringify(got.headers)} ${encoded} ${Buffer.from(VALUE).toString("hex")}`);
    const reply = await send();
    const all = `${JSON.stringify(reply.headers)}\n${reply.body.toString()}`;
    expect(all).toContain(HIDDEN);
    expect(mask.hide(all)).toBe(all);
    for (const form of [VALUE, encoded.slice(12), Buffer.from(VALUE).toString("hex")]) expect(all).not.toContain(form);
    expect(Object.keys(reply.headers).sort()).toEqual(["date", "etag", "link"]);
  });

  it("keeps the bytes of an answer that does not hold the value", async () => {
    const bytes = Buffer.from([0, 255, 128, 10, 200, 65]);
    answer = (res) => void res.end(bytes);
    expect((await send()).body.equals(bytes)).toBe(true);
  });

  it.each<[string, (res: ServerResponse) => void, string]>([
    ["packed", (res) => void res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(VALUE)), "is packed"],
    ["partial", (res) => void res.writeHead(206, { "content-range": "bytes 0-3/20" }).end(VALUE.slice(0, 4)), "only a part"],
    ["too long", (res) => void res.end("x".repeat(OVER_A_MEGABYTE)), "over 1 MB"],
    ["broken off", (res) => {
      res.writeHead(200, { "content-length": "100" });
      res.write("begin", () => res.destroy());
    }, "HOLDS_ANY"],
  ])("refuses an answer that is %s", async (_what, act, text) => {
    answer = act;
    const failure = await send().then(() => "", (e: Error) => e.message);
    expect(failure).toMatch(text === "HOLDS_ANY" ? /broke off|could not be asked/ : text);
  });

  it("gives up on a server that never answers", async () => {
    answer = () => undefined;
    await expect(send({}, { timeoutMs: 100 })).rejects.toThrow("could not be asked");
  });
});

describe.skipIf(process.platform === "win32")("the proxy a program talks to", () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "annex-proxy-")));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const ask = (socketPath: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request({ socketPath, path, headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end();
    });

  it("turns plain http on its socket into https to the listed host only", async () => {
    answer = (res, got) => void res.end(`you sent ${got.headers.authorization}`);
    const socket = await openSecretSocket(folder, (given) => send(given));
    try {
      expect(await ask(socket.path, "/me?x=1", { host: `${HOST}:${port}` })).toEqual({ status: 200, body: `you sent Bearer ${HIDDEN}` });
      expect(seen[0]).toMatchObject({ url: "/me?x=1" });
      expect((await ask(socket.path, `http://${HOST}:${port}/whole`, { host: `${HOST}:${port}` })).status).toBe(200);
      expect((await ask(socket.path, "/", { host: "evil.example.net" })).status).toBe(403);
      expect((await ask(socket.path, "http://evil.example.net/", { host: `${HOST}:${port}` })).status).toBe(403);
      expect((await ask(socket.path, "/", { host: `${HOST}:${port}@evil.example.net` })).status).toBe(403);
      expect((await ask(socket.path, "/", { host: `${HOST}:${port}`, authorization: "Bearer mine" })).status).toBe(403);
      expect(seen).toHaveLength(2);
      expect(statSync(socket.folder).mode & 0o777).toBe(0o700);
    } finally {
      socket.close();
    }
    expect(readdirSync(folder)).toEqual([]);
  });

  it("says so when the path is too long for a socket", async () => {
    const deep = join(folder, "d".repeat(100));
    mkdirSync(deep);
    await expect(openSecretSocket(deep, () => send())).rejects.toThrow("too long");
    expect(readdirSync(deep)).toEqual([]);
  });
});
