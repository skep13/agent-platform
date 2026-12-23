import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { isPrivateAddress, listed, parseJobWeb, WebPolicyError } from "./web-policy.js";

export interface JobBrowserAccess {
  sites: string[];
  local: string[];
}

export interface JobBrowserSettings {
  enabled: boolean;
  pages: number;
  minutes: number;
  memoryMB: number;
  megabytes: number;
}

export const DEFAULT_JOB_BROWSER: JobBrowserSettings = { enabled: false, pages: 50, minutes: 15, memoryMB: 1500, megabytes: 200 };

export const JOB_BROWSER_LIMITS = {
  pages: { min: 1, max: 1000 },
  minutes: { min: 1, max: 240 },
  memoryMB: { min: 300, max: 32_768 },
  megabytes: { min: 1, max: 10_000 },
};

const MAX_LOCAL_HOSTS = 10;
const LOCAL_HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/;
const MAX_PORT = 65_535;

export const bareName = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

function canonicalHost(host: string): string | null {
  try {
    return bareName(new URL(`http://${host}`).hostname);
  } catch {
    return null;
  }
}

const inBrackets = (host: string): string => (host.includes(":") ? `[${host}]` : host);

function localEntry(given: string): string {
  const parts = LOCAL_HOST.exec(given.trim().toLowerCase());
  const host = parts && canonicalHost(parts[1]!);
  const port = parts?.[3] === undefined ? undefined : Number(parts[3]);
  if (!host || (port !== undefined && (port < 1 || port > MAX_PORT))) {
    throw new WebPolicyError(`"${given}" is not a host on your network (like nas.lan, 192.168.1.20 or localhost:3000).`);
  }
  return port === undefined ? inBrackets(host) : `${inBrackets(host)}:${port}`;
}

export function parseJobBrowser(given: unknown): JobBrowserAccess {
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw new WebPolicyError("browser must be { sites, local }.");
  const unknown = Object.keys(given).find((key) => key !== "sites" && key !== "local");
  if (unknown !== undefined) throw new WebPolicyError(`browser.${unknown} is not known: browser takes sites and local.`);
  const { sites, local = [] } = given as { sites?: unknown; local?: unknown };
  if (!Array.isArray(local) || local.some((host) => typeof host !== "string")) throw new WebPolicyError("browser.local must be a list of hosts on your network.");
  if (local.length > MAX_LOCAL_HOSTS) throw new WebPolicyError(`At most ${MAX_LOCAL_HOSTS} hosts in browser.local.`);
  return { sites: parseJobWeb({ sites })?.sites ?? [], local: [...new Set((local as string[]).map(localEntry))] };
}

const DEFAULT_PORTS: Record<string, number> = { "http:": 80, "https:": 443 };

export const portOf = (url: URL): number => (url.port ? Number(url.port) : (DEFAULT_PORTS[url.protocol] ?? 0));

export function isListedLocal(access: JobBrowserAccess, host: string, port: number): boolean {
  const name = inBrackets(bareName(host));
  return access.local.includes(name) || access.local.includes(`${name}:${port}`);
}

export type Place = "site" | "local";

export function placeOf(access: JobBrowserAccess, url: URL): Place | null {
  if (isListedLocal(access, url.hostname, portOf(url))) return "local";
  const host = bareName(url.hostname);
  return isIP(host) === 0 && listed(host, access.sites) ? "site" : null;
}

const NOT_PUBLIC_V4 = ["192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.51.100.0/24", "203.0.113.0/24"];
const NOT_PUBLIC_V6 = ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"];
const GLOBAL_V6 = "2000::/3";

const familyOf = (address: string): "ipv4" | "ipv6" => (isIP(address) === 6 ? "ipv6" : "ipv4");

function blockListOf(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, bits] = cidr.split("/") as [string, string];
    list.addSubnet(address, Number(bits), familyOf(address));
  }
  return list;
}

const reserved = blockListOf([...NOT_PUBLIC_V4, ...NOT_PUBLIC_V6]);
const globalV6 = blockListOf([GLOBAL_V6]);

export function ownNetworks(): string[] {
  return Object.values(networkInterfaces()).flatMap((all) => (all ?? []).flatMap((one) => (one.cidr ? [one.cidr.replace(/%[^/]*/, "")] : [])));
}

export class AddressRules {
  private own: BlockList;
  private machine: Set<string>;

  constructor(networks: string[] = ownNetworks()) {
    this.own = blockListOf(networks);
    this.machine = new Set(networks.map((cidr) => cidr.split("/")[0]!));
  }

  isPublic(address: string): boolean {
    if (isIP(address) === 0 || address.includes("%") || isPrivateAddress(address)) return false;
    const family = familyOf(address);
    if (family === "ipv6" && !globalV6.check(address, family)) return false;
    return !reserved.check(address, family) && !this.own.check(address, family);
  }

  isThisMachine(address: string): boolean {
    const host = canonicalHost(inBrackets(address)) ?? address;
    return /^(127\.|0\.0\.0\.0$|::1?$|::ffff:7f|::ffff:0:0$)/.test(host) || this.machine.has(address);
  }
}

const RISKY_WORDS = /\b(add to|approve|book|buy|cancel|checkout|check out|confirm|delete|donate|erase|follow|join|like|log ?(in|out|off|on)|order|pay|post|publish|purchase|register|remove|reply|reset|save|send|share|sign ?(in|out|up|off|on)|submit|subscribe|transfer|unsubscribe|upload|vote)\b/i;
const RISKY_IN_ADDRESS = new Set([
  "approve", "buy", "cancel", "checkout", "confirm", "delete", "destroy", "donate", "erase", "login", "logoff", "logon", "logout", "pay", "payment", "purchase", "register", "remove",
  "reset", "send", "signin", "signoff", "signon", "signout", "signup", "submit", "subscribe", "transfer", "unsubscribe", "upload", "vote",
]);
const SPLIT_WORDS = /\b(log|sign)[^a-z0-9]?(in|out|off|on|up)\b/g;

export const saysItActs = (words: string): boolean => RISKY_WORDS.test(words);

export function addressActs(url: URL): boolean {
  let text = `${url.pathname} ${url.search}`;
  try {
    text = decodeURIComponent(text);
  } catch {
    return true;
  }
  const words = text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/_/g, " ").replace(SPLIT_WORDS, "$1$2");
  return words.split(/[^a-z]+/).some((word) => RISKY_IN_ADDRESS.has(word));
}
