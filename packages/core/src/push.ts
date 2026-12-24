import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, type JsonWebKey } from "node:crypto";
import { lookup as lookupAll } from "node:dns/promises";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { join } from "node:path";
import { decodeKey, encryptPush, parseSubscription, PushInputError, vapidAuthorization, type PushSubscription } from "./push-crypto.js";
import { replaceFile } from "./replace-file.js";
import type { TaskEvent } from "./tasks.js";
import { isPrivateAddress } from "./web-policy.js";

export const PUSH_TIMEOUT_MS = 5_000;
export const MAX_SUBSCRIPTIONS = 32;
const MAX_IN_FLIGHT_SENDS = 64;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 4096;
const KEY_FILE = "push-vapid.json";
const SUBSCRIPTIONS_FILE = "push-subscriptions.json";
const ALERTS_FILE = "push-alerts.json";
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const P256_PUBLIC_KEY_BYTES = 65;
const P256_COORDINATE_BYTES = 32;
const UNCOMPRESSED_POINT = 4;
const APPROVAL_TTL_SECONDS = 10 * 60;
const RESULT_TTL_SECONDS = 24 * 60 * 60;

export type PushResolver = (host: string) => Promise<string[]>;
export type PushTransport = (url: URL, address: string, headers: Record<string, string>, body: Buffer, signal: AbortSignal) => Promise<number>;
export interface PushOptions {
  resolve?: PushResolver;
  transport?: PushTransport;
  timeoutMs?: number;
}
interface VapidKeys {
  privateKey: JsonWebKey;
  publicKey: string;
}
interface Notice {
  title: string;
  ttl: number;
  urgency: "high" | "normal";
}

export type AlertKind = "runs" | "watchers" | "bottlenecks" | "held";

export const SWITCHED_ALERTS = ["runs", "watchers", "bottlenecks"] as const satisfies readonly AlertKind[];
export type AlertSwitches = Record<(typeof SWITCHED_ALERTS)[number], boolean>;

const ALL_ALERTS_ON: AlertSwitches = { runs: true, watchers: true, bottlenecks: true };

function readSwitches(value: unknown): Partial<AlertSwitches> {
  const given = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  const isSwitch = ([kind, on]: [string, unknown]) => (SWITCHED_ALERTS as readonly string[]).includes(kind) && typeof on === "boolean";
  if (!given.length || !given.every(isSwitch)) throw new PushInputError(`send true or false for one or more of ${SWITCHED_ALERTS.join(", ")}`);
  return Object.fromEntries(given);
}

const ALERT_TITLES: Record<AlertKind, string> = {
  runs: "Run alert",
  watchers: "Watcher alert",
  bottlenecks: "Bottleneck warning",
  held: "Alerts held during quiet hours",
};
const ALERT_NOTICE: Notice = { title: "", ttl: RESULT_TTL_SECONDS, urgency: "normal" };

const NOTICES: Partial<Record<TaskEvent["type"], Notice>> = {
  approval: { title: "Approval requested", ttl: APPROVAL_TTL_SECONDS, urgency: "high" },
  done: { title: "Task finished", ttl: RESULT_TTL_SECONDS, urgency: "normal" },
  failed: { title: "Task failed", ttl: RESULT_TTL_SECONDS, urgency: "normal" },
};

export function pushNotice(event: TaskEvent): Notice | null {
  return NOTICES[event.type] ?? null;
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
const isPosix = () => process.platform !== "win32";

function refuseLink(path: string, what: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`${what} must not be a symbolic link`);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

function readPrivate(path: string): string | null {
  refuseLink(path, "push state");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") throw new Error("push state must not be a symbolic link");
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_STATE_BYTES) throw new Error("push state is not a small regular file");
    if (isPosix() && (stat.mode & 0o077) !== 0) fchmodSync(fd, PRIVATE_FILE_MODE);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function writePrivate(path: string, value: unknown): void {
  refuseLink(path, "push state");
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, PRIVATE_FILE_MODE);
  try {
    writeFileSync(fd, JSON.stringify(value));
    if (isPosix()) fchmodSync(fd, PRIVATE_FILE_MODE);
  } catch (error) {
    closeSync(fd);
    unlinkSync(temp);
    throw error;
  }
  closeSync(fd);
  replaceFile(temp, path);
}

function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase();
  const embedded = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (embedded) {
    const [a, b, c, d] = embedded.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, embedded.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail, extra] = text.split("::");
  if (extra !== undefined) return null;
  const parse = (part: string | undefined) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const front = parse(head);
  const back = parse(tail);
  const groups = tail === undefined ? front : [...front, ...new Array<number>(8 - front.length - back.length).fill(0), ...back];
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

