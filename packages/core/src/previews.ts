import { randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { newSecret } from "./auth.js";
import { isKeptFromCommands } from "./jail.js";
import { fail, ok, str, type Tool } from "./tools.js";

/**
 * Previews: a site, document, report or design the agent made, shown in the app's preview pane.
 * The agent writes the file in its working copy and calls show_preview; the core keeps a copy
 * under ~/.annex/previews/<id>, so the preview stays as it was shown even after the working copy
 * changes, is applied or is thrown away. A preview is served from an address with an unguessable
 * id and a sandboxing policy, so its pages can't reach the app, its cookies or the API.
 */

export type PreviewKind = "site" | "document" | "report" | "design";
export const previewsFolder = (home: string): string => join(home, "previews");
export const PREVIEW_KINDS: PreviewKind[] = ["site", "document", "report", "design"];

export interface PreviewSource {
  title: string;
  url: string;
  /** The agent read this page in the chat (web_fetch), rather than only naming it. */
  read: boolean;
}

export interface Preview {
  id: string;
  chat?: string;
  task?: string;
  kind: PreviewKind;
  title: string;
  /** The shown file, relative to the preview's own folder. */
  entry: string;
  /** Where it came from in the working copy, for the owner's reference. */
  from: string;
  created: string;
  sources?: PreviewSource[];
  /** Made in a local-only chat: its pages load nothing from other machines. */
  offline?: boolean;
}

const KIND_FILES: Record<PreviewKind, string[]> = {
  site: [".html", ".htm"],
  document: [".md", ".markdown", ".txt", ".html", ".htm"],
  report: [".md", ".markdown", ".html", ".htm"],
  design: [".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".html", ".htm"],
};

export const PREVIEW_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Limits on what one preview copies. A site is its entry file's folder. */
export const PREVIEW_LIMITS = { files: 400, bytes: 25 * 1024 * 1024, sources: 50, perChat: 50 };
const SKIPPED = new Set([".git", "node_modules"]);
const ID = /^[A-Za-z0-9_-]{22}$/;
const MAX_TITLE = 120;

export type PreviewOwner = { chat: string } | { task: string };
const ownerOf = (owner: string | PreviewOwner): PreviewOwner => (typeof owner === "string" ? { chat: owner } : owner);
const belongsTo = (preview: Preview, owner: PreviewOwner): boolean => ("task" in owner ? preview.task === owner.task : preview.chat === owner.chat);

/**
 * Pages served from a preview run as their own opaque origin: scripts may run, but they can't
 * read the app's cookies or storage, call the API with the owner's session, or reach the
 * network beyond images, styles and fonts. Only the app may frame them. A sandboxed page's
 * 'self' matches nothing, so the preview's own files are allowed by the address they come from.
 */
export function previewPolicy(host: string, offline = false): string {
  // The host the browser asked for (already checked against server.allowedHosts), by either
  // scheme, so it also holds behind a proxy that ends TLS.
  const own = /^[A-Za-z0-9.-]+(:\d+)?$|^\[[0-9A-Fa-f:.]+\](:\d+)?$/.test(host) ? `http://${host} https://${host}` : "'none'";
  const web = offline ? "" : " https:";
  const windows = offline ? "" : " allow-popups allow-popups-to-escape-sandbox";
  return [
    `sandbox allow-scripts${windows} allow-forms`,
    `default-src ${own} data: blob:`,
    `script-src ${own} 'unsafe-inline'`,
    `style-src ${own} 'unsafe-inline'${web}`,
    `img-src ${own} data: blob:${web}`,
    `font-src ${own} data:${web}`,
    `media-src ${own} data: blob:`,
    "connect-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export class PreviewError extends Error {}

const realPath = realpathSync.native;
const isHidden = (path: string): boolean => path.split(/[\\/]/).some((part) => part.startsWith("."));
const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

function clean(text: unknown, max: number): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** The URL as written by the agent, if it is an http(s) address; fragments do not count. */
function sourceUrl(given: unknown): string | null {
  if (typeof given !== "string") return null;
  try {
    const url = new URL(given.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The sources a report shows: the ones the agent named, each marked read if the chat fetched
 * it, and if it named none, every page the chat read.
 */
export function reportSources(named: unknown, fetched: Map<string, string>): PreviewSource[] {
  const out = new Map<string, PreviewSource>();
  const list = Array.isArray(named) ? named : [];
  for (const item of list) {
    const raw: Record<string, unknown> = item && typeof item === "object" ? (item as Record<string, unknown>) : { url: item };
    const url = sourceUrl(raw.url);
    if (!url || out.has(url)) continue;
    out.set(url, { url, title: clean(raw.title, 200) || fetched.get(url) || new URL(url).host, read: fetched.has(url) });
  }
  if (!list.length) for (const [url, title] of fetched) out.set(url, { url, title: title || new URL(url).host, read: true });
  return [...out.values()].slice(0, PREVIEW_LIMITS.sources);
}

/** Copies `from` (a file, or a site's folder) into `to`, within the limits, skipping links. */
function copyLimited(from: string, to: string, folder: boolean): void {
  let files = 0;
  let bytes = 0;
  const count = (path: string) => {
    const s = lstatSync(path);
    if (s.isSymbolicLink() || isKeptFromCommands(path)) return;
    if (s.isDirectory()) {
      for (const name of readdirSync(path)) if (!SKIPPED.has(name) && !name.startsWith(".")) count(join(path, name));
      return;
    }
    files++;
    bytes += s.size;
    if (files > PREVIEW_LIMITS.files || bytes > PREVIEW_LIMITS.bytes) {
      throw new PreviewError(`That folder is too big to preview (over ${PREVIEW_LIMITS.files} files or ${PREVIEW_LIMITS.bytes / 1024 / 1024} MB). Put the site in a folder of its own.`);
    }
  };
  count(from);
  mkdirSync(to, { recursive: true });
  if (!folder) {
    cpSync(from, join(to, basename(from)));
    return;
  }
  cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      const name = basename(src);
      return src === from || (!SKIPPED.has(name) && !name.startsWith(".") && !lstatSync(src).isSymbolicLink() && !isKeptFromCommands(src));
    },
  });
}

export class PreviewStore {
  constructor(readonly dir: string) {}

  /** Copies the file (or a site's folder) at `path` in `root` and records the preview. */
  add(owner: string | PreviewOwner, root: string, given: { kind: PreviewKind; title: string; path: string; sources?: PreviewSource[]; offline?: boolean }): Preview {
    if (!PREVIEW_KINDS.includes(given.kind)) throw new PreviewError(`kind must be one of ${PREVIEW_KINDS.join(", ")}.`);
    if (!given.path || isAbsolute(given.path)) throw new PreviewError("Give the file's path inside the working copy, such as site/index.html.");
    const top = realPath(root);
    const wanted = resolve(top, given.path);
    if (!isInside(wanted, top) || !existsSync(wanted)) throw new PreviewError(`There is no file ${given.path} in the working copy. Write it first.`);
    const file = realPath(wanted);
    if (!isInside(file, top) || !statSync(file).isFile()) throw new PreviewError(`${given.path} is not a file in the working copy.`);
    if (isKeptFromCommands(file)) throw new PreviewError("That folder is off limits.");
    if (isHidden(relative(top, wanted)) || isHidden(relative(top, file))) throw new PreviewError("Hidden files and folders are never shown in a preview.");
    const ext = extname(file).toLowerCase();
    if (!KIND_FILES[given.kind].includes(ext)) throw new PreviewError(`A ${given.kind} preview shows ${KIND_FILES[given.kind].join(", ")} files, not ${ext || "files without an extension"}.`);
    const site = ext === ".html" || ext === ".htm";
    const id = newSecret(randomBytes, 16); // typed after `annex share`, so never with a dash in front
    const home = join(this.dir, id);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      copyLimited(site ? dirname(file) : file, join(home, "files"), site);
    } catch (e) {
      rmSync(home, { recursive: true, force: true });
      throw e;
    }
    const preview: Preview = {
      id,
      ...ownerOf(owner),
      kind: given.kind,
      title: clean(given.title, MAX_TITLE) || basename(file),
      entry: site ? relative(dirname(file), file).split(sep).join("/") : basename(file),
      from: relative(top, file).split(sep).join("/"),
      created: new Date().toISOString(),
      ...(given.sources ? { sources: given.sources } : {}),
      ...(given.offline ? { offline: true } : {}),
    };
    writeFileSync(join(home, "preview.json"), `${JSON.stringify(preview, null, 2)}\n`, { mode: 0o600 });
    for (const old of this.ownedBy(ownerOf(owner)).filter((p) => p.id !== id).slice(0, 1 - PREVIEW_LIMITS.perChat)) this.remove(old.id);
    return preview;
  }

  get(id: string): Preview | null {
    if (!ID.test(id)) return null;
    try {
      return JSON.parse(readFileSync(join(this.dir, id, "preview.json"), "utf8")) as Preview;
    } catch {
      return null;
    }
  }

  /** The file to serve for `rest` (the path after the id), or null. Never leaves the copy. */
  file(id: string, rest: string): { path: string; type: string; offline: boolean } | null {
    const preview = this.get(id);
    if (!preview) return null;
    const folder = join(this.dir, id, "files");
    let wanted: string;
    try {
      wanted = resolve(folder, decodeURIComponent(rest || preview.entry));
    } catch {
      return null;
    }
    if (!isInside(wanted, folder) || wanted === folder || !existsSync(wanted)) return null;
    const real = realpathSync(wanted);
    if (!isInside(real, realpathSync(folder)) || !statSync(real).isFile()) return null;
    return { path: real, type: PREVIEW_TYPES[extname(real).toLowerCase()] ?? "application/octet-stream", offline: preview.offline === true };
  }

  forChat(chat: string): Preview[] {
    return this.ownedBy({ chat });
  }

  forTask(task: string): Preview[] {
    return this.ownedBy({ task });
  }

  private ownedBy(owner: PreviewOwner): Preview[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .map((id) => this.get(id))
      .filter((p): p is Preview => p !== null && belongsTo(p, owner))
      .sort((a, b) => a.created.localeCompare(b.created));
  }

  private remove(id: string): void {
    rmSync(join(this.dir, id), { recursive: true, force: true });
  }

  removeChat(chat: string): void {
    for (const p of this.forChat(chat)) this.remove(p.id);
  }

  removeTask(task: string): void {
    for (const p of this.forTask(task)) this.remove(p.id);
  }
}

const CHAT_WORDS = {
  place: "chat",
  reading: "read them with web_fetch first, because sources you did not read are marked so.",
  remedy: "Read the pages it rests on with web_fetch and list them",
};
const JOB_WORDS = {
  place: "job",
  reading: "a job cannot open web pages, so they are marked as not read.",
  remedy: "List the pages it rests on",
};

const BROWSER_JOB_WORDS = {
  place: "job",
  reading: "read them with browser_open first, because sources you did not read are marked so.",
  remedy: "Read the pages it rests on with browser_open and list them",
};

/**
 * The show_preview tool. `fetched` is every page the chat has read so far (URL to title), used
 * to mark which of a report's sources were actually read.
 */
export function createPreviewTool(store: PreviewStore, given: string | PreviewOwner, root: () => string, fetched: () => Map<string, string>, onShow: (p: Preview) => void, offline: () => boolean = () => false, hasBrowser = false): Tool {
  const owner = ownerOf(given);
  const words = "task" in owner ? (hasBrowser ? BROWSER_JOB_WORDS : JOB_WORDS) : CHAT_WORDS;
  return {
    spec: {
      name: "show_preview",
      description:
        `Show the owner something you made, in the app's preview pane: a site (an .html file; its folder is shown with it), a document (.md or .html), a report (.md or .html, with its sources) or a design (.svg, an image or .html). Write the file in the working copy first. For a report, list every source you cite as {title, url}; ${words.reading}`,
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: PREVIEW_KINDS },
          title: { type: "string" },
          path: { type: "string", description: "The file in the working copy, such as site/index.html or reports/heat-pumps.md" },
          sources: { type: "array", items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["url"] } },
        },
        required: ["kind", "title", "path"],
      },
    },
    async run(args) {
      const kind = str(args, "kind") as PreviewKind;
      const read = fetched();
      let sources: PreviewSource[] | undefined;
      if (kind === "report") {
        sources = reportSources(args.sources, read);
        if (!sources.length) return fail(`A report needs sources. ${words.remedy}, or show it as a document instead.`);
      }
      try {
        const preview = store.add(owner, root(), { kind, title: str(args, "title", false), path: str(args, "path"), ...(sources ? { sources } : {}), offline: offline() });
        onShow(preview);
        const unread = sources?.filter((s) => !s.read).length ?? 0;
        return ok(`Shown to the owner as a ${kind}: ${preview.title}.${unread ? ` ${unread} of its sources were not read in this ${words.place} and are marked so.` : ""}`);
      } catch (e) {
        if (e instanceof PreviewError) return fail(e.message);
        throw e;
      }
    },
  };
}

/** Added to the chat's instructions when previews are on. */
export const PREVIEW_NOTE =
  "\n\nPreviews: when you make a site, a document, a report or a design for the owner, write it as a file in the working copy (an .html site in its own folder, a .md document or report, an .svg or .html design) and call show_preview so it opens in the owner's preview pane. For research, search, read the pages with web_fetch, then write a markdown report that cites them by number, like [1], and show it as a report with those sources. Never cite a page you did not read.";

const JOB_PREVIEWS =
  "\n\nPreviews: when the job is to make a site, a document, a report or a design, write it as a file in the checkout (an .html site in its own folder, a .md document or report, an .svg or .html design) and call show_preview so the owner sees it on the job's page.";

export const JOB_PREVIEW_NOTE = `${JOB_PREVIEWS} You cannot open web pages here, so never write as if you had read one.`;

export const BROWSER_JOB_PREVIEW_NOTE = `${JOB_PREVIEWS} For a report, read the pages with browser_open and list them as its sources. Never cite a page you did not read.`;
