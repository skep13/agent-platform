import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { once } from "node:events";
import { createServer, request, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import type { Duplex, Stream } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as connectSecurely, createServer as createSecureServer, TLSSocket, type Server as SecureServer } from "node:tls";
import { newCertificate } from "./job-browser-certificate.js";
import { AddressRules, bareName, isListedLocal, portOf, type JobBrowserAccess } from "./job-browser-policy.js";
import { digestOf } from "./job-browser-sends.js";
import type { Lookup } from "./web-policy.js";

const LOOPBACK = "127.0.0.1";
const CERTIFICATE_NAME = "job browser gate";
const HTTP_1 = ["http/1.1"];
const NO_COMMON_HTTP = /NO_APPLICATION_PROTOCOL$/;
const TLS_HANDSHAKE = 22;
const MEASURE_MS = 100;
const REFUSALS_KEPT = 20;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_SENT_BYTES = 64 * 1024;
const MAX_INTERIM_ANSWERS = 5;
const DEFAULT_TIMES: GateTimes = { connectMs: 10_000, answerMs: 30_000, silenceMs: 60_000, wholeMs: 10 * 60_000 };
const READING_METHODS = new Set(["GET", "HEAD"]);
const OTHER_METHOD_HEADERS = ["x-http-method-override", "x-http-method", "x-method-override"];
const NOT_FORWARDED = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);
const TICKET_HEADER = "x-job-browser-ticket";
const ANY = /^/;
const LEARNED_HEADERS = ["accept", "accept-language", "user-agent"];
const BROWSERS_OWN = new Map<string, RegExp>([
  ["cache-control", /^(no-cache|max-age=0)$/],
  ["pragma", /^no-cache$/],
  ["upgrade-insecure-requests", /^1$/],
  ...["accept-encoding", "connection", "content-length", "content-type", "cookie", "host", "origin", "proxy-connection", "referer", "transfer-encoding", TICKET_HEADER].map((name): [string, RegExp] => [name, ANY]),
]);
const REFUSED_TUNNEL = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const OPEN_TUNNEL = "HTTP/1.1 200 Connection Established\r\n\r\n";
const TUNNEL_TARGET = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+):\d{1,5}$/i;

const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((found) => found.address);

export class GateRefusal extends Error {}

export interface AddedHeader {
  name: string;
  length: number;
}

export interface SendingRequest {
  method: string;
  address: string;
  type: string;
  headers: AddedHeader[];
  hasCookies: boolean;
  body: string;
  digest: string;
}

export interface GateTimes {
  connectMs: number;
  answerMs: number;
  silenceMs: number;
  wholeMs: number;
}

export interface GateOptions {
  access: JobBrowserAccess;
  maxBytes: number;
  digestAllowed: (request: SendingRequest) => Promise<string | null>;
  onOverLimit: () => void;
  corePort?: number;
  rules?: AddressRules;
  lookup?: Lookup;
  times?: GateTimes;
  trusted?: string;
}

interface Ticket {
  name: string;
  value: string;
}

export class JobBrowserGate {
  private server: Server;
  private secureServer: SecureServer;
  private rules: AddressRules;
  private lookup: Lookup;
  private times: GateTimes;
  private sockets = new Set<Duplex>();
  private lines = new Set<Socket>();
  private bytesOfClosedLines = 0;
  private measuring: NodeJS.Timeout | undefined;
  private tunnels = new Map<number, string>();
  private tickets = new Map<string, string>();
  private isOpen = false;
  private hasAnswered = false;
  private learned = new Set(["accept: */*"]);
  private isClosed = false;
  private refused: string[] = [];
  readonly certificatePin: string;

