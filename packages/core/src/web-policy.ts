import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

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

const familyOf = (address: string): "ipv4" | "ipv6" => (isIP(address) === 6 ? "ipv6" : "ipv4");

export function networkList(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, bits] = cidr.split("/") as [string, string];
    list.addSubnet(address, Number(bits), familyOf(address));
  }
  return list;
}

export const inNetworks = (list: BlockList, address: string): boolean => list.check(address, familyOf(address));

const NOT_PUBLIC_V4 = networkList([
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
]);
const GLOBAL_V6 = networkList(["2000::/3"]);
const NOT_PUBLIC_V6 = networkList(["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]);

/** Loopback, private, link-local, carrier-grade NAT (Tailscale) and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  const address = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(address) === 0 || address.includes("%")) return true;
  if (isIP(address) === 4) return inNetworks(NOT_PUBLIC_V4, address);
  return !inNetworks(GLOBAL_V6, address) || inNetworks(NOT_PUBLIC_V6, address);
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
