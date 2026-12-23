import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import nodePath, { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

export const MENU = [
  { title: "Start", pages: ["README.md"] },
  { title: "Using it", pages: ["docs/DESKTOP.md", "docs/PHONE.md", "docs/REMOTE-CODE.md", "docs/ACP.md", "docs/CONNECTORS.md", "docs/SUBSCRIPTIONS.md", "docs/EVALS.md"] },
  { title: "Running it", pages: ["docs/SERVICE.md", "docs/REMOTE.md", "docs/RELEASE-MACOS.md", "docs/DOCS-SITE.md"] },
  { title: "Reference", pages: ["docs/API.md", "docs/PROVIDERS.md"] },
  { title: "Libraries", pages: ["packages/registry/README.md", "packages/router/README.md", "packages/agents/README.md"] },
  { title: "Project", pages: ["docs/ROADMAP.md", "docs/PLAN.md", "docs/NETWORK.md", "docs/ARTY.md"] },
];

export const LEFT_OUT = [
  "docs/APP-DESIGN.md",
  "docs/COLLABORATION.md",
  "docs/DECISIONS.md",
  "docs/DESIGN.md",
  "docs/DEV-SITE.md",
  "docs/HARNESS-FEATURES.md",
  "docs/HOSTING.md",
  "docs/PARTNERS.md",
  "docs/RATIONALE.md",
  "docs/RELEVANT-IDEAS.md",
  "docs/TERMINAL-HARNESS.md",
];

const START_PAGE = "README.md";
const START_LABEL = "Overview";
const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "docs-site");
const OUTSIDE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;
const LEADING_LOGO = /^\s*<p[^>]*>\s*<img[^>]*>\s*<\/p>\s*/;
const CLONE_ADDRESS = /git clone (https:\/\/\S+?)(?:\.git)?\s/;
const HEADING = /^h[1-6]$/;
const BLOCKS = new Set(["p", "li", "td", "th", "tr", "pre", "br", "blockquote"]);
const CONTENTS_FROM = 4;
const PICTURE = /\.(avif|gif|ico|jpe?g|png|svg|webp)$/i;
const SVG = /\.svg$/i;
const SVG_FAULTS = [
  [/<(?:[\w.-]+:)?script(?![\w.-])/i, "it is an SVG with a script"],
  [/<(?:[\w.-]+:)?foreignObject(?![\w.-])|www\.w3\.org\/1999\/xhtml/i, "it is an SVG with a foreignObject or HTML in it"],
  [/(?<![\w.-])on[a-z]+\s*=\s*["']|attributeName\s*=\s*["']\s*on/i, "it is an SVG with an event handler"],
  [/<!ENTITY|<\?xml-stylesheet/i, "it is an SVG with entities or a style sheet of its own"],
  [
    /(?<![\w.-])(?:href|src|srcset|data|action|formaction|poster)\s*=\s*(["'])(?!\s*(?:#|data:image\/(?:png|jpeg|gif|webp)[;,]|\1))|attributeName\s*=\s*["']\s*(?:[\w.-]+:)?href/i,
    "it is an SVG with a link to something outside it",
  ],
  [/url\(\s*(?:["']|&quot;|&apos;)?\s*(?!["'\s&#]|data:image\/(?:png|jpeg|gif|webp)[;,])|@import|image-set\(|\\[0-9a-f]/i, "it is an SVG with a style that loads something outside it"],
];
const CHARACTER_NUMBER = /&#(?:x([0-9a-f]+)|([0-9]+));/gi;
const LAST_CHARACTER = 0x10ffff;

export const slugOf = (text) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");

const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const textOf = (node) => (node.type === "text" || node.type === "raw" ? node.value : (node.children ?? []).map(textOf).join(""));
const oneLine = (text) => text.replace(/\s+/g, " ").trim();

function pageFile(source) {
  if (source === START_PAGE) return "index.html";
  const isLibrary = source.startsWith("packages/");
  const name = isLibrary ? posix.dirname(source).replaceAll("/", "-") : posix.basename(source, ".md");
  return `${name.toLowerCase()}.html`;
}

function indexHeadings(page) {
  return () => (tree) => {
    const used = new Map();
    let section = { id: "", heading: "", level: 1, text: "" };
    page.sections.push(section);
    const unique = (slug) => {
      const seen = used.get(slug) ?? 0;
      used.set(slug, seen + 1);
      return seen ? `${slug}-${seen}` : slug;
    };
    const visit = (node) => {
      if (node.type === "element" && HEADING.test(node.tagName)) {
        const heading = oneLine(textOf(node));
        node.properties.id ??= unique(slugOf(heading));
        page.ids.add(node.properties.id);
        section = { id: node.properties.id, heading, level: Number(node.tagName[1]), text: "" };
        page.sections.push(section);
        return;
      }
      if (node.properties?.id) page.ids.add(node.properties.id);
      if (node.type === "text" || node.type === "raw") section.text += node.value;
      (node.children ?? []).forEach(visit);
      if (BLOCKS.has(node.tagName)) section.text += " ";
    };
    visit(tree);
  };
}

const isHidden = (path) => path.split(/[\\/]/).some((part) => part.startsWith("."));

export function isInFolder(folder, file, { isAbsolute, relative: between, sep } = nodePath) {
  const place = between(folder, file);
  return !isAbsolute(place) && place.split(sep)[0] !== "..";
}

function withCharactersForNumbers(text) {
  return text.replace(CHARACTER_NUMBER, (whole, hex, decimal) => {
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= LAST_CHARACTER ? String.fromCodePoint(code) : whole;
  });
}

function svgFault(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "it is an SVG that is not UTF-8 text";
  }
  if (text.includes("\0") || /<\?xml[^>]*\sencoding\s*=\s*["'](?!utf-8["'])/i.test(text)) return "it is an SVG that is not UTF-8 text";
  const readings = [text, withCharactersForNumbers(text)];
  return SVG_FAULTS.find(([pattern]) => readings.some((reading) => pattern.test(reading)))?.[1];
}

function pictureFault(root, target) {
  const real = realpathSync(join(root, target));
  const place = relative(realpathSync(root), real);
  if (!isInFolder(realpathSync(root), real)) return "it leads outside the repository";
  if (isHidden(target) || isHidden(place)) return "it is hidden or in a hidden folder";
  if (!PICTURE.test(target) || !PICTURE.test(place) || !statSync(real).isFile()) return "it is not a picture file";
  return SVG.test(target) || SVG.test(place) ? svgFault(readFileSync(real)) : undefined;
}

function linker({ root, page, pages, repoAddress, problems, links, copies }) {
  return (url, key) => {
    if (defaultUrlTransform(url) === "") return "";
    if (OUTSIDE.test(url)) return url;
    const [path, fragment] = url.split("#", 2);
    const hash = fragment ? `#${fragment}` : "";
    const target = path ? posix.normalize(posix.join(posix.dirname(page.source), decodeURI(path))).replace(/\/$/, "") : page.source;
    const linked = pages.get(target);
    if (linked && key === "href") {
      if (fragment) links.push({ from: page.source, url, to: linked, fragment: decodeURIComponent(fragment) });
      return path ? `${linked.file}${hash}` : hash;
    }
    const full = join(root, target);
    if (target.startsWith("..") || !existsSync(full)) {
      problems.push(`${page.source}: broken link ${url}`);
      return url;
    }
    if (key === "src") {
      const fault = pictureFault(root, target);
      if (fault) problems.push(`${page.source}: cannot copy picture ${url}: ${fault}`);
      else copies.add(target);
      return `files/${target}`;
    }
    if (!repoAddress) {
      problems.push(`${page.source}: ${url} is not a page and the README names no repository to link it to`);
      return url;
    }
    return `${repoAddress}/${statSync(full).isDirectory() ? "tree" : "blob"}/main/${target}${hash}`;
  };
}

const components = {
  img: ({ src, alt }) => (OUTSIDE.test(src ?? "") ? createElement("a", { href: src }, alt || src) : createElement("img", { src, alt: alt ?? "" })),
  table: ({ node, ...props }) => createElement("div", { className: "table", tabIndex: 0 }, createElement("table", props)),
  pre: ({ node, ...props }) => createElement("pre", { ...props, tabIndex: 0 }),
};

function render(page, context) {
  const source = readFileSync(join(context.root, page.source), "utf8").replace(/\r\n/g, "\n");
  return renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm], rehypePlugins: [indexHeadings(page)], urlTransform: linker({ ...context, page }), components }, source.replace(LEADING_LOGO, "")),
  );
}

function menuHtml(menu, pages, current) {
  return menu
    .map(({ title, pages: sources }) => {
      const items = sources.map((source) => {
        const page = pages.get(source);
        const here = page === current ? ' aria-current="page"' : "";
        return `<li><a href="${page.file}"${here}>${escapeHtml(page.label)}</a></li>`;
      });
      return `<p>${escapeHtml(title)}</p><ul>${items.join("")}</ul>`;
    })
    .join("");
}

function contentsHtml(page) {
  const headings = page.sections.filter(({ level, id }) => level === 2 && id);
  if (headings.length < CONTENTS_FROM) return "";
  return `<details class="contents"><summary>On this page</summary><ul>${headings.map(({ id, heading }) => `<li><a href="#${escapeHtml(id)}">${escapeHtml(heading)}</a></li>`).join("")}</ul></details>`;
}

const pageHtml = ({ siteName, menu, pages, page }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(page.label)} · ${escapeHtml(siteName)}</title>
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="site.css">
</head>
<body>
<a class="skip" href="#content">Skip to the page</a>
<header>
<a class="home" href="index.html">${escapeHtml(siteName)}</a>
<div class="search" role="search" hidden><input id="search" type="search" placeholder="Search (press /)" aria-label="Search the docs" aria-controls="results" autocomplete="off"></div>
<button id="menu-button" type="button" aria-controls="menu" aria-expanded="false" hidden>Menu</button>
<p id="search-status" class="quiet" role="status"></p>
<ol id="results" aria-label="Search results" hidden></ol>
</header>
<div class="columns">
<nav id="menu" aria-label="Pages">${menuHtml(menu, pages, page)}</nav>
<main id="content" tabindex="-1">${contentsHtml(page)}<article>${page.html}</article></main>
</div>
<script src="search-index.js" defer></script>
<script src="search.js" defer></script>
<script src="site.js" defer></script>
</body>
</html>
`;

function searchIndex(pages) {
  const entries = [...pages.values()].flatMap((page) =>
    page.sections
      .filter(({ heading, text }) => heading || text.trim())
      .map(({ id, heading, text }) => ({ page: page.label, heading, href: id ? `${page.file}#${id}` : page.file, text: oneLine(text) })),
  );
  return `globalThis.SEARCH_INDEX = ${JSON.stringify(entries)};\n`;
}

function libraryReadmes(root) {
  const packages = join(root, "packages");
  if (!existsSync(packages)) return [];
  return readdirSync(packages).map((name) => `packages/${name}/README.md`).filter((source) => existsSync(join(root, source)));
}

function checkPageList(root, listed, leftOut) {
  const docs = readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`);
  const unplaced = [START_PAGE, ...docs, ...libraryReadmes(root)].filter((source) => !listed.includes(source) && !leftOut.includes(source));
  const missing = listed.filter((source) => !existsSync(join(root, source)));
  const problems = [
    ...unplaced.map((source) => `${source} is in neither the menu nor the left-out list`),
    ...missing.map((source) => `${source} is in the menu but is missing`),
  ];
  if (problems.length) throw new Error(problems.join("\n"));
}

export function buildSite({ root, out, menu = MENU, leftOut = LEFT_OUT }) {
  const listed = menu.flatMap(({ pages }) => pages);
  checkPageList(root, listed, leftOut);
  const readme = readFileSync(join(root, START_PAGE), "utf8");
  const pages = new Map(listed.map((source) => [source, { source, file: pageFile(source), sections: [], ids: new Set() }]));
  const context = { root, pages, repoAddress: CLONE_ADDRESS.exec(readme)?.[1], problems: [], links: [], copies: new Set() };
  for (const page of pages.values()) {
    page.html = render(page, context);
    page.title = page.sections.find(({ level, heading }) => level === 1 && heading)?.heading ?? posix.basename(page.source, ".md");
    page.label = page.source === START_PAGE ? START_LABEL : page.title;
  }
  for (const { from, url, to, fragment } of context.links) if (!to.ids.has(fragment)) context.problems.push(`${from}: no heading for ${url}`);
  if (context.problems.length) throw new Error(context.problems.join("\n"));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const siteName = pages.get(START_PAGE).title;
  for (const page of pages.values()) writeFileSync(join(out, page.file), pageHtml({ siteName, menu, pages, page }));
  for (const asset of readdirSync(ASSETS)) copyFileSync(join(ASSETS, asset), join(out, asset));
  copyFileSync(join(root, "brand/tokens.css"), join(out, "tokens.css"));
  copyFileSync(join(root, "brand/oriel.svg"), join(out, "icon.svg"));
  for (const target of context.copies) {
    const to = join(out, "files", target);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(root, target), to);
  }
  writeFileSync(join(out, "search-index.js"), searchIndex(pages));
  return { pages: [...pages.values()].map(({ source, file }) => ({ source, file })), leftOut };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const out = join(root, "docs-site");
  try {
    const { pages, leftOut } = buildSite({ root, out });
    console.log(`Built ${pages.length} pages in ${out}. Open ${join(out, "index.html")}.`);
    console.log(`Left out: ${leftOut.join(", ")}`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