  constructor(private options: GateOptions) {
    this.rules = options.rules ?? new AddressRules();
    this.lookup = options.lookup ?? systemLookup;
    this.times = options.times ?? DEFAULT_TIMES;
    const { key, cert, pin } = newCertificate(CERTIFICATE_NAME);
    this.certificatePin = pin;
    this.server = createServer({ maxHeaderSize: MAX_HEADER_BYTES }, (req, res) => void this.forward(req, res).catch(() => res.destroy()));
    this.server.on("connection", (socket: Socket) => this.keep(socket));
    this.server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => void this.tunnel(req, client as Socket, head));
    this.server.on("upgrade", (req: IncomingMessage, client: Duplex) => this.refuseLiveConnection(req, client));
    this.server.on("clientError", (_error, client: Duplex) => client.destroy());
    this.secureServer = createSecureServer({ key, cert, ALPNProtocols: HTTP_1 }, (client) => this.server.emit("connection", client));
    this.secureServer.on("tlsClientError", (_error, client) => client.destroy());
  }

  get bytes(): number {
    return [...this.lines].reduce((sum, line) => sum + bytesOn(line), this.bytesOfClosedLines);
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
    this.measuring = setInterval(() => this.measure(), MEASURE_MS);
  }

  close(): void {
    this.isOpen = false;
    this.isClosed = true;
    clearInterval(this.measuring);
    if (this.server.listening) this.server.close();
    for (const socket of this.sockets) socket.destroy();
  }

  ticketFor(method: string, address: string): Ticket {
    const value = randomBytes(16).toString("hex");
    this.tickets.set(value, `${method} ${new URL(address).href}`);
    return { name: TICKET_HEADER, value };
  }

  dropTickets(): void {
    this.tickets.clear();
  }

  takeRefusals(): string[] {
    return this.refused.splice(0);
  }

  private keep(socket: Duplex): void {
    survivesErrors(socket);
    if (this.isClosed) return void socket.destroy();
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
  }

  private measure(): void {
    if (this.bytes <= this.options.maxBytes) return;
    this.close();
    this.options.onOverLimit();
  }

  private refuse(host: string, why: string): never {
    if (this.isOpen && this.refused.length < REFUSALS_KEPT) this.refused.push(`${host} (${why})`);
    throw new GateRefusal(why);
  }

  private checkAddress(host: string, port: number, address: string, isListed: boolean): void {
    if (this.rules.isPublic(address)) return;
    if (!isListed) this.refuse(host, "a private or local address");
    if (port === this.options.corePort && this.rules.isThisMachine(address)) this.refuse(host, "this service itself");
  }

  private async addressesOf(host: string, port: number, isListed: boolean): Promise<string[]> {
    const addresses = isIP(host) ? [host] : await this.lookup(host).catch(() => []);
    if (!addresses.length) this.refuse(host, "no such host");
    for (const address of addresses) this.checkAddress(host, port, address, isListed);
    return addresses;
  }

  private async reach(host: string, port: number, addresses: string[], isListed: boolean): Promise<Socket> {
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
    try {
      this.checkAddress(host, port, socket.remoteAddress ?? "", isListed);
    } catch (e) {
      socket.destroy();
      throw e;
    }
  }

  private async dial(address: string, port: number): Promise<Socket> {
    const socket = connect({ host: address, port });
    this.keep(socket);
    this.lines.add(socket);
    socket.once("close", () => {
      this.lines.delete(socket);
      this.bytesOfClosedLines += bytesOn(socket);
    });
    await opened(socket, "connect", this.times.connectMs);
    return socket;
  }

  private async secured(line: Socket, host: string): Promise<TLSSocket> {
    const { trusted } = this.options;
    const socket = connectSecurely({ rejectUnauthorized: true, socket: line, host, ALPNProtocols: HTTP_1, ...(isIP(host) ? {} : { servername: host }), ...(trusted ? { ca: trusted } : {}) });
    this.keep(socket);
    try {
      await opened(socket, "secureConnect", this.times.connectMs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "it did not answer";
      this.refuse(host, NO_COMMON_HTTP.test(code) ? "it speaks only HTTP/2, which this browser cannot" : `no safe connection to it: ${code}`);
    }
    return socket;
  }

  private async tunnel(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    this.keep(client);
    try {
      const target = req.url ?? "";
      if (client instanceof TLSSocket || !TUNNEL_TARGET.test(target) || client.remotePort === undefined) return void client.end(REFUSED_TUNNEL);
      client.setTimeout(this.times.connectMs, () => client.destroy());
      client.write(OPEN_TUNNEL);
      const first = head.length ? head : ((await once(client, "data")) as [Buffer])[0];
      client.pause();
      client.setTimeout(0);
      if (first[0] !== TLS_HANDSHAKE) this.refuse(target, "a live connection, which can send without a question");
      this.nameTunnel(client, client.remotePort, target);
      client.unshift(first);
      this.secureServer.emit("connection", client);
    } catch {
      client.destroy();
    }
  }

  private nameTunnel(client: Socket, port: number, target: string): void {
    this.tunnels.set(port, target);
    client.once("close", () => this.tunnels.delete(port));
  }

  private refuseLiveConnection(req: IncomingMessage, client: Duplex): void {
    survivesErrors(client);
    try {
      this.refuse(this.addressAsked(req).host, "a live connection, which can send without a question");
    } catch {
      client.destroy();
    }
  }

  private addressAsked(req: IncomingMessage): URL {
    const asked = req.url ?? "";
    if (req.socket instanceof TLSSocket) {
      const target = this.tunnels.get(req.socket.remotePort ?? 0);
      if (!target || !asked.startsWith("/")) throw new GateRefusal("an address that cannot be read");
      return new URL(`https://${target}${asked}`);
    }
    const url = new URL(asked);
    if (url.protocol !== "http:") throw new GateRefusal("only web addresses go through the gate");
    return url;
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    survivesErrors(req);
    survivesErrors(res);
    try {
      await this.answer(req, res);
    } catch (e) {
      endWith(res, e instanceof GateRefusal ? 403 : 502);
    }
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (isChromesOwn(req)) throw new GateRefusal("a call of Chrome itself");
    const url = this.addressAsked(req);
    const host = bareName(url.hostname);
    const port = portOf(url);
    if (!this.isOpen) this.refuse(host, "the browser has opened no page yet");
    this.checkKind(req, host);
    this.learnHeaders(req);
    const isListed = isListedLocal(this.options.access, host, port);
    const addresses = await this.addressesOf(host, port, isListed);
    if (isListed && !this.hasTicket(req, url)) this.refuse(host, "a host on your network, asked for by something other than its own page");
    const body = READING_METHODS.has(req.method!) ? undefined : await this.bodyAllowed(req, url, host);
    const line = await this.reach(host, port, addresses, isListed);
    if (res.destroyed) return void line.destroy();
    res.once("close", () => line.destroy());
    const site = url.protocol === "https:" ? await this.secured(line, host) : line;
    await this.exchange(site, req, url, body, res);
  }

  private checkKind(req: IncomingMessage, host: string): void {
    if (req.headers["service-worker"] !== undefined) this.refuse(host, "a service worker, which would go on after its page");
    if (OTHER_METHOD_HEADERS.some((name) => req.headers[name] !== undefined)) this.refuse(host, "a request that says it is of another kind than it looks");
    const hasBody = req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) !== 0;
    if (READING_METHODS.has(req.method!) && hasBody) this.refuse(host, "a request to read that also sends");
  }

  private learnHeaders({ headers }: IncomingMessage): void {
    if (this.hasAnswered) return;
    for (const name of LEARNED_HEADERS) this.learned.add(`${name}: ${headers[name]}`);
  }

  private headersAdded({ headers }: IncomingMessage): AddedHeader[] {
    const isOwn = (name: string, value: string): boolean => name.startsWith("sec-") || this.learned.has(`${name}: ${value}`) || (BROWSERS_OWN.get(name)?.test(value) ?? false);
    return Object.entries(headers).flatMap(([name, value]) => (isOwn(name, String(value)) ? [] : [{ name, length: String(value).length }]));
  }

  private hasTicket(req: IncomingMessage, url: URL): boolean {
    const value = String(req.headers[TICKET_HEADER]);
    const isGood = this.tickets.get(value) === `${req.method} ${url.href}`;
    this.tickets.delete(value);
    return isGood;
  }

  private async bodyAllowed(req: IncomingMessage, url: URL, host: string): Promise<Buffer> {
    const body = await wholeBody(req);
    const text = body && textOf(body);
    if (body === undefined || text === undefined) this.refuse(host, "it was sent something that cannot be shown to the owner");
    const allowed = await this.options.digestAllowed({ method: req.method!, address: url.href, type: req.headers["content-type"] ?? "", headers: this.headersAdded(req), hasCookies: req.headers.cookie !== undefined, body: text, digest: digestOf(body) });
    if (allowed !== digestOf(body)) throw new GateRefusal("the owner did not allow it");
    return body;
  }

  private async exchange(site: Duplex, req: IncomingMessage, url: URL, body: Buffer | undefined, res: ServerResponse): Promise<void> {
    const { answerMs, silenceMs, wholeMs } = this.times;
    const stop = () => site.destroy(new Error("the site took too long"));
    const whole = setTimeout(stop, wholeMs);
    const untilAnswer = setTimeout(stop, answerMs);
    try {
      const onward = request({ createConnection: () => site as Socket, method: req.method, path: `${url.pathname}${url.search}`, headers: headersOnward(req, url, body), maxHeaderSize: MAX_HEADER_BYTES });
      const answer = await answerTo(onward, body);
      clearTimeout(untilAnswer);
      (site as Socket).setTimeout(silenceMs, stop);
      this.hasAnswered = true;
      res.writeHead(answer.statusCode ?? 0, forwardable(answer.rawHeaders).flat());
      answer.on("data", () => this.measure());
      await pipeline(answer, res);
    } finally {
      clearTimeout(whole);
      clearTimeout(untilAnswer);
    }
  }
}

