import { createHash } from "node:crypto";
import type { SharedCopy, SharedSource } from "./shares.js";

const STYLE = `:root{color-scheme:light dark;font-family:system-ui,sans-serif;line-height:1.5}
body{margin:0;display:flex;flex-direction:column;min-height:100vh}
header,main,footer{box-sizing:border-box;width:100%;max-width:60rem;margin:0 auto;padding:1rem}
h1{font-size:1.25rem;margin:0;overflow-wrap:anywhere}
p{margin:.25rem 0}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
main{flex:1}
main.page{max-width:none;padding:0;display:flex}
iframe{flex:1;border:0;min-height:80vh;background:#fff}
img{max-width:100%}
footer{font-size:.85rem;opacity:.75}`;

const KIND_WORDS: Record<SharedCopy["kind"], string> = { task: "Finished task", site: "Site", document: "Document", report: "Report", design: "Design" };
const STYLE_HASH = `'sha256-${createHash("sha256").update(STYLE).digest("base64")}'`;

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const policy = (styles: string): string =>
  ["default-src 'none'", "img-src data:", "font-src data:", `style-src ${styles}`, "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "sandbox"].join("; ");

const headersWith = (styles: string): Record<string, string> => ({
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": policy(styles),
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
});

export interface SharePage {
  html: string;
  headers: Record<string, string>;
}

function page(title: string, content: string, styles = STYLE_HASH): SharePage {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body>${content}</body></html>
`;
  return { html, headers: headersWith(styles) };
}

function sourceList(sources: SharedSource[]): string {
  const items = sources.map((s) => `<li>${escapeHtml(s.title)}${s.address ? ` (${escapeHtml(s.address)})` : ""}${s.read ? "" : ", not read"}</li>`);
  return `<h2>Sources</h2><ol>${items.join("")}</ol>`;
}

function mainPart({ body, title, sources }: SharedCopy): string {
  const list = sources?.length ? sourceList(sources) : "";
  if ("html" in body) return `<main class="page"><iframe sandbox="" referrerpolicy="no-referrer" title="${escapeHtml(title)}" srcdoc="${escapeHtml(body.html)}"></iframe></main>${list && `<main>${list}</main>`}`;
  const content = "text" in body ? `<div class="text">${escapeHtml(body.text)}</div>` : `<img src="${escapeHtml(body.image)}" alt="${escapeHtml(title)}">`;
  return `<main>${content}${list}</main>`;
}

export function sharedPage(copy: SharedCopy, expires: string): SharePage {
  const day = (iso: string) => iso.slice(0, 10);
  const content = `<header><h1>${escapeHtml(copy.title)}</h1><p>${KIND_WORDS[copy.kind]}, ${day(copy.made)}</p></header>${mainPart(copy)}<footer>A read-only copy, shared by its owner. This link ends on ${day(expires)}.</footer>`;
  return "html" in copy.body ? page(copy.title, content, "'unsafe-inline'") : page(copy.title, content);
}

export const closedPage: SharePage = page("Nothing here", "<main><h1>Nothing here</h1><p>This link is wrong, has ended or was revoked.</p></main>");
export const busyPage: SharePage = page("Too many tries", "<main><h1>Too many tries</h1><p>Wait a minute, then open the link again.</p></main>");
