import { mkdtempSync, rmSync } from "node:fs";
import { lookup as lookupAll } from "node:dns/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { join } from "node:path";
import { isPublicAddress } from "./push.js";
import { headerParts, SOCKET_FOLDER_PREFIX, type OpenSecret, type SecretSettings } from "./secret-store.js";
import type { Lookup } from "./web-policy.js";

export interface Outgoing {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: Buffer;
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface Reach {
  lookup?: Lookup;
  isPublic?: (address: string) => boolean;
  ca?: string;
  timeoutMs?: number;
}

export class RequestRefused extends Error {}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const SENT_HEADERS = /^(accept|accept-language|content-type|user-agent|if-(none-)?match|if-(un)?modified-since|idempotency-key|prefer|[a-z0-9]+(-[a-z0-9]+)*-version)$/;
const RETURNED_HEADERS = /^(content-type|content-language|etag|last-modified|link|location|retry-after|date|x-request-id|(x-)?ratelimit(-[a-z]+)*)$/;
const OWN_HEADERS = new Set(["host", "connection", "content-length", "accept-encoding", "keep-alive"]);
const HEADER_TEXT = /^[\t\x20-\x7e]*$/;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_URL_CHARS = 8_192;
const REQUEST_TIMEOUT_MS = 30_000;
const PARTIAL_CONTENT = 206;
const REFUSED = 403;
const UNREACHABLE = 502;
const LONGEST_SOCKET_PATH = 100;
const SOCKET_NAME = "s";

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function checkOutgoing(secret: SecretSettings, given: { method?: string; url: string; headers?: Record<string, string>; body?: Buffer }): Outgoing {
  const method = (given.method ?? "GET").toUpperCase();
  if (!METHODS.has(method)) throw new RequestRefused(`The method must be one of ${[...METHODS].join(", ")}.`);
  if (given.url.length > MAX_URL_CHARS || !URL.canParse(given.url)) throw new RequestRefused("That is not a valid address.");
  const url = new URL(given.url);
  if (url.protocol !== "https:") throw new RequestRefused("A secret is only sent over https.");
  if (url.username || url.password) throw new RequestRefused("The address may not hold a user name or a password.");
  if (!secret.hosts.includes(url.host)) throw new RequestRefused(`The owner did not list ${url.host} for this secret. Listed: ${secret.hosts.join(", ") || "no host"}.`);
  url.hash = "";
  const carrier = headerParts(secret.header).name.toLowerCase();
  const headers: Record<string, string> = {};
  for (const [givenName, value] of Object.entries(given.headers ?? {})) {
    const name = givenName.toLowerCase();
    if (OWN_HEADERS.has(name)) continue;
    if (name === carrier) throw new RequestRefused(`The header ${givenName} is added for you. Leave it out.`);
    if (!SENT_HEADERS.test(name) || !HEADER_TEXT.test(value)) throw new RequestRefused(`The header ${givenName.slice(0, 60)} cannot be sent with a secret.`);
    headers[name] = value;
  }
  const body = given.body ?? Buffer.alloc(0);
  if (body.length > MAX_BODY_BYTES) throw new RequestRefused("The body is over 1 MB.");
  if (body.length && (method === "GET" || method === "HEAD")) throw new RequestRefused(`${method} takes no body.`);
  return { method, url, headers, body };
}

const systemLookup: Lookup = async (host) => (await lookupAll(host, { all: true })).map(({ address }) => address);

async function checkedAddresses(host: string, reach: Reach): Promise<string[]> {
  const addresses = await (reach.lookup ?? systemLookup)(host).catch(() => []);
  if (!addresses.length) throw new RequestRefused(`${host} could not be looked up.`);
  if (!addresses.every(reach.isPublic ?? isPublicAddress)) throw new RequestRefused(`${host} answers with a private address now, so nothing was sent.`);
  return addresses;
}

function lookupOf(addresses: string[]): LookupFunction {
  const checked = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_host, options, callback) => (options.all ? callback(null, checked) : callback(null, checked[0]!.address, checked[0]!.family));
}