const bytesOn = (line: Socket): number => line.bytesRead + line.bytesWritten;

function survivesErrors(stream: Stream & { destroy: () => unknown }): void {
  stream.on("error", () => stream.destroy());
}

function isChromesOwn(req: IncomingMessage): boolean {
  return req.headers["sec-fetch-site"] === "none" && req.headers["sec-fetch-mode"] !== "navigate";
}

function opened(socket: Socket, event: "connect" | "secureConnect", ms: number): Promise<void> {
  return new Promise((done, failed) => {
    const timer = setTimeout(() => socket.destroy(new Error("it did not answer")), ms);
    socket.once(event, () => {
      clearTimeout(timer);
      done();
    });
    socket.once("error", failed);
    socket.once("close", () => {
      clearTimeout(timer);
      failed(new Error("it closed the connection"));
    });
  });
}

function answerTo(onward: ClientRequest, body: Buffer | undefined): Promise<IncomingMessage> {
  return new Promise((done, failed) => {
    let interim = 0;
    survivesErrors(onward);
    onward.on("error", failed);
    onward.on("close", () => failed(new Error("the site gave no answer")));
    onward.on("information", () => {
      if (++interim > MAX_INTERIM_ANSWERS) onward.destroy(new Error("the site never came to its answer"));
    });
    onward.once("response", (answer) => {
      survivesErrors(answer);
      done(answer);
    });
    onward.end(body);
  });
}

async function wholeBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_SENT_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function textOf(body: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return undefined;
  }
}

function headersOnward(req: IncomingMessage, url: URL, body: Buffer | undefined): string[] {
  const own = new Set(["host", "content-length", "expect", TICKET_HEADER]);
  const passed = forwardable(req.rawHeaders).filter(([name]) => !own.has(name.toLowerCase()));
  return [...passed, ["Host", url.host], ["Connection", "close"], ...(body ? [["Content-Length", String(body.length)]] : [])].flat();
}

function forwardable(rawHeaders: string[]): [string, string][] {
  const pairs = rawHeaders.flatMap((name, i): [string, string][] => (i % 2 === 0 ? [[name, rawHeaders[i + 1]!]] : []));
  return pairs.filter(([name]) => !NOT_FORWARDED.has(name.toLowerCase()));
}

function endWith(res: ServerResponse, status: number): void {
  if (res.headersSent || res.destroyed) return void res.destroy();
  res.writeHead(status, { "content-length": "0", connection: "close" });
  res.end();
}
