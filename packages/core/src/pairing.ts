import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;
const GROUP_LENGTH = 5;
const CODE_SHAPE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);
const LOOPBACK_NAMES = ["localhost", "[::1]"];
const DEFAULT_NAME = "phone";

export const CODE_MINUTES = 5;
export const MAX_WRONG_CODES = 10;

const digestOf = (code: string): Buffer => createHash("sha256").update(code).digest();

const plainCode = (typed: string): string => typed.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");

function newCode(): string {
  const letters = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${letters.slice(0, GROUP_LENGTH)}-${letters.slice(GROUP_LENGTH)}`;
}

/** What a code gives: a token for the phone app, or the owner's own access for one browser. */
export interface Pairs {
  name: string;
  browser: boolean;
}

interface Waiting extends Pairs {
  digest: Buffer;
  expiresAt: number;
  wrongTries: number;
}

export class PairingCodes {
  private waiting: Waiting | null = null;

  constructor(private now: () => number = Date.now) {}

  make(name: string, browser = false): { code: string; expires: string } {
    const code = newCode();
    const expiresAt = this.now() + CODE_MINUTES * 60_000;
    this.waiting = { name, browser, digest: digestOf(plainCode(code)), expiresAt, wrongTries: 0 };
    return { code, expires: new Date(expiresAt).toISOString() };
  }

  get isWaiting(): boolean {
    return this.waiting !== null && this.now() < this.waiting.expiresAt;
  }

  redeem(typed: string): Pairs | null {
    const waiting = this.waiting;
    if (!waiting) return null;
    if (this.now() >= waiting.expiresAt) {
      this.waiting = null;
      return null;
    }
    const code = plainCode(typed);
    if (!CODE_SHAPE.test(code) || !timingSafeEqual(digestOf(code), waiting.digest)) {
      waiting.wrongTries++;
      if (waiting.wrongTries >= MAX_WRONG_CODES) this.waiting = null;
      return null;
    }
    this.waiting = null;
    return { name: waiting.name, browser: waiting.browser };
  }
}

export function isHomeAddress(host: string): boolean {
  const ip = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return isIP(ip) === 6 && /^f[cd]/.test(ip);
}

function isLoopback(hostname: string): boolean {
  return LOOPBACK_NAMES.includes(hostname) || hostname.startsWith("127.");
}

function parsedEntry(entry: string): URL | null {
  const bracketed = isIP(entry) === 6 ? `[${entry}]` : entry;
  return URL.canParse(`http://${bracketed}`) ? new URL(`http://${bracketed}`) : null;
}

export function phoneAddresses(server: { host: string; port: number; allowedHosts: string[] }): string[] {
  const own = parsedEntry(server.host);
  const listensElsewhere = own !== null && !isLoopback(own.hostname);
  return server.allowedHosts.flatMap((entry) => {
    const parsed = parsedEntry(entry);
    if (parsed === null || isLoopback(parsed.hostname)) return [];
    const { hostname, host, port } = parsed;
    if (!isHomeAddress(hostname)) return [`https://${host}`];
    return listensElsewhere ? [`http://${hostname}:${port || server.port}`] : [];
  });
}

export function pairingLink(address: string, code: string): string {
  return `annex://pair?${new URLSearchParams({ address, code })}`;
}

/** The code is after the #, which a browser keeps to itself: it is in no request and no server log. */
export function browserLink(address: string, code: string): string {
  return `${address}/#pair=${code}`;
}

export function freePhoneName(taken: string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(DEFAULT_NAME)) return DEFAULT_NAME;
  let number = 2;
  while (used.has(`${DEFAULT_NAME}-${number}`)) number++;
  return `${DEFAULT_NAME}-${number}`;
}