function readReply(res: IncomingMessage, method: string): Promise<Buffer> {
  const encoding = res.headers["content-encoding"]?.trim().toLowerCase();
  if (encoding && encoding !== "identity") throw new RequestRefused(`The answer is packed (${encoding.slice(0, 20)}), so it cannot be checked for the secret.`);
  if (res.statusCode === PARTIAL_CONTENT) throw new RequestRefused("The answer is only a part, so it cannot be checked for the secret.");
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (chunk: Buffer) => {
      size += chunk.length;
      chunks.push(chunk);
      if (size > MAX_BODY_BYTES) res.destroy(new RequestRefused("The answer is over 1 MB, so it was not read."));
    });
    res.on("error", reject);
    res.on("end", () => (res.complete || method === "HEAD" ? resolve(Buffer.concat(chunks)) : reject(new RequestRefused("The answer broke off."))));
    res.on("aborted", () => reject(new RequestRefused("The answer broke off.")));
  });
}

export async function sendWithSecret(secret: OpenSecret, outgoing: Outgoing, hide: (text: string) => string, reach: Reach = {}, stop?: AbortSignal): Promise<Reply> {
  const { method, url, headers, body } = checkOutgoing(secret, { ...outgoing, url: outgoing.url.href });
  const addresses = await checkedAddresses(url.hostname, reach);
  const timeout = AbortSignal.timeout(reach.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const carrier = headerParts(secret.header);
  const sent = { "user-agent": "annex-agent", ...headers, "accept-encoding": "identity", ...(body.length ? { "content-length": String(body.length) } : {}), [carrier.name]: `${carrier.before}${secret.value}${carrier.after}` };
  const answer = await new Promise<{ res: IncomingMessage; body: Buffer }>((resolve, reject) => {
    const req = httpsRequest(url, { method, headers: sent, lookup: lookupOf(addresses), servername: url.hostname, rejectUnauthorized: true, agent: new Agent({ keepAlive: false }), signal: stop ? AbortSignal.any([stop, timeout]) : timeout, ...(reach.ca === undefined ? {} : { ca: reach.ca }) }, (res) => {
      try {
        readReply(res, method).then((read) => resolve({ res, body: read }), reject);
      } catch (e) {
        res.destroy();
        reject(e);
      }
    });
    req.on("error", reject);
    req.end(body);
  }).catch((e: unknown) => {
    if (e instanceof RequestRefused) throw e;
    throw new Error(hide(`${url.host} could not be asked: ${errorText(e)}`));
  });
  const returned = Object.entries(answer.res.headers).flatMap(([name, value]) => (value !== undefined && RETURNED_HEADERS.test(name) ? [[name, hide(String(value))] as const] : []));
  return { status: answer.res.statusCode ?? 0, headers: Object.fromEntries(returned), body: Buffer.from(hide(answer.body.toString("latin1")), "latin1") };
}

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RequestRefused("The body is over 1 MB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function askedAddress(req: IncomingMessage): string {
  const target = req.url ?? "/";
  if (target.startsWith("/")) return `https://${req.headers.host ?? ""}${target}`;
  return target.replace(/^http:/i, "https:");
}

export type Forward = (given: { method: string; url: string; headers: Record<string, string>; body: Buffer }) => Promise<Reply>;

export interface SecretSocket {
  folder: string;
  path: string;
  name: string;
  close(): void;
}

export async function openSecretSocket(storeFolder: string, forward: Forward): Promise<SecretSocket> {
  const folder = mkdtempSync(join(storeFolder, SOCKET_FOLDER_PREFIX));
  const path = join(folder, SOCKET_NAME);
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const headers = Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, String(value)]));
      const reply = await forward({ method: req.method ?? "GET", url: askedAddress(req), headers, body: await bodyOf(req) });
      res.writeHead(reply.status, { ...reply.headers, "content-length": reply.body.length, connection: "close" }).end(reply.body);
    } catch (e) {
      res.writeHead(e instanceof RequestRefused ? REFUSED : UNREACHABLE, { "content-type": "text/plain; charset=utf-8", connection: "close" }).end(`${errorText(e)}\n`);
    }
  };
  const server = createServer((req, res) => void answer(req, res));
  const close = (): void => {
    server.close();
    server.closeAllConnections();
    rmSync(folder, { recursive: true, force: true });
  };
  if (Buffer.byteLength(path) > LONGEST_SOCKET_PATH) {
    close();
    throw new Error("The data folder's path is too long for a program to reach the proxy. Use secret_request instead, or give the core a shorter dataDir.");
  }
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
  return { folder, path, name: SOCKET_NAME, close };
}
