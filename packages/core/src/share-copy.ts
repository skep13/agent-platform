import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { extname, posix } from "node:path";
import { maskSecrets } from "./mask.js";
import type { Preview, PreviewStore } from "./previews.js";
import type { SharedBody, SharedCopy, SharedSource } from "./shares.js";
import { answerWithoutChanges, type Task } from "./tasks.js";
import { isLocalName, isPrivateAddress } from "./web-policy.js";

export const MAX_SHARED_PAGE_BYTES = 5 * 1024 * 1024;
const MAX_SHARED_TEXT_BYTES = 1024 * 1024;
const MAX_TITLE = 120;
const HIDDEN_ADDRESS = "[address hidden]";
const HIDDEN_PATH = "[path hidden]";
const REST_OF_PATH = "[^\\s\"'`<>)\\]]*";
const WEB_ADDRESS = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>)\]]+/gi;
const ADDRESS_WITH_SIGN_IN = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/"'`<>@]{1,300}@[^\s"'`<>)\]]*/gi;
const FILE_ADDRESS = /\bfile:\/\/[^\s"'`<>)\]]*/gi;
const IPV4_ADDRESS = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?(?![\w.]*\d)/g;
const IPV6_ADDRESS = /\[[0-9a-f:.]{2,45}\](?::\d{1,5})?|(?<![\w:])[0-9a-f:]{2,39}(?![\w:])/gi;
const LOCAL_NAME = /(?<![\w.-])(?:localhost|[\w-]{1,63}(?:\.[\w-]{1,63}){0,4}\.(?:local|lan|internal|intranet|ts\.net|home\.arpa|corp|home(?!\()))(?::\d{1,5})?(?![\w-]|\.\w)/gi;
const MACHINE_PATH = new RegExp(`(?<![\\w./-])(?:~|/(?:home|Users|root|tmp|var|mnt|media|srv|opt|etc|private|run))/${REST_OF_PATH}`, "g");
const WINDOWS_PATH = new RegExp(`(?<![\\w])[A-Za-z]:\\\\${REST_OF_PATH}`, "g");

export class ShareTooBigError extends Error {}
export class NothingToShareError extends Error {}

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const longestFirst = (names: string[]): string[] => names.filter(Boolean).sort((a, b) => b.length - a.length);

export interface PrivateNames {
  hosts: string[];
  paths: string[];
}

function publicHost(address: string, hosts: string[]): string | null {
  try {
    const url = new URL(address);
    const host = url.hostname.toLowerCase();
    const isBareAddress = isIP(host.replace(/^\[|\]$/g, "")) !== 0;
    const isOwn = hosts.includes(host) || hosts.includes(url.host.toLowerCase());
    return isBareAddress || isOwn || !host.includes(".") || isLocalName(host) ? null : host;
  } catch {
    return null;
  }
}

export function withoutPrivateDetails(text: string, names: PrivateNames): string {
  const withoutPaths = longestFirst(names.paths).reduce((left, path) => left.replace(new RegExp(`${escapeForPattern(path)}${REST_OF_PATH}`, "g"), HIDDEN_PATH), maskSecrets(text.replace(ADDRESS_WITH_SIGN_IN, HIDDEN_ADDRESS)));
  const withoutAddresses = withoutPaths
    .replace(FILE_ADDRESS, HIDDEN_PATH)
    .replace(WEB_ADDRESS, (address) => (publicHost(address, names.hosts) ? address : HIDDEN_ADDRESS))
    .replace(MACHINE_PATH, HIDDEN_PATH)
    .replace(WINDOWS_PATH, HIDDEN_PATH)
    .replace(LOCAL_NAME, HIDDEN_ADDRESS)
    .replace(IPV4_ADDRESS, HIDDEN_ADDRESS)
    .replace(IPV6_ADDRESS, (found) => (isIP(found.replace(/^\[|\](?::\d+)?$/g, "")) === 6 && /[0-9a-f]/i.test(found) ? HIDDEN_ADDRESS : found));
  return longestFirst(names.hosts).reduce((left, host) => left.replace(new RegExp(`(?<![\\w-])${escapeForPattern(host)}(?![\\w-])`, "gi"), HIDDEN_ADDRESS), withoutAddresses);
}

const titleFrom = (text: string, names: PrivateNames): string => withoutPrivateDetails(text, names).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
const firstLineOf = (text: string): string => text.trim().split("\n")[0]!;

function limited(text: string): string {
  if (Buffer.byteLength(text) > MAX_SHARED_TEXT_BYTES) throw new ShareTooBigError(`This is too long for a share link (over ${MAX_SHARED_TEXT_BYTES / 1024 / 1024} MB of text).`);
  return text;
}

export function copyOfTask(task: Task, title: string | undefined, names: PrivateNames): SharedCopy {
  const answer = answerWithoutChanges(task).trim();
  if (!answer) throw new NothingToShareError("This task has no answer to share.");
  const finished = task.events.findLast((e) => e.type === "done")?.at ?? task.updatedAt;
  return { kind: "task", title: titleFrom(title || firstLineOf(task.prompt), names) || "Shared task", made: finished, body: { text: withoutPrivateDetails(limited(answer), names) } };
}

function sharedSource(source: { title: string; url: string; read: boolean }, names: PrivateNames): SharedSource {
  const host = publicHost(source.url, names.hosts);
  const { origin, pathname } = new URL(source.url);
  return { title: titleFrom(source.title, names), ...(host ? { address: withoutPrivateDetails(`${origin}${pathname}`, names) } : {}), read: source.read };
}

export function copyOfPreview(preview: Preview, store: PreviewStore, title: string | undefined, names: PrivateNames): SharedCopy {
  return {
    kind: preview.kind,
    title: titleFrom(title || preview.title, names) || "Shared preview",
    made: preview.created,
    body: bodyOf(preview, store, names),
    ...(preview.sources ? { sources: preview.sources.map((s) => sharedSource(s, names)) } : {}),
  };
}

const PAGE = /\.html?$/i;
const SVG = /\.svg$/i;
const TEXT = /\.(?:md|markdown|txt)$/i;
const EMBEDDED_TYPE = /^(?:image|font)\//;
const PICTURE_DATA = /(\bdata:(?:image|font)\/[\w.+-]{1,40};base64,[A-Za-z0-9+/=]*)/;

function bodyOf(preview: Preview, store: PreviewStore, names: PrivateNames): SharedBody {
  const files = new PreviewFiles(preview, store, names);
  if (TEXT.test(preview.entry)) return { text: withoutPrivateDetails(files.text(preview.entry), names) };
  if (PAGE.test(preview.entry)) return { html: stillPage(files.text(preview.entry), preview.entry, files) };
  return { image: files.dataUri(preview.entry) ?? missing(preview) };
}

function missing(preview: Preview): never {
  throw new NothingToShareError(`The preview's file ${preview.entry} is gone.`);
}

class PreviewFiles {
  private embedded = 0;
  private embeddedUris = new Set<string>();

  constructor(private preview: Preview, private store: PreviewStore, private names: PrivateNames) {}

  text(path: string): string {
    const found = this.store.file(this.preview.id, encodeURIComponent(path));
    if (!found) return missing(this.preview);
    if (statSync(found.path).size > MAX_SHARED_TEXT_BYTES) limited(" ".repeat(MAX_SHARED_TEXT_BYTES + 1));
    return limited(readFileSync(found.path, "utf8"));
  }

  hide(text: string): string {
    return text.split(PICTURE_DATA).map((part) => (this.embeddedUris.has(part) ? part : withoutPrivateDetails(part, this.names))).join("");
  }

  has(path: string): boolean {
    return this.store.file(this.preview.id, encodeURIComponent(path)) !== null;
  }

  dataUri(path: string): string | null {
    const found = this.store.file(this.preview.id, encodeURIComponent(path));
    const type = found?.type.split(";")[0] ?? "";
    if (!found || !EMBEDDED_TYPE.test(type)) return null;
    this.embedded += Math.ceil(statSync(found.path).size / 3) * 4;
    if (this.embedded > MAX_SHARED_PAGE_BYTES) throw new ShareTooBigError(`This preview is too big for a share link (over ${MAX_SHARED_PAGE_BYTES / 1024 / 1024} MB with its pictures and fonts).`);
    const bytes = SVG.test(path) ? Buffer.from(stillPage(this.text(path), path, { ...NO_FILES, hide: (text) => this.hide(text) })) : readFileSync(found.path);
    const uri = `data:${type};base64,${bytes.toString("base64")}`;
    this.embeddedUris.add(uri);
    return uri;
  }
}

type Embeds = Pick<PreviewFiles, "text" | "has" | "dataUri" | "hide">;
const NO_FILES: Omit<Embeds, "hide"> = { text: () => "", has: () => false, dataUri: () => null };

function localPath(address: string, from: string): string | null {
  const bare = address.trim().replace(/[?#].*$/s, "");
  if (!bare || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(bare)) return null;
  try {
    const path = posix.normalize(posix.join(bare.startsWith("/") ? "" : posix.dirname(from), decodeURIComponent(bare))).replace(/^\/+/, "");
    return path === ".." || path.startsWith("../") ? null : path;
  } catch {
    return null;
  }
}

function embedded(address: string, from: string, files: Embeds): string | null {
  if (/^\s*data:(?:image|font)\/[\w.+-]+[;,]/i.test(address)) return address.trim();
  const path = localPath(address, from);
  return path === null ? null : files.dataUri(path);
}

function without(text: string, open: string, close: string): string {
  let kept = "";
  let at = 0;
  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, at)) {
    kept += text.slice(at, start);
    const end = text.indexOf(close, start + open.length);
    if (end === -1) return kept;
    at = end + close.length;
  }
  return kept + text.slice(at);
}

const CSS_URL = /url\(\s{0,20}(?:"([^"]*)"|'([^']*)'|([^)("'\s]*))\s{0,20}\)/gi;
const CSS_IMPORT = /@import[^;]*;?/gi;

function stillStyle(css: string, from: string, files: Embeds): string {
  return without(css, "/*", "*/")
    .replace(CSS_IMPORT, "")
    .replace(CSS_URL, (whole, double?: string, single?: string, bare?: string) => {
      const address = double ?? single ?? bare ?? "";
      if (address.trim().startsWith("#")) return whole;
      const uri = embedded(address, from, files);
      return uri ? `url("${uri.replaceAll('"', "%22")}")` : "none";
    })
    .replace(/<\/?style/gi, "");
}

const DROPPED_WITH_CONTENT = new Set(["script", "noscript", "template", "iframe", "object", "applet", "noembed", "noframes"]);
const DROPPED_TAGS = new Set(["base", "meta", "embed", "frame", "frameset", "portal", "param"]);
const DROPPED_ATTRIBUTES = /^(?:on.*|data-.*|action|formaction|ping|srcdoc|srcset|imagesrcset|sizes|nonce|integrity|http-equiv|manifest|cite|longdesc|codebase|usemap|target|background)$/;
const TEXT_ATTRIBUTES = new Set(["alt", "title", "placeholder", "aria-label", "value", "xmlns", "xmlns:xlink"]);
const LINK_ATTRIBUTES = new Set(["href", "xlink:href"]);
const FILE_ATTRIBUTES = new Set(["src", "poster"]);
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const LEADS_AWAY = /:\/\/|^\s*(?:\/\/|javascript:|vbscript:|data:)/i;

const decoded = (value: string): string => value.replace(/&quot;/gi, '"').replace(/&#0*39;|&apos;/gi, "'").replace(/&amp;/gi, "&");
const encoded = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function attributesOf(inside: string): [string, string | undefined][] {
  return [...inside.matchAll(ATTRIBUTE)].map((m) => {
    const value = m[2] ?? m[3] ?? m[4];
    return [m[1]!, value === undefined ? undefined : decoded(value)];
  });
}

function stillAttribute(tag: string, name: string, value: string, from: string, files: Embeds): string | null {
  const key = name.toLowerCase();
  if (DROPPED_ATTRIBUTES.test(key)) return null;
  if (key === "style") return stillStyle(value, from, files);
  if (FILE_ATTRIBUTES.has(key) || (tag === "image" && LINK_ATTRIBUTES.has(key))) return embedded(value, from, files);
  if (LINK_ATTRIBUTES.has(key)) return value.startsWith("#") ? value : null;
  return !TEXT_ATTRIBUTES.has(key) && LEADS_AWAY.test(value) ? null : value;
}

function stillTag(tag: string, name: string, inside: string, from: string, files: Embeds): string {
  const kept = attributesOf(inside).flatMap(([attribute, value]) => {
    if (value === undefined) return DROPPED_ATTRIBUTES.test(attribute.toLowerCase()) ? [] : [` ${attribute}`];
    const still = stillAttribute(tag, attribute, value, from, files);
    return still === null ? [] : [` ${attribute}="${encoded(files.hide(still))}"`];
  });
  return `<${name}${kept.join("")}${/\/\s*$/.test(inside) ? "/" : ""}>`;
}

function linkedStyle(inside: string, from: string, files: Embeds): string {
  const attributes = new Map(attributesOf(inside).map(([name, value]) => [name.toLowerCase(), value ?? ""]));
  const path = /\bstylesheet\b/i.test(attributes.get("rel") ?? "") ? localPath(attributes.get("href") ?? "", from) : null;
  if (path === null || !/\.css$/i.test(path) || !files.has(path)) return "";
  const media = attributes.get("media");
  return `<style${media ? ` media="${encoded(media)}"` : ""}>${stillStyle(files.text(path), path, files)}</style>`;
}

function endOfTag(html: string, start: number): number {
  let quote = "";
  for (let at = start; at < html.length; at++) {
    const char = html[at]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === ">") return at;
    else if (char === '"' || char === "'") quote = char;
  }
  return -1;
}

const stillPage = (html: string, from: string, files: Embeds): string => files.hide(stillMarkup(html, from, files));

function stillMarkup(html: string, from: string, files: Embeds): string {
  const source = without(html, "<!--", "-->");
  const lower = source.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const start = source.indexOf("<", at);
    if (start === -1) return out.join("") + source.slice(at);
    out.push(source.slice(at, start));
    const name = /^\/?[A-Za-z][^\s/>]{0,100}/.exec(source.slice(start + 1, start + 103))?.[0];
    if (!name) {
      out.push("<");
      at = start + 1;
      continue;
    }
    const end = endOfTag(source, start + 1 + name.length);
    if (end === -1) return out.join("");
    const inside = source.slice(start + 1 + name.length, end);
    const tag = name.toLowerCase();
    at = end + 1;
    if (DROPPED_WITH_CONTENT.has(tag) || tag === "style") {
      const close = lower.indexOf(`</${tag}`, at);
      const content = source.slice(at, close === -1 ? source.length : close);
      if (tag === "style") out.push(`${stillTag(tag, name, inside, from, files)}${stillStyle(content, from, files)}</style>`);
      const closed = close === -1 ? -1 : source.indexOf(">", close);
      if (closed === -1) return out.join("");
      at = closed + 1;
    } else if (tag === "link") out.push(linkedStyle(inside, from, files));
    else if (tag.startsWith("/")) out.push(DROPPED_WITH_CONTENT.has(tag.slice(1)) ? "" : `<${name}>`);
    else if (!DROPPED_TAGS.has(tag)) out.push(stillTag(tag, name, inside, from, files));
  }
}