function isGlobalIpv6(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const [first, second, third] = groups as [number, number, number];
  const globalUnicast = (first & 0xe000) === 0x2000;
  const teredo = first === 0x2001 && second === 0;
  const benchmarking = first === 0x2001 && second === 0x0002 && third === 0;
  const orchid = first === 0x2001 && (second & 0xfff0) === 0x0010;
  const documentation = (first === 0x2001 && second === 0x0db8) || (first === 0x3fff && (second & 0xf000) === 0);
  const sixToFour = first === 0x2002;
  return globalUnicast && !teredo && !benchmarking && !orchid && !documentation && !sixToFour;
}

const RESERVED_IPV4_PREFIXES = ["192.0.0.", "192.0.2.", "198.51.100.", "203.0.113."];

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !isPrivateAddress(address) && !RESERVED_IPV4_PREFIXES.some((prefix) => address.startsWith(prefix));
  if (version === 6) return !isPrivateAddress(address) && isGlobalIpv6(address);
  return false;
}

function withinDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const expire = () => reject(new PushInputError("push deadline exceeded"));
    if (signal.aborted) return expire();
    signal.addEventListener("abort", expire, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", expire));
  });
}

const systemResolve: PushResolver = async (host) => (await lookupAll(host, { all: true, verbatim: true })).map((entry) => entry.address);

export async function validatePushEndpoint(endpoint: string, resolve: PushResolver = systemResolve, signal: AbortSignal = AbortSignal.timeout(PUSH_TIMEOUT_MS)): Promise<{ url: URL; address: string }> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PushInputError("push endpoint is not a URL");
  }
  if (url.protocol !== "https:") throw new PushInputError("push endpoint must use https");
  if (url.username || url.password || url.hash || url.port) throw new PushInputError("push endpoint must have no credentials, fragment or port");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await withinDeadline(resolve(host), signal);
  } catch {
    throw new PushInputError("push endpoint name could not be looked up");
  }
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) throw new PushInputError("push endpoint must resolve only to public addresses");
  return { url, address: addresses[0]! };
}

function pinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  return (_host, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

export const sendPush: PushTransport = (url, address, headers, body, signal) =>
  new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", headers, signal, agent: false, lookup: pinnedLookup(address) }, (res) => {
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_RESPONSE_BYTES) req.destroy(new Error("push service answer is too large"));
      });
      res.on("error", reject);
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });

function publicKeyOf(privateKey: JsonWebKey): string {
  const jwk = createPublicKey(createPrivateKey({ key: privateKey, format: "jwk" })).export({ format: "jwk" });
  if (jwk.crv !== "P-256") throw new Error("not a P-256 key");
  return Buffer.concat([Buffer.from([UNCOMPRESSED_POINT]), decodeKey(jwk.x, P256_COORDINATE_BYTES), decodeKey(jwk.y, P256_COORDINATE_BYTES)]).toString("base64url");
}

function readKeys(text: string): VapidKeys {
  try {
    const keys = JSON.parse(text) as VapidKeys;
    decodeKey(keys.publicKey, P256_PUBLIC_KEY_BYTES);
    if (publicKeyOf(keys.privateKey) !== keys.publicKey) throw new Error("mismatch");
    return { privateKey: keys.privateKey, publicKey: keys.publicKey };
  } catch {
    throw new Error("invalid push key file");
  }
}

function newKeys(): VapidKeys {
  const privateKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  return { privateKey, publicKey: publicKeyOf(privateKey) };
}

export class PushService {
  private keys?: VapidKeys;
  private subscriptions?: PushSubscription[];
  private inFlight = 0;
  private readonly resolve: PushResolver;
  private readonly transport: PushTransport;
  private readonly timeoutMs: number;

  constructor(private readonly dir: string, options: PushOptions = {}) {
    this.resolve = options.resolve ?? systemResolve;
    this.transport = options.transport ?? sendPush;
    this.timeoutMs = options.timeoutMs ?? PUSH_TIMEOUT_MS;
  }

  private prepareDir(): void {
    refuseLink(this.dir, "push folder");
    mkdirSync(this.dir, { recursive: true, mode: PRIVATE_DIR_MODE });
    refuseLink(this.dir, "push folder");
  }

  private vapid(): VapidKeys {
    if (this.keys) return this.keys;
    refuseLink(this.dir, "push folder");
    const path = join(this.dir, KEY_FILE);
    const stored = readPrivate(path);
    if (stored !== null) return (this.keys = readKeys(stored));
    this.prepareDir();
    const keys = newKeys();
    writePrivate(path, keys);
    return (this.keys = keys);
  }

