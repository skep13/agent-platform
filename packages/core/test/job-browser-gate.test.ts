import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { once } from "node:events";
import { Duplex } from "node:stream";
import { connect, createServer as createRawServer, type AddressInfo, type Socket } from "node:net";
import { connect as connectSecurely, createServer as createSecureServer } from "node:tls";
import { createSecureServer as createHttp2Server } from "node:http2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newCertificate } from "../src/job-browser-certificate.js";
import { JobBrowserGate, type GateOptions, type SendingRequest } from "../src/job-browser-gate.js";
import { addressActs, AddressRules, isListedLocal, parseJobBrowser, placeOf, saysItActs } from "../src/job-browser-policy.js";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const tunnelsOf = (made: JobBrowserGate) => (made as unknown as { tunnels: Map<number, string> }).tunnels;
const LONG_AGO_MS = 90 * 86_400_000;
const open: { close: () => unknown }[] = [];
afterEach(() => {
  for (const one of open.splice(0)) one.close();
});

class LoopbackIsPublic extends AddressRules {
  override isPublic(address: string): boolean {
    return address === "127.0.0.1" || super.isPublic(address);
  }
}

interface Site {
  port: number;
  asked: string[];
}

async function site(answer = "hello", host = "127.0.0.1"): Promise<Site> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(`${req.method} ${req.headers.host}${req.url}`);
    res.end(answer);
  });
  await new Promise<void>((done) => server.listen(0, host, done));
  open.push(server);
  return { port: (server.address() as AddressInfo).port, asked };
}

async function rawSite(answer: (socket: Socket, asked: string) => void): Promise<number> {
  const sockets = new Set<Socket>();
  const server = createRawServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy()).once("data", (data) => answer(socket, String(data)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ close: () => (sockets.forEach((socket) => socket.destroy()), server.close()) });
  return (server.address() as AddressInfo).port;
}

async function secureSite(name: string, { key, cert } = newCertificate(name)): Promise<{ port: number; cert: string; asked: string[] }> {
  const asked: string[] = [];
  const inner = createServer((req, res) => {
    asked.push(`${req.method} ${req.headers.host}${req.url}`);
    res.end("secret garden");
  });
  const server = createSecureServer({ key, cert }, (socket) => inner.emit("connection", socket)).on("tlsClientError", () => undefined);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(server);
  return { port: (server.address() as AddressInfo).port, cert, asked };
}

interface Asked {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

interface Answer {
  status: number;
  body: string;
}

async function gate(options: Partial<GateOptions> = {}, isOpen = true) {
  const over: number[] = [];
  const sending: SendingRequest[] = [];
  const made = new JobBrowserGate({
    access: { sites: [], local: [] },
    maxBytes: 1_000_000,
    digestAllowed: async (one) => (sending.push(one), null),
    onOverLimit: () => over.push(1),
    rules: new AddressRules([]),
    lookup: async () => ["127.0.0.1"],
    ...options,
  });
  const port = await made.listen();
  open.push(made);
  if (isOpen) made.open();
  const ask = (path: string, host: string, { method = "GET", headers = {}, body }: Asked, over?: Socket) =>
    new Promise<Answer>((done, failed) => {
      request({ ...(over ? { createConnection: () => over } : { host: "127.0.0.1", port }), path, method, headers: { host, ...headers } }, (res: IncomingMessage) => {
        let text = "";
        res.on("data", (chunk) => (text += String(chunk))).on("end", () => done({ status: res.statusCode!, body: text })).on("error", failed);
      }).on("error", failed).end(body);
    });
  const get = (url: string, asked: Asked = {}) => ask(url, new URL(url).host, asked);
  const own = (url: string, asked: Asked = {}) => {
    const { name, value } = made.ticketFor(asked.method ?? "GET", url);
    return get(url, { ...asked, headers: { ...asked.headers, [name]: value } });
  };
  const tunnel = (target: string) =>
    new Promise<{ status: number; socket: Socket }>((done, failed) => {
      const socket = connect(port, "127.0.0.1", () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      socket.once("data", (data) => done({ status: Number(String(data).split(" ")[1]), socket }));
      socket.once("error", failed);
    });
  const getSecurely = async (url: string, asked: Asked = {}) => {
    const { host, hostname, port: given, pathname, search } = new URL(url);
    const { socket } = await tunnel(`${hostname}:${given || 443}`);
    return ask(`${pathname}${search}`, host, asked, connectSecurely({ socket, rejectUnauthorized: false }));
  };
  const raw = (text: string | Buffer, waitMs = 1_000, isReset = false) =>
    new Promise<string>((done) => {
      let answer = "";
      const socket = connect(port, "127.0.0.1", () => socket.write(text));
      socket.on("data", (data) => (answer += String(data))).on("error", () => undefined).on("close", () => done(answer));
      setTimeout(() => (isReset ? socket.resetAndDestroy() : socket.destroy()), waitMs);
    });
  return { made, port, get, own, tunnel, getSecurely, raw, over, sending };
}

const PRIVATE = [
  "127.0.0.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "192.0.0.8", "224.0.0.1", "255.255.255.255",
  "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::7f00:1", "fe80::1", "fe80::1%eth0", "fc00::1", "fd12::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:1::1", "not-an-address", "",
];

describe("the addresses a job's browser may reach", () => {
  it("are public ones only, however a private one is written", () => {
    const rules = new AddressRules([]);
    for (const address of PRIVATE) expect(rules.isPublic(address), address).toBe(false);
    for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]) expect(rules.isPublic(address), address).toBe(true);
  });

  it("leave out this machine's own networks, also when their addresses are public ones", () => {
    const rules = new AddressRules(["2a01:4f8:1:2::10/64", "5.9.10.11/29"]);
    for (const address of ["2a01:4f8:1:2::10", "2a01:4f8:1:2::99", "5.9.10.11", "5.9.10.12"]) expect(rules.isPublic(address), address).toBe(false);
    expect(rules.isPublic("5.9.10.200")).toBe(true);
    expect(rules.isThisMachine("5.9.10.11")).toBe(true);
    expect(rules.isThisMachine("5.9.10.12")).toBe(false);
  });
});

