import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { JobBrowserGate, type GateOptions } from "../src/job-browser-gate.js";
import { addressActs, AddressRules, isListedLocal, parseJobBrowser, placeOf, saysItActs } from "../src/job-browser-policy.js";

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

async function gate(options: Partial<GateOptions> = {}, isOpen = true) {
  const over: number[] = [];
  const made = new JobBrowserGate({
    access: { sites: [], local: [] },
    maxBytes: 1_000_000,
    mayReachLocal: () => true,
    onOverLimit: () => over.push(1),
    rules: new AddressRules([]),
    lookup: async () => ["127.0.0.1"],
    ...options,
  });
  const port = await made.listen();
  open.push(made);
  if (isOpen) made.open();
  const get = (url: string) =>
    new Promise<{ status: number; body: string }>((done, failed) => {
      request({ host: "127.0.0.1", port, path: url, headers: { host: new URL(url).host } }, (res: IncomingMessage) => {
        let body = "";
        res.on("data", (chunk) => (body += String(chunk))).on("end", () => done({ status: res.statusCode!, body })).on("error", failed);
      }).on("error", failed).end();
    });
  const tunnel = (target: string) =>
    new Promise<{ status: number; socket: Socket }>((done, failed) => {
      const socket = connect(port, "127.0.0.1", () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      socket.once("data", (data) => done({ status: Number(String(data).split(" ")[1]), socket }));
      socket.once("error", failed);
    });
  return { made, get, tunnel, over };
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
  it("refuses a public name that leads to a private address, for a page and for a tunnel, and nothing is connected", async () => {
    const inside = await site();
    const { get, tunnel, made } = await gate();
    expect((await get(`http://innocent.example:${inside.port}/x`)).status).toBe(403);
    expect((await tunnel(`innocent.example:${inside.port}`)).status).toBe(403);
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

  it("reaches a host the owner listed for the job, on the port listed, unless a page from elsewhere asks", async () => {
    const [nas, other] = [await site("nas"), await site("other")];
    let isLocalPage = true;
    const { get, tunnel } = await gate({ access: { sites: [], local: [`nas.lan:${nas.port}`] }, mayReachLocal: () => isLocalPage });
    expect((await get(`http://nas.lan:${nas.port}/`)).body).toBe("nas");
    const { status, socket } = await tunnel(`nas.lan:${nas.port}`);
    expect(status).toBe(200);
    socket.destroy();
    expect((await get(`http://nas.lan:${other.port}/`)).status).toBe(403);
    expect((await get(`http://innocent.example:${nas.port}/`)).status).toBe(403);
    isLocalPage = false;
    expect((await get(`http://nas.lan:${nas.port}/`)).status).toBe(403);
  });

  it("never reaches the core itself, also when this machine is listed", async () => {
    const core = await site();
    for (const address of ["127.0.0.1", "::1", "0.0.0.0"]) {
      const { get } = await gate({ access: { sites: [], local: ["localhost"] }, corePort: core.port, lookup: async () => [address] });
      expect((await get(`http://localhost:${core.port}/`)).status, address).toBe(403);
    }
    expect(core.asked).toEqual([]);
  });

  it("lets nothing through before the first page is opened, or after it closes", async () => {
    const inside = await site();
    const lookedUp: string[] = [];
    const { get, made } = await gate({ rules: new LoopbackIsPublic([]), lookup: async (host) => (lookedUp.push(host), ["127.0.0.1"]) }, false);
    expect((await get(`http://site.example:${inside.port}/`)).status).toBe(403);
    expect(lookedUp).toEqual([]);
    made.open();
    expect((await get(`http://site.example:${inside.port}/`)).status).toBe(200);
    made.close();
    await expect(get(`http://site.example:${inside.port}/`)).rejects.toThrow();
  });

  it("stops everything once the bytes are used up", async () => {
    const big = await site("x".repeat(200_000));
    const { get, over } = await gate({ rules: new LoopbackIsPublic([]), maxBytes: 100_000 });
    await expect(get(`http://site.example:${big.port}/`)).rejects.toThrow();
    expect(over).toEqual([1]);
    await expect(get(`http://site.example:${big.port}/`)).rejects.toThrow();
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