  publicKey(): string {
    return this.vapid().publicKey;
  }

  private list(): PushSubscription[] {
    if (this.subscriptions) return this.subscriptions;
    refuseLink(this.dir, "push folder");
    const stored = readPrivate(join(this.dir, SUBSCRIPTIONS_FILE));
    let parsed: unknown;
    try {
      parsed = stored === null ? [] : JSON.parse(stored);
      if (!Array.isArray(parsed) || parsed.length > MAX_SUBSCRIPTIONS) throw new Error("not a list");
      this.subscriptions = parsed.map(parseSubscription);
    } catch {
      throw new Error("invalid push subscriptions file");
    }
    return this.subscriptions;
  }

  private save(list: PushSubscription[]): void {
    this.prepareDir();
    writePrivate(join(this.dir, SUBSCRIPTIONS_FILE), list);
    this.subscriptions = list;
  }

  alertSwitches(): AlertSwitches {
    refuseLink(this.dir, "push folder");
    const stored = readPrivate(join(this.dir, ALERTS_FILE));
    if (stored === null) return ALL_ALERTS_ON;
    try {
      return { ...ALL_ALERTS_ON, ...readSwitches(JSON.parse(stored)) };
    } catch {
      throw new Error("invalid push alerts file");
    }
  }

  setAlertSwitches(value: unknown): AlertSwitches {
    const switches = { ...this.alertSwitches(), ...readSwitches(value) };
    this.prepareDir();
    writePrivate(join(this.dir, ALERTS_FILE), switches);
    return switches;
  }

  subscriptionCount(): number {
    return this.list().length;
  }

  async subscribe(value: unknown): Promise<void> {
    const subscription = parseSubscription(value);
    await validatePushEndpoint(subscription.endpoint, this.resolve, AbortSignal.timeout(this.timeoutMs));
    this.vapid();
    const others = this.list().filter((entry) => entry.endpoint !== subscription.endpoint);
    if (others.length >= MAX_SUBSCRIPTIONS) throw new PushInputError(`push subscription limit of ${MAX_SUBSCRIPTIONS} reached; turn notifications off on a device you no longer use`);
    this.save([...others, subscription]);
  }

  unsubscribe(endpoint: string): void {
    const list = this.list();
    const kept = list.filter((entry) => entry.endpoint !== endpoint);
    if (kept.length !== list.length) this.save(kept);
  }

  private forget(subscription: PushSubscription): void {
    const list = this.list();
    if (list.includes(subscription)) this.save(list.filter((entry) => entry !== subscription));
  }

  private async deliver(subscription: PushSubscription, payload: Buffer, notice: Notice, subject: string): Promise<boolean> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const { url, address } = await validatePushEndpoint(subscription.endpoint, this.resolve, signal);
    const keys = this.vapid();
    const body = encryptPush(payload, subscription);
    const headers = {
      authorization: vapidAuthorization(subscription.endpoint, keys.privateKey, keys.publicKey, subject),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ttl: String(notice.ttl),
      urgency: notice.urgency,
    };
    const status = await withinDeadline(this.transport(url, address, headers, body, signal), signal);
    if (status === 404 || status === 410) this.forget(subscription);
    return status >= 200 && status < 300;
  }

  private async fanOut(payload: Buffer, notice: Notice, subject: string): Promise<{ sent: number; failed: number }> {
    const list = [...this.list()];
    const room = Math.max(0, MAX_IN_FLIGHT_SENDS - this.inFlight);
    const now = list.slice(0, room);
    this.inFlight += now.length;
    const results = await Promise.allSettled(
      now.map((subscription) => this.deliver(subscription, payload, notice, subject).finally(() => this.inFlight--)),
    );
    const sent = results.filter((result) => result.status === "fulfilled" && result.value).length;
    return { sent, failed: list.length - sent };
  }

  async notify(taskId: string, event: TaskEvent, subject: string): Promise<{ sent: number; failed: number }> {
    const notice = pushNotice(event);
    if (!notice) return { sent: 0, failed: 0 };
    return this.fanOut(Buffer.from(JSON.stringify({ title: notice.title, taskId })), notice, subject);
  }

  async notifyAlert(kind: AlertKind, subject: string): Promise<{ sent: number; failed: number }> {
    const title = ALERT_TITLES[kind];
    return this.fanOut(Buffer.from(JSON.stringify({ title, alert: kind })), { ...ALERT_NOTICE, title }, subject);
  }
}
