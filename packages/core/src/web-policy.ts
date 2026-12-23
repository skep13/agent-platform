import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * What a job may do on the web without anyone to ask: search, and read pages on the sites
 * listed ("*" for any public site). Home, lab and Tailscale addresses are never allowed, even
 * with "*", so text a job reads cannot send it into the local network.
 */
export interface JobWeb {
  search: boolean;
  sites: string[];
}

export const MAX_SITES = 30;
const SITE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const LOCAL_NAMES = /(^|\.)(localhost|local|lan|home|internal|intranet|corp|ts\.net|home\.arpa)$/;

export const isLocalName = (host: string): boolean => LOCAL_NAMES.test(host);

export class WebPolicyError extends Error {}

/** Checks what the owner gave. undefined means no web access. */
export function parseJobWeb(given: unknown): JobWeb | undefined {
  if (given === undefined || given === null) return undefined;
  if (typeof given !== "object") throw new WebPolicyError("web must be { search, sites }.");
  const { search, sites } = given as { search?: unknown; sites?: unknown };
  const list = sites === undefined ? [] : sites;
  if (!Array.isArray(list) || list.some((s) => typeof s !== "string")) throw new WebPolicyError("sites must be a list of site names.");
  const clean = [...new Set((list as string[]).map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))];
  if (clean.length > MAX_SITES) throw new WebPolicyError(`At most ${MAX_SITES} sites.`);
  for (const s of clean) {
    if (s === "*") continue;
    if (!SITE.test(s) || LOCAL_NAMES.test(s)) throw new WebPolicyError(`"${s}" is not a public site name (like example.com or *.example.com).`);
  }
  if (search !== true && !clean.length) return undefined;
  return { search: search === true, sites: clean };
}

/** Loopback, private, link-local, carrier-grade NAT (Tailscale) and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(v) === 6) {
    if (v === "::" || v === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v)?.[1];
    if (mapped) return isPrivateAddress(mapped);
    return /^(fc|fd|fe[89ab])/.test(v) || v.startsWith("fd7a:115c:a1e0");
  }
  return true; // not an address at all: refuse
}

export const listed = (host: string, sites: string[]) => sites.some((s) => s === "*" || host === s || (s.startsWith("*.") ? host.endsWith(s.slice(1)) : host.endsWith(`.${s}`)));

export type Lookup = (host: string) => Promise<string[]>;
const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

/** Answers a tool's request ("search …" or "fetch <url>") for a job with this policy. */
export async function jobWebAllows(web: JobWeb | undefined, command: string, lookup: Lookup = defaultLookup, pin?: (addresses: string[]) => void): Promise<boolean> {
  if (!web) return false;
  const [verb, ...rest] = command.trim().split(/\s+/);
  if (verb === "search") return web.search;
  if (verb !== "fetch") return false;
  let url: URL;
  try {
    url = new URL(rest.join(" "));
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host.replace(/^\[|\]$/g, ""))) return false; // sites are named, never bare addresses
  if (LOCAL_NAMES.test(host) || !host.includes(".") || !listed(host, web.sites)) return false;
  try {
    const addresses = await lookup(host);
    const allowed = addresses.length > 0 && !addresses.some(isPrivateAddress);
    if (allowed) pin?.(addresses);
    return allowed;
  } catch {
    return false;
  }
}
