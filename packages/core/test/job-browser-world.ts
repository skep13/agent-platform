import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome } from "../src/browser.js";
import { JobBrowser, type JobBrowserNews } from "../src/job-browser.js";
import type { HideStored } from "../src/job-browser-picture.js";
import { AddressRules, DEFAULT_JOB_BROWSER, type JobBrowserAccess, type JobBrowserSettings } from "../src/job-browser-policy.js";
import { jobBrowserTools } from "../src/job-browser-tools.js";
import { DEFAULT_COMMAND_POLICY, type Tool, type ToolContext, type ToolResult } from "../src/tools.js";

const PROFILES = mkdtempSync(join(tmpdir(), "annex-jb-"));
const FONT_LIST = join(PROFILES, "fonts");
export const TIMEOUT_MS = 90_000;
const PUBLIC = "127.0.0.1";
const PRIVATE = "::1";

export class PublicLoopback extends AddressRules {
  constructor() {
    super([]);
  }
  override isPublic(address: string): boolean {
    return address === PUBLIC;
  }
}

export const lookup = async (host: string): Promise<string[]> => [host.endsWith(".lan") || host.startsWith("rebind.") ? PRIVATE : PUBLIC];

export interface Reply {
  redirect?: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  waitMs?: number;
}

export type Pages = Record<string, string | Reply>;

export interface Web {
  port: number;
  asked: string[];
  close: () => void;
}

async function serve(pages: Pages, host: string, port: number): Promise<Web> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    const name = String(req.headers.host).split(":")[0]!;
    const path = req.url!.split("?")[0]!;
    let body = "";
    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      if (path !== "/favicon.ico") asked.push(`${req.method} ${name}${req.url}${body ? ` ${body}` : ""}`);
      const page = pages[`${name}${path}`];
      if (page === undefined) return void res.writeHead(404, { "access-control-allow-origin": "*" }).end();
      const { redirect, status = redirect ? 302 : 200, headers = {}, body: text = "", waitMs = 0 } = typeof page === "string" ? { body: page } : page;
      const filled = (value: string) => value.replaceAll("PORT", String(at));
      const answer = () => res.writeHead(status, { "content-type": "text/html; charset=utf-8", "access-control-allow-origin": "*", ...(redirect ? { location: filled(redirect) } : {}), ...headers }).end(filled(text));
      setTimeout(answer, waitMs);
    });
  });
  await new Promise<void>((done, failed) => server.once("error", failed).listen({ port, host, ipv6Only: host === PRIVATE }, done));
  const at = (server.address() as AddressInfo).port;
  return { port: at, asked, close: () => (server.closeAllConnections(), server.close()) };
}

export async function web(pages: Pages): Promise<{ outside: Web; inside: Web; close: () => void }> {
  const outside = await serve(pages, PUBLIC, 0);
  const inside = await serve(pages, PRIVATE, outside.port);
  return { outside, inside, close: () => (outside.close(), inside.close()) };
}

export interface Question {
  command: string;
  reason: string;
  tier?: string;
}

export interface Driven {
  browser: JobBrowser;
  news: JobBrowserNews[];
  asked: Question[];
  profiles: string;
  root: string;
  use: (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;
  numberOf: (result: ToolResult, words: string) => number;
}

export interface DriveOptions {
  access?: Partial<JobBrowserAccess>;
  limits?: Partial<JobBrowserSettings>;
  answer?: (question: Question) => boolean | Promise<boolean>;
  corePort?: number;
  seesPictures?: boolean;
  mayUse?: () => boolean;
  rules?: AddressRules;
  profiles?: string;
  asksEveryAddress?: () => boolean;
  trusted?: string;
  chrome?: string;
  hidesStored?: () => HideStored | undefined;
}

export function drive({ access = {}, limits = {}, answer = () => false, corePort, seesPictures = false, mayUse = () => true, rules = new PublicLoopback(), profiles = PROFILES, asksEveryAddress, trusted, chrome = findChrome(), hidesStored }: DriveOptions): Driven {
  const root = mkdtempSync(join(tmpdir(), "annex-job-root-"));
  const news: JobBrowserNews[] = [];
  const asked: Question[] = [];
  const browser = new JobBrowser({
    chrome,
    profiles,
    access: { sites: [], local: [], ...access },
    limits: { ...DEFAULT_JOB_BROWSER, ...limits },
    onNews: (one) => news.push(one),
    lookup,
    rules,
    ...(corePort === undefined ? {} : { corePort }),
    ...(asksEveryAddress ? { asksEveryAddress } : {}),
    ...(trusted ? { trusted } : {}),
    ...(hidesStored ? { hidesStored } : {}),
  });
  const tools: Tool[] = jobBrowserTools(browser, { seesPictures, mayUse });
  const ctx: ToolContext = {
    root,
    policy: DEFAULT_COMMAND_POLICY,
    commandTimeoutMs: 1_000,
    approve: async (question) => {
      asked.push(question);
      return answer(question);
    },
  };
  return {
    browser,
    news,
    asked,
    profiles,
    root,
    use: (name, args = {}) => tools.find((tool) => tool.spec.name === name)!.run(args, ctx),
    numberOf: (result, words) => {
      const found = result.output.split("\n").find((line) => /^\[\d+\]/.test(line) && line.includes(words));
      if (!found) throw new Error(`No control with "${words}" in:\n${result.output}`);
      return Number(/^\[(\d+)\]/.exec(found)![1]);
    },
  };
}

interface InnerPages {
  tab: unknown;
  evaluate: (tab: unknown, script: string) => Promise<unknown>;
}

export function changePage({ browser }: Driven, script: string): Promise<unknown> {
  const inner = browser as unknown as InnerPages;
  return inner.evaluate(inner.tab, script);
}

export const page = (body: string, title = "Shop") => `<!doctype html><title>${title}</title><body>${body}`;

export const profilesIn = (dir: string): string[] => readdirSync(dir).filter((name) => name.startsWith("profile-"));

export const closers: (() => unknown)[] = [];
export function newProfilesWithFonts(profiles: string): string {
  if (existsSync(FONT_LIST)) cpSync(FONT_LIST, join(profiles, "fonts"), { recursive: true });
  return profiles;
}

export const removeProfiles = (): void => rmSync(PROFILES, { recursive: true, force: true });

export async function closeWorlds(): Promise<void> {
  for (const close of closers.splice(0)) await close();
}

export async function world(pages: Pages, options: DriveOptions = {}) {
  const sites = await web(pages);
  const driven = drive({ access: { sites: ["shop.example"] }, ...options });
  closers.push(() => driven.browser.close(), sites.close);
  const at = (address: string) => `http://${address.replace("/", `:${sites.outside.port}/`)}`;
  return { ...sites, ...driven, at };
}

export function processesWith(text: string): number[] {
  if (process.platform !== "linux") return [];
  return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text) ? [Number(pid)] : [];
    } catch {
      return [];
    }
  });
}

export async function until(isTrue: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!isTrue()) {
    if (Date.now() > deadline) throw new Error(`Waited ${ms} ms for ${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}
