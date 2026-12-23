import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import type { Duplex, Readable } from "node:stream";
import { AddressRules, bareName, isListedLocal, type JobBrowserAccess } from "./job-browser-policy.js";
import type { Lookup } from "./web-policy.js";

const LOOPBACK = "127.0.0.1";
const CONNECT_TIMEOUT_MS = 10_000;
const HTTPS_PORT = 443;
const HTTP_PORT = 80;
const REFUSALS_KEPT = 20;
const NOT_FORWARDED = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);
const REFUSED_TUNNEL = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const OPEN_TUNNEL = "HTTP/1.1 200 Connection Established\r\n\r\n";

const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((found) => found.address);

export class GateRefusal extends Error {}

export interface GateOptions {
  access: JobBrowserAccess;
  maxBytes: number;
  mayReachLocal: () => boolean;
  onOverLimit: () => void;
  corePort?: number;
  rules?: AddressRules;
  lookup?: Lookup;
}

export class JobBrowserGate {
  private server: Server;
  private rules: AddressRules;
  private lookup: Lookup;
  private sockets = new Set<Duplex>();
  private localSockets = new Set<Socket>();
  private isOpen = false;
  private isClosed = false;
  private refused: string[] = [];
  bytes = 0;

  constructor(private options: GateOptions) {
    this.rules = options.rules ?? new AddressRules();
    this.lookup = options.lookup ?? systemLookup;
    this.server = createServer((req, res) => void this.forward(req, res));
    this.server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => void this.tunnel(req, client, head));
    this.server.on("connection", (socket: Socket) => this.keep(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>((done, failed) => {
      this.server.once("error", failed);
      this.server.listen(0, LOOPBACK, done);
    });
    if (this.isClosed) {
      this.server.close();
      throw new GateRefusal("the gate is closed");
    }
    return (this.server.address() as AddressInfo).port;
  }

  open(): void {
    this.isOpen = true;
  }

  close(): void {
    this.isOpen = false;
    this.isClosed = true;
    if (this.server.listening) this.server.close();
    for (const socket of this.sockets) socket.destroy();
  }

  dropLocal(): void {
    for (const socket of this.localSockets) socket.destroy();
  }

  takeRefusals(): string[] {
    return this.refused.splice(0);
  }

  private keep(socket: Duplex): void {
    this.sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => this.sockets.delete(socket));
  }

  private count(stream: Readable): void {
    stream.on("data", (chunk: Buffer) => {
      this.bytes += chunk.length;
      if (this.bytes <= this.options.maxBytes || !this.isOpen) return;
      this.close();
      this.options.onOverLimit();
    });
  }

  private refuse(host: string, why: string): never {
    if (this.isOpen && this.refused.length < REFUSALS_KEPT) this.refused.push(`${host.slice(0, 253)} (${why})`);
    throw new GateRefusal(why);
  }

  private checkAddress(host: string, port: number, address: string, isListed: boolean): void {
    if (this.rules.isPublic(address)) return;
    if (!isListed) this.refuse(host, "a private or local address");
    if (port === this.options.corePort && this.rules.isThisMachine(address)) this.refuse(host, "this service itself");
    if (!this.options.mayReachLocal()) this.refuse(host, "a host on your network, asked for by a page from elsewhere");
  }

  private async reach(given: string, port: number): Promise<Socket> {
    const host = bareName(given);
    if (!this.isOpen) this.refuse(host, "the browser has opened no page yet");
    const isListed = isListedLocal(this.options.access, host, port);
    const addresses = isIP(host) ? [host] : await this.lookup(host).catch(() => []);
    if (!addresses.length) this.refuse(host, "no such host");
    for (const address of addresses) this.checkAddress(host, port, address, isListed);
    let failure: unknown;
    for (const address of addresses) {
      try {
        const socket = await this.dial(address, port);
        this.checkConnected(host, port, socket, isListed);
        return socket;
      } catch (e) {
        if (e instanceof GateRefusal) throw e;
        failure = e;
      }
    }
    throw failure;
  }

  private checkConnected(host: string, port: number, socket: Socket, isListed: boolean): void {
    const address = socket.remoteAddress ?? "";
    try {
      if (!this.isOpen) this.refuse(host, "the browser is closed");
      this.checkAddress(host, port, address, isListed);
    } catch (e) {
      socket.destroy();
      throw e;
    }
    if (this.rules.isPublic(address)) return;
    this.localSockets.add(socket);
    socket.once("close", () => this.localSockets.delete(socket));
  }

  private dial(address: string, port: number): Promise<Socket> {
    return new Promise((done, failed) => {
      const socket = connect({ host: address, port });
      this.keep(socket);
      socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy(new Error(`${address} did not answer`)));
      socket.once("error", failed);
      socket.once("connect", () => {
        socket.setTimeout(0);
        done(socket);
      });
    });
  }

  private async tunnel(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    this.keep(client);
    try {
      const { hostname, port } = new URL(`http://${req.url}`);
      const site = await this.reach(hostname, port ? Number(port) : req.url!.endsWith(`:${HTTP_PORT}`) ? HTTP_PORT : HTTPS_PORT);
      this.count(client);
      this.count(site);
      client.write(OPEN_TUNNEL);
      if (head.length) site.write(head);
      client.pipe(site).pipe(client);
      site.once("close", () => client.destroy());
      client.once("close", () => site.destroy());
    } catch {
      client.end(REFUSED_TUNNEL);
    }
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "");
      if (url.protocol !== "http:") throw new GateRefusal("only web addresses go through the gate");
      const site = await this.reach(url.hostname, url.port ? Number(url.port) : HTTP_PORT);
      const headers = [...forwardable(req.rawHeaders).filter(([name]) => name.toLowerCase() !== "host"), ["Host", url.host], ["Connection", "close"]].flat();
      const onward = request({ createConnection: () => site, method: req.method, path: `${url.pathname}${url.search}`, headers });
      onward.once("error", () => endWith(res, 502));
      onward.once("response", (answer) => {
        this.count(answer);
        res.writeHead(answer.statusCode ?? 502, forwardable(answer.rawHeaders).flat());
        answer.once("error", () => res.destroy());
        answer.pipe(res);
      });
      res.once("close", () => site.destroy());
      this.count(req);
      req.pipe(onward);
    } catch (e) {
      endWith(res, e instanceof GateRefusal ? 403 : 502);
    }
  }
}

function forwardable(rawHeaders: string[]): [string, string][] {
  const pairs = rawHeaders.flatMap((name, i): [string, string][] => (i % 2 === 0 ? [[name, rawHeaders[i + 1]!]] : []));
  return pairs.filter(([name]) => !NOT_FORWARDED.has(name.toLowerCase()));
}

function endWith(res: ServerResponse, status: number): void {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { "content-length": "0", connection: "close" });
  res.end();
}