describe("the gate", () => {
  it("refuses a public name that leads to a private address, for a page and inside a tunnel, and nothing is connected", async () => {
    const inside = await site();
    const { get, getSecurely, made } = await gate();
    expect((await get(`http://innocent.example:${inside.port}/x`)).status).toBe(403);
    expect((await getSecurely(`https://innocent.example:${inside.port}/x`)).status).toBe(403);
    expect((await get(`http://127.0.0.1:${inside.port}/x`)).status).toBe(403);
    expect((await get(`http://2130706433:${inside.port}/x`)).status).toBe(403);
    expect(inside.asked).toEqual([]);
    expect(made.takeRefusals().join()).toContain("innocent.example (a private or local address)");
  });

  it("refuses a name with one private address among public ones", async () => {
    const inside = await site();
    const { get } = await gate({ lookup: async () => ["1.1.1.1", "127.0.0.1"] });
    expect((await get(`http://mixed.example:${inside.port}/`)).status).toBe(403);
    expect(inside.asked).toEqual([]);
  });

  it("connects to the address it checked, not to a second answer for the same name", async () => {
    const inside = await site();
    let asked = 0;
    const { get } = await gate({ rules: new LoopbackIsPublic([]), lookup: async () => (asked++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"]) });
    expect(await get(`http://site.example:${inside.port}/a?b=1`)).toEqual({ status: 200, body: "hello" });
    expect(asked).toBe(1);
    expect(inside.asked).toEqual([`GET site.example:${inside.port}/a?b=1`]);
  });

  it("checks the address the connection really has", async () => {
    const inside = await site();
    class PublicUntilConnected extends AddressRules {
      private checks = 0;
      override isPublic(): boolean {
        return this.checks++ === 0;
      }
    }
    const { get } = await gate({ rules: new PublicUntilConnected([]) });
    expect((await get(`http://site.example:${inside.port}/`)).status).toBe(403);
    expect(inside.asked).toEqual([]);
  });

  it("reaches a host the owner listed for the job, on the port listed, once for each ticket its own page has", async () => {
    const [nas, other] = [await site("nas"), await site("other")];
    const { made, get, own } = await gate({ access: { sites: [], local: [`nas.lan:${nas.port}`] } });
    const address = `http://nas.lan:${nas.port}/`;
    expect((await get(address)).status).toBe(403);
    expect((await own(address)).body).toBe("nas");
    const { name, value } = made.ticketFor("GET", address);
    const headers = { [name]: value };
    expect((await get(`${address}other`, { headers })).status).toBe(403);
    expect((await get(address, { headers })).status).toBe(403);
    const late = made.ticketFor("GET", address);
    made.dropTickets();
    expect((await get(address, { headers: { [late.name]: late.value } })).status).toBe(403);
    expect((await own(`http://nas.lan:${other.port}/`)).status).toBe(403);
    expect((await own(`http://innocent.example:${nas.port}/`)).status).toBe(403);
    expect(nas.asked).toHaveLength(1);
    expect(other.asked).toEqual([]);
  });

  it("never reaches the core itself, also when this machine is listed", async () => {
    const core = await site();
    for (const address of ["127.0.0.1", "::1", "0.0.0.0"]) {
      const { own } = await gate({ access: { sites: [], local: ["localhost"] }, corePort: core.port, lookup: async () => [address] });
      expect((await own(`http://localhost:${core.port}/`)).status, address).toBe(403);
    }
    expect(core.asked).toEqual([]);
  });

  it("lets nothing through before the first page is opened, or after it closes", async () => {
    const inside = await site();
    const lookedUp: string[] = [];
    const { get, getSecurely, made } = await gate({ rules: new LoopbackIsPublic([]), lookup: async (host) => (lookedUp.push(host), ["127.0.0.1"]) }, false);
    expect((await get(`http://site.example:${inside.port}/`)).status).toBe(403);
    expect((await getSecurely(`https://site.example:${inside.port}/`)).status).toBe(403);
    expect([lookedUp, made.takeRefusals()]).toEqual([[], []]);
    made.open();
    expect((await get(`http://site.example:${inside.port}/`)).status).toBe(200);
    made.close();
    await expect(get(`http://site.example:${inside.port}/`)).rejects.toThrow();
  });

  it("cuts what is under way when it closes, on both sides", async () => {
    let [isAsked, isClosed] = [false, false];
    const port = await rawSite((socket) => ((isAsked = true), socket.once("close", () => (isClosed = true))));
    const { get, made } = await gate({ rules: new LoopbackIsPublic([]) });
    const answer = get(`http://slow.example:${port}/`).catch(() => "dropped");
    while (!isAsked) await wait(5);
    made.close();
    expect(await Promise.race([answer, wait(1_000)])).toBe("dropped");
    await wait(100);
    expect(isClosed).toBe(true);
  });

  it("connects to nothing when it closes while a name is looked up", async () => {
    const inside = await site();
    let connections = 0;
    (open.at(-1) as Server).on("connection", () => connections++);
    let found = () => undefined as void;
    const { get, made } = await gate({ rules: new LoopbackIsPublic([]), lookup: () => new Promise((done) => (found = () => done(["127.0.0.1"]))) });
    const answer = get(`http://site.example:${inside.port}/`).catch(() => "dropped");
    await wait(100);
    made.close();
    found();
    expect(await answer).toBe("dropped");
    await wait(100);
    expect([connections, made.bytes]).toEqual([0, 0]);
  });

  it("does not stay open when it is closed while it starts", async () => {
    const { made } = await gate();
    const other = new JobBrowserGate((made as unknown as { options: GateOptions }).options);
    const starting = other.listen();
    other.close();
    await expect(starting).rejects.toThrow("closed");
    expect((other as unknown as { server: Server }).server.listening).toBe(false);
  });

  it("keeps a short list of what it refused", async () => {
    const { get, made } = await gate();
    for (let i = 0; i < 25; i++) await get(`http://n${i}.example/`);
    expect(made.takeRefusals()).toHaveLength(20);
  });

  it("passes on what a page and a site say, but not its own ticket or what is meant for one connection", async () => {
    const heard: string[] = [];
    const port = await rawSite((socket, asked) => (heard.push(asked), socket.end("HTTP/1.1 200 OK\r\nX-Kept: 1\r\nKeep-Alive: timeout=9\r\nProxy-Authenticate: Basic\r\nContent-Length: 0\r\n\r\n")));
    const { made, raw } = await gate({ access: { sites: [], local: [`nas.lan:${port}`] } });
    const address = `http://nas.lan:${port}/`;
    const { name, value } = made.ticketFor("GET", address);
    const answer = await raw(`GET ${address} HTTP/1.1\r\nHost: other.example\r\n${name}: ${value}\r\nX-Kept: 1\r\nProxy-Authorization: Basic x\r\nProxy-Connection: keep-alive\r\nKeep-Alive: 9\r\nTE: trailers\r\nConnection: close\r\n\r\n`, 300);
    expect(heard[0]!.split("\r\n").filter(Boolean)).toEqual(["GET / HTTP/1.1", "X-Kept: 1", `Host: nas.lan:${port}`, "Connection: close"]);
    expect(answer).toContain("X-Kept: 1");
    expect(answer).not.toMatch(/timeout=9|Proxy-Authenticate/i);
  });

  it("closes the line to the site as soon as who asked is gone", async () => {
    let [isAsked, isClosed] = [false, false];
    const port = await rawSite((socket) => ((isAsked = true), socket.once("close", () => (isClosed = true))));
    const { raw } = await gate({ rules: new LoopbackIsPublic([]) });
    await raw(`GET http://slow.example:${port}/ HTTP/1.1\r\nHost: a\r\n\r\n`, 200);
    await wait(200);
    expect([isAsked, isClosed]).toEqual([true, true]);
  });

  it("closes the line to a site that would keep it open after its answer", async () => {
    let isClosed = false;
    const port = await rawSite((socket) => (socket.once("close", () => (isClosed = true)), socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")));
    const { get } = await gate({ rules: new LoopbackIsPublic([]) });
    expect((await get(`http://open.example:${port}/`)).body).toBe("ok");
    await wait(200);
    expect(isClosed).toBe(true);
  });

  it("asks nothing of a site when who asked is gone before the line to it is open", async () => {
    const shop = await site();
    const { get, made, port } = await gate({ rules: new LoopbackIsPublic([]) });
    const inner = made as unknown as { sockets: Set<Socket>; dial: (address: string, port: number) => Promise<Socket> };
    const dial = inner.dial.bind(made);
    inner.dial = async (...to) => {
      const line = await dial(...to);
      for (const socket of inner.sockets) if (socket.localPort === port) socket.destroy();
      await wait(50);
      return line;
    };
    await expect(get(`http://shop.example:${shop.port}/`)).rejects.toThrow();
    await wait(200);
    expect(shop.asked).toEqual([]);
  });

  it("stops everything once the bytes are used up", async () => {
    const big = await site("x".repeat(200_000));
    const { get, over } = await gate({ rules: new LoopbackIsPublic([]), maxBytes: 100_000 });
    await expect(get(`http://site.example:${big.port}/`)).rejects.toThrow();
    expect(over).toEqual([1]);
    await expect(get(`http://site.example:${big.port}/`)).rejects.toThrow();
  });
});

describe("what sends", () => {
  const outside = { rules: new LoopbackIsPublic([]) };

  it("is put to the owner whole, and goes on only after a yes for exactly that", async () => {
    const shop = await site();
    const asked: SendingRequest[] = [];
    let answer = false;
    const { get, getSecurely } = await gate({ ...outside, digestAllowed: async (one) => (asked.push(one), answer ? one.digest : null) });
    const url = `http://shop.example:${shop.port}/buy?n=1`;
    const type = "application/x-www-form-urlencoded";
    expect((await get(url, { method: "POST", headers: { "content-type": type }, body: "a=1" })).status).toBe(403);
    expect((await getSecurely(url.replace("http:", "https:"), { method: "DELETE" })).status).toBe(403);
    expect((await get(url, { method: "OPTIONS" })).status).toBe(403);
    expect(shop.asked).toEqual([]);
    answer = true;
    expect((await get(url, { method: "PUT", body: "b" })).status).toBe(200);
    expect(shop.asked).toEqual([`PUT shop.example:${shop.port}/buy?n=1`]);
    const none = { type: "", headers: [], hasCookies: false, body: "" };
    expect(asked.map(({ digest: _digest, ...shown }) => shown)).toEqual([
      { ...none, method: "POST", address: url, type, body: "a=1" },
      { ...none, method: "DELETE", address: url.replace("http:", "https:") },
      { ...none, method: "OPTIONS", address: url },
      { ...none, method: "PUT", address: url, body: "b" },
    ]);
  });

  it("does not go on with a yes that was for another body", async () => {
    const shop = await site();
    let earlier: string | null = null;
    const { get } = await gate({ ...outside, digestAllowed: async ({ digest }) => (earlier ??= digest) });
    const url = `http://shop.example:${shop.port}/`;
    expect((await get(url, { method: "POST", body: "password=one" })).status).toBe(200);
    expect((await get(url, { method: "POST", body: "password=two" })).status).toBe(403);
    expect((await get(url, { method: "POST", body: "password=one" })).status).toBe(200);
    expect(shop.asked).toHaveLength(2);
  });

  it("is put to the owner with the name and length of the headers a browser does not add by itself, and whether cookies go along", async () => {
    const shop = await site();
    const { get, sending } = await gate(outside);
    const reading = (by: string) => ({ accept: `text/html;by=${by}`, "accept-language": by, "user-agent": by });
    for (const by of ["chrome", "page"]) await get(`http://shop.example:${shop.port}/`, { headers: reading(by) });
    const usual = { ...reading("chrome"), "cache-control": "max-age=0", pragma: "no-cache", "upgrade-insecure-requests": "1", origin: "http://a.example", referer: "http://a.example/", cookie: "a=1", "sec-fetch-mode": "cors" };
    const ask = (headers: Record<string, string>) => get("http://shop.example/", { method: "POST", headers });
    await ask(usual);
    await ask({ ...usual, "X-Note": "from the project", Authorization: "Bearer x", constructor: "x" });
    await ask({ accept: "*/*" });
    await ask({ ...reading("page"), "cache-control": "x=project", pragma: "project", "upgrade-insecure-requests": "project" });
    expect(sending.map(({ hasCookies }) => hasCookies)).toEqual([true, true, false, false]);
    expect(sending[1]!.headers).toContainEqual({ name: "x-note", length: "from the project".length });
    expect(sending.map(({ headers }) => headers.map(({ name }) => name).sort())).toEqual([[], ["authorization", "constructor", "x-note"], [], ["accept", "accept-language", "cache-control", "pragma", "upgrade-insecure-requests", "user-agent"]]);
  });

  it("is refused without a question when it cannot be shown, or hides what it is", async () => {
    const shop = await site();
    const { get, raw, sending, tunnel, made } = await gate(outside);
    const url = `http://shop.example:${shop.port}/`;
    await get(url, { method: "POST", body: "x".repeat(70_000) }).catch(() => undefined);
    const bytes = Buffer.concat([Buffer.from(`POST ${url} HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\n\r\n`), Buffer.from([0xff, 0xfe])]);
    expect(await raw(bytes, 300)).toContain("403");
    expect((await get(url, { headers: { "content-length": "3" }, body: "abc" })).status).toBe(403);
    expect((await get(url, { headers: { "x-http-method-override": "DELETE" } })).status).toBe(403);
    expect((await get(url, { headers: { "service-worker": "script" } })).status).toBe(403);
    expect(await raw(`GET ${url} HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`, 300)).toBe("");
    const { socket } = await tunnel(`shop.example:${shop.port}`);
    const closed = new Promise((done) => socket.once("close", done));
    socket.write("GET / HTTP/1.1\r\nHost: a\r\nUpgrade: websocket\r\n\r\n");
    await closed;
    expect(sending).toEqual([]);
    expect(shop.asked).toEqual([]);
    expect(made.takeRefusals().filter((why) => why.includes("a live connection"))).toHaveLength(2);
  });

  it("does not go on when who asked is gone before the owner answers", async () => {
    const shop = await site();
    let decide = () => undefined as void;
    const { raw, made } = await gate({ ...outside, digestAllowed: (one) => new Promise((done) => (decide = () => done(one.digest))) });
    await raw(`POST http://shop.example:${shop.port}/ HTTP/1.1\r\nHost: a\r\nContent-Length: 1\r\n\r\nx`, 200);
    const { sockets } = made as unknown as { sockets: Set<Socket> };
    await vi.waitFor(() => expect(sockets.size, "the gate noticed that it hung up").toBe(0));
    decide();
    await new Promise((done) => setTimeout(done, 200));
    expect(shop.asked).toEqual([]);
    expect(made.bytes).toBe(0);
  });
});

describe("a tunnel through the gate", () => {
  const outside = { rules: new LoopbackIsPublic([]) };

  it("goes to a name and a port, and nothing else", async () => {
    const { tunnel } = await gate(outside);
    for (const target of ["shop.example", "shop.example:", "shop.example:443/x", "me:pw@shop.example:443", "shop.example:123456", "http://shop.example:80", "::1:443"]) expect((await tunnel(target)).status, target).toBe(403);
    for (const target of ["shop.example:443", "[::1]:443", "1.1.1.1:443"]) expect((await tunnel(target)).status, target).toBe(200);
  });

  it("is refused to a connection that is gone, or that is inside a tunnel already", async () => {
    const { made, tunnel, port } = await gate(outside);
    let said = "";
    const gone = new Duplex({ read: () => undefined, write: (chunk, _encoding, done) => ((said += String(chunk)), done()) });
    (made as unknown as { server: Server }).server.emit("connect", { url: "shop.example:443" }, gone, Buffer.alloc(0));
    await wait(50);
    expect(said).toContain("403");
    const { socket } = await tunnel("shop.example:443");
    const inner = connectSecurely({ socket, rejectUnauthorized: false }, () => inner.write("CONNECT other.example:443 HTTP/1.1\r\nHost: a\r\n\r\n"));
    expect(String(await new Promise((done) => inner.once("data", done)))).toContain("403");
    expect([...tunnelsOf(made).values()]).toEqual(["shop.example:443"]);
    expect(port).toBeGreaterThan(0);
  });

  it("answers only for the site it was opened to, and only while it is known which that is", async () => {
    const lookedUp: string[] = [];
    const { made, tunnel } = await gate({ ...outside, lookup: async (host) => (lookedUp.push(host), []) });
    const askInside = async (target: string, isNamed = true) => {
      const { socket } = await tunnel("shop.example:443");
      const inner = connectSecurely({ socket, rejectUnauthorized: false });
      await once(inner, "secureConnect");
      if (!isNamed) tunnelsOf(made).clear();
      inner.write(`GET ${target} HTTP/1.1\r\nHost: other.example\r\n\r\n`);
      const answer = String(await new Promise((done) => inner.once("data", done)));
      inner.destroy();
      return answer.split(" ")[1];
    };
    expect(await askInside("http://other.example/")).toBe("403");
    expect(await askInside("/", false)).toBe("403");
    expect(lookedUp).toEqual([]);
    await askInside("/");
    expect(lookedUp).toEqual(["shop.example"]);
    await wait(100);
    expect(tunnelsOf(made).size).toBe(0);
  });

  it("is the only way to https: a plain request for it, or for another kind of address, is refused", async () => {
    const garden = await secureSite("garden.example");
    const { raw } = await gate({ ...outside, trusted: garden.cert });
    for (const kind of ["https", "ftp", "ws"]) expect(await raw(`GET ${kind}://garden.example:${garden.port}/ HTTP/1.1\r\nHost: a\r\n\r\n`, 200), kind).toContain("403");
    expect(garden.asked).toEqual([]);
  });

  it("is closed when nothing comes through it, and a site that never finishes its handshake is given up", async () => {
    const mute = await rawSite(() => undefined);
    const { tunnel, getSecurely, made } = await gate({ ...outside, times: { connectMs: 200, answerMs: 5_000, silenceMs: 5_000, wholeMs: 5_000 } });
    const start = Date.now();
    const { socket } = await tunnel("shop.example:443");
    await Promise.all([once(socket, "close"), getSecurely(`https://mute.example:${mute}/`).then(({ status }) => expect(status).toBe(403))]);
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(made.takeRefusals().join()).toContain("mute.example (no safe connection to it");
  });
});

describe("safe connections through the gate", () => {
  it("are opened by the gate, which checks the site's own certificate and name", async () => {
    const garden = await secureSite("garden.example");
    const known = await gate({ rules: new LoopbackIsPublic([]), trusted: garden.cert });
    expect(await known.getSecurely(`https://garden.example:${garden.port}/a?b=1`)).toEqual({ status: 200, body: "secret garden" });
    expect(garden.asked).toEqual([`GET garden.example:${garden.port}/a?b=1`]);
    expect(known.made.bytes).toBeGreaterThan(500);
    expect((await known.getSecurely(`https://other.example:${garden.port}/`)).status).toBe(403);
    const unknown = await gate({ rules: new LoopbackIsPublic([]) });
    expect((await unknown.getSecurely(`https://garden.example:${garden.port}/`)).status).toBe(403);
    expect(unknown.made.takeRefusals().join()).toContain("garden.example (no safe connection to it:");
    expect(garden.asked).toHaveLength(1);
  });

  it("are checked whatever the core's environment says: expired, for another name, or self-made", async () => {
    vi.useFakeTimers({ now: Date.now() - LONG_AGO_MS, toFake: ["Date"] });
    const old = newCertificate("old.example");
    vi.useRealTimers();
    const [expired, garden] = [await secureSite("old.example", old), await secureSite("garden.example")];
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    try {
      const trusting = await gate({ rules: new LoopbackIsPublic([]), trusted: expired.cert + garden.cert });
      const plain = await gate({ rules: new LoopbackIsPublic([]) });
      expect((await trusting.getSecurely(`https://garden.example:${garden.port}/`)).status).toBe(200);
      expect((await trusting.getSecurely(`https://old.example:${expired.port}/`)).status).toBe(403);
      expect((await trusting.getSecurely(`https://other.example:${garden.port}/`)).status).toBe(403);
      expect((await plain.getSecurely(`https://garden.example:${garden.port}/`)).status).toBe(403);
      expect([...trusting.made.takeRefusals(), ...plain.made.takeRefusals()].map((why) => why.split(": ")[1])).toEqual(["CERT_HAS_EXPIRED)", "ERR_TLS_CERT_ALTNAME_INVALID)", "DEPTH_ZERO_SELF_SIGNED_CERT)"]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect([expired.asked, garden.asked.length]).toEqual([[], 1]);
  });

  it("say so when a site speaks only HTTP/2", async () => {
    const { key, cert } = newCertificate("two.example");
    const server = createHttp2Server({ key, cert, allowHTTP1: false }, (_req, res) => res.end("two"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    open.push(server);
    const { getSecurely, made } = await gate({ rules: new LoopbackIsPublic([]), trusted: cert });
    expect((await getSecurely(`https://two.example:${(server.address() as AddressInfo).port}/`)).status).toBe(403);
    expect(made.takeRefusals()).toEqual(["two.example (it speaks only HTTP/2, which this browser cannot)"]);
  });

  it("refuse Chrome's own calls without a word about them", async () => {
    const google = await site();
    const { get, getSecurely, made } = await gate({ rules: new LoopbackIsPublic([]) });
    const headers = { "sec-fetch-site": "none", "sec-fetch-mode": "no-cors" };
    expect((await getSecurely(`https://www.google.com:${google.port}/async`, { headers })).status).toBe(403);
    expect(made.takeRefusals()).toEqual([]);
    expect((await get(`http://www.google.com:${google.port}/`, { headers: { ...headers, "sec-fetch-mode": "navigate" } })).status).toBe(200);
  });
});

describe("a site that misbehaves", () => {
  const QUICK = { connectMs: 300, answerMs: 300, silenceMs: 200, wholeMs: 1_500 };
  const misbehaving = { rules: new LoopbackIsPublic([]), times: QUICK };

  it("cannot make the gate throw with a status, a header or a trailer that Node refuses", async () => {
    const answers = ["HTTP/1.1 099 X\r\n\r\n", "HTTP/1.1 000 X\r\nContent-Length: 0\r\n\r\n", "HTTP/1.1 200 OK\r\nX-A: a\u0001b\r\n\r\nhi", "HTTP/1.1 101 Go\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n"];
    const port = await rawSite((socket, asked) => socket.end(Buffer.from(answers[Number(/ \/(\d)/.exec(asked)![1])]!, "latin1")));
    const { get } = await gate(misbehaving);
    for (const i of answers.keys()) expect((await get(`http://bad.example:${port}/${i}`)).status, answers[i]).toBe(502);
  });

  it("cannot make the gate throw with an error on any connection of a request under way, or of one it refused", async () => {
    const { key, cert } = newCertificate("slow.example");
    let isAsked = false;
    const server = createSecureServer({ key, cert }, (socket) => socket.on("error", () => undefined).once("data", () => (isAsked = true))).on("tlsClientError", () => undefined);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    open.push(server);
    const { made, getSecurely } = await gate({ rules: new LoopbackIsPublic([]), trusted: cert });
    const answer = getSecurely(`https://slow.example:${(server.address() as AddressInfo).port}/`).catch(() => "dropped");
    while (!isAsked) await new Promise((done) => setTimeout(done, 5));
    const shut = await gate({}, false);
    expect((await shut.tunnel("slow.example")).status).toBe(403);
    const connections = [made, shut.made].flatMap((one) => [...(one as unknown as { sockets: Set<Socket> }).sockets]);
    expect(connections).toHaveLength(5);
    for (const connection of connections) for (const which of ["first", "second"]) expect(() => connection.emit("error", new Error(which))).not.toThrow();
    expect(await answer).toBe("dropped");
  });

  it("is dropped after a few 1xx answers, and every byte of them counts", async () => {
    const port = await rawSite((socket) => {
      const flood = () => void (!socket.destroyed && socket.write("HTTP/1.1 103 Early\r\nLink: <a>\r\n\r\n".repeat(20), () => setImmediate(flood)));
      flood();
    });
    const { get, made } = await gate(misbehaving);
    const start = Date.now();
    expect((await get(`http://bad.example:${port}/`)).status).toBe(502);
    expect(Date.now() - start).toBeLessThan(QUICK.answerMs);
    expect(made.bytes).toBeGreaterThan(300);
  });

  it("uses up the bytes with an answer that never begins", async () => {
    const port = await rawSite((socket) => socket.write(`HTTP/1.1 200 OK\r\nX-A: ${"a".repeat(60_000)}`));
    const { get, over } = await gate({ ...misbehaving, times: { ...QUICK, answerMs: 5_000 }, maxBytes: 50_000 });
    await expect(get(`http://bad.example:${port}/`)).rejects.toThrow();
    expect(over).toEqual([1]);
  });

  it("is dropped when it is silent, slow, or sends too many headers", async () => {
    const port = await rawSite((socket, asked) => {
      if (asked.includes("/headers")) return void socket.write(`HTTP/1.1 200 OK\r\n${`X-A: ${"a".repeat(1_000)}\r\n`.repeat(100)}\r\n`);
      if (asked.includes("/silent")) return;
      socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\na\r\n");
      if (asked.includes("/drip")) setInterval(() => !socket.destroyed && socket.write("1\r\na\r\n"), 50).unref();
    });
    const { get } = await gate(misbehaving);
    expect((await get(`http://bad.example:${port}/headers`)).status).toBe(502);
    const timed = async (work: Promise<unknown>) => {
      const start = Date.now();
      await work;
      return Date.now() - start;
    };
    expect(await timed(get(`http://bad.example:${port}/silent`).then(({ status }) => expect(status).toBe(502)))).toBeLessThan(1_000);
    expect(await timed(expect(get(`http://bad.example:${port}/stuck`)).rejects.toThrow())).toBeLessThan(1_000);
    expect(await timed(expect(get(`http://bad.example:${port}/drip`)).rejects.toThrow())).toBeLessThan(3_000);
  });
});

describe("the gate under malformed traffic", () => {
  const SEED = 20261223;
  const ANSWERS = 400;
  const REQUESTS = 300;
  const AT_ONCE = 25;

  const randomFrom = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };

  const random = randomFrom(SEED);
  const pick = <T>(all: T[]): T => all[Math.floor(random() * all.length)]!;
  const some = (all: string[], most: number) => Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(all)).join("");
  const damaged = (text: string): Buffer => {
    const bytes = Buffer.from(text, "latin1");
    for (let left = Math.floor(random() * 4); left > 0 && bytes.length; left--) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
    return random() < 0.2 ? bytes.subarray(0, Math.floor(random() * bytes.length)) : bytes;
  };
  const HEADERS = ["Content-Length: 5\r\n", "Content-Length: -1\r\n", "Content-Length: 99999999999999999999\r\n", "Transfer-Encoding: chunked\r\n", "Transfer-Encoding: x\r\n", "Connection: Upgrade\r\n", "Upgrade: websocket\r\n", "Trailer: X-T\r\n", "X-A: \u0001\r\n", "X-\u00e9: b\r\n", ": none\r\n", "No colon\r\n", " folded\r\n", "Set-Cookie: a=\u00ff\r\n", "Location: http://[\r\n", "Content-Encoding: gzip\r\n", "Expect: 100-continue\r\n", "Expect: x\r\n", "Connection: close\r\n"];
  const BODIES = ["", "hello", "5\r\nhello\r\n0\r\n\r\n", "5\r\nhello\r\n0\r\nX-T: \u0001\r\nBad\r\n\r\n", "zz\r\n", "ffffffffffffffffff\r\n", "\u0000".repeat(50)];
  const STATUS = ["HTTP/1.1 200 OK", "HTTP/1.1 099 X", "HTTP/1.1 000 X", "HTTP/1.1 999 X", "HTTP/1.1 9999 X", "HTTP/1.1 100 Continue", "HTTP/1.1 101 Go", "HTTP/1.1 103 Early", "HTTP/1.1 204 None", "HTTP/1.1 304 Same", "HTTP/1.1 200 \u0001\u00ff", "HTTP/9.9 200 OK", "ICY 200", "", "HTTP/1.1 -1 X"];
  const answer = () => damaged(`${random() < 0.2 ? "HTTP/1.1 103 Early\r\n\r\n" : ""}${pick(STATUS)}\r\n${some(HEADERS, 4)}\r\n${pick(BODIES)}`);
  const inTurns = async (count: number, work: (i: number) => Promise<unknown>) => {
    for (let from = 0; from < count; from += AT_ONCE) await Promise.all(Array.from({ length: Math.min(AT_ONCE, count - from) }, (_, i) => work(from + i)));
  };

  it("never throws, whatever a site answers or a client asks, and works afterwards", { timeout: 60_000 }, async () => {
    const thrown: unknown[] = [];
    const note = (e: unknown) => void thrown.push(e);
    process.on("uncaughtException", note).on("unhandledRejection", note);
    try {
      const bad = await rawSite((socket) => (random() < 0.1 ? void (socket.write(answer()), socket.resetAndDestroy()) : void socket.end(answer())));
      const good = await site("fine");
      const { get, getSecurely, raw } = await gate({ rules: new LoopbackIsPublic([]), times: { connectMs: 200, answerMs: 200, silenceMs: 100, wholeMs: 400 }, digestAllowed: async (one) => (random() < 0.5 ? one.digest : null) });
      await inTurns(ANSWERS, (i) => (i % 8 ? get(`http://bad.example:${bad}/`) : getSecurely(`https://bad.example:${bad}/`)).catch(() => undefined));
      const TARGETS = [`http://bad.example:${bad}/`, `http://bad.example:${good.port}/`, "http://", "/", "*", "https://a.example/", "ftp://a/", `bad.example:${bad}`, "[::1]:x", ":0", "http://a:99999/", "http://%zz/", ""];
      const METHODS = ["GET", "HEAD", "POST", "CONNECT", "CONNECT", "OPTIONS", "TRACE", "PRI", "G\u0000T", ""];
      await inTurns(REQUESTS, () => raw(damaged(`${pick(METHODS)} ${pick(TARGETS)} HTTP/1.1\r\nHost: a\r\n${some(HEADERS, 4)}\r\n${pick(BODIES)}${pick(["", "\u0016\u0003\u0001\u0000\u0005hello", "GET / HTTP/1.1\r\n\r\n"])}`), Math.floor(random() * 150), random() < 0.5));
      const CONNECTS = 40;
      await inTurns(CONNECTS, (i) => raw(`CONNECT bad.example:${bad} HTTP/1.1\r\nHost: a\r\n\r\n${i % 2 ? "\u0016\u0003\u0001" : ""}`, 20, true));
      await new Promise((done) => setTimeout(done, 300));
      expect(thrown).toEqual([]);
      expect(await get(`http://good.example:${good.port}/`)).toEqual({ status: 200, body: "fine" });
    } finally {
      process.off("uncaughtException", note).off("unhandledRejection", note);
    }
  });
});

describe("what the owner lists for a job", () => {
  it("is public sites and hosts on the owner's network, each in its own list", () => {
    expect(parseJobBrowser({ sites: ["https://Example.com/x", "*.docs.example"], local: ["NAS.lan", "localhost:3000", "192.168.1.20", "[::1]:80"] })).toEqual({
      sites: ["example.com", "*.docs.example"],
      local: ["nas.lan", "localhost:3000", "192.168.1.20", "[::1]:80"],
    });
    expect(parseJobBrowser({})).toEqual({ sites: [], local: [] });
    for (const bad of [null, [], "x", { sites: ["nas.lan"] }, { sites: ["192.168.1.1"] }, { local: ["*"] }, { local: ["*.lan"] }, { local: ["http://nas.lan"] }, { local: ["nas.lan/x"] }, { local: ["nas:99999"] }, { local: "nas.lan" }, { other: 1 }, { local: Array(11).fill("a.lan") }]) {
      expect(() => parseJobBrowser(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("decides which pages open without a question", () => {
    const access = parseJobBrowser({ sites: ["example.com"], local: ["127.1:3000"] });
    expect(placeOf(access, new URL("https://docs.example.com/x"))).toBe("site");
    expect(placeOf(access, new URL("https://example.com.evil.net/"))).toBeNull();
    expect(placeOf(access, new URL("http://127.0.0.1:3000/"))).toBe("local");
    expect(placeOf(access, new URL("http://127.0.0.1:3001/"))).toBeNull();
    expect(placeOf(parseJobBrowser({ sites: ["*"] }), new URL("http://93.184.216.34/"))).toBeNull();
    expect(isListedLocal(access, "127.0.0.1", 3000)).toBe(true);
  });

  it("knows the words and addresses that do something", () => {
    for (const words of ["Buy now", "Delete", "Sign in", "Log out", "Post", "Send message", "Upload a file", "Add to basket", "Unsubscribe"]) expect(saysItActs(words), words).toBe(true);
    for (const words of ["Next page", "Documentation", "Postcards", "About us"]) expect(saysItActs(words), words).toBe(false);
    for (const path of ["/delete?id=1", "/item/7/delete", "/account/sign-in", "/logout", "/x?action=buy", "/x?do=removeItem", "/%64elete", "/%E0%A4%A"]) expect(addressActs(new URL(`https://a.example${path}`)), path).toBe(true);
    for (const path of ["/", "/docs/install", "/blog/post/12", "/search?q=trains"]) expect(addressActs(new URL(`https://a.example${path}`)), path).toBe(false);
  });
});
