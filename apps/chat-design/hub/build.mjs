// Builds what the hub's pages share: the stylesheet (Tailwind), and the bar and footer in each public page.
//   node hub/build.mjs           write them into network/static
//   node hub/build.mjs --check   fail if network/static is out of date, or the colours differ from the websites'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const pagesDir = resolve(here, "../../../network/static");
const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const links = [["/#how", "How it works"], ["/tools", "Tools"], ["/desktop", "Desktop"], ["/board", "Board"], ["/help", "Help"]];
const out = new Map();

const top = read(join(here, "top.html")).trim();
const bottom = read(join(here, "bottom.html")).trim();
for (const file of readdirSync(pagesDir).filter((f) => f.endsWith(".html"))) {
  const page = read(join(pagesDir, file));
  if (!page.includes("<!-- top -->")) continue;
  const address = `/${file.replace(".html", "")}`;
  const menu = links.map(([to, name]) => `<a class="no-underline transition hover:text-fg ${to === address ? "text-fg" : "text-muted"}" href="${to}"${to === address ? ' aria-current="page"' : ""}>${name}</a>`).join("");
  const between = (text, name, html) => {
    const [before, rest] = text.split(`<!-- ${name} -->`);
    const after = rest?.split(`<!-- /${name} -->`)[1];
    if (after === undefined) throw new Error(`${file}: <!-- ${name} --> … <!-- /${name} --> not found`);
    return `${before}<!-- ${name} -->\n${html}\n<!-- /${name} -->${after}`;
  };
  out.set(file, between(between(page, "top", top.replaceAll("{{links}}", menu)), "bottom", bottom));
}

// The guide: in the help page, and inside core, so every kind of Oriel install carries it.
const core = resolve(here, "../../../packages/core/src");
const guide = read(resolve(here, "../../../guide/guide.md"));
const finder = ts.transpileModule(read(join(core, "guide.ts")), { compilerOptions: { target: "ES2022", module: "ESNext", removeComments: true } }).outputText.replaceAll("export ", "").trim();
const entries = new Function(`${finder}; return parseGuide;`)()(guide);
const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const inline = (s) => esc(s).split(/(`[^`]+`)/).map((part) => part.startsWith("`") ? `<code>${part.slice(1, -1)}</code>`
  : part.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, (_, text, to) => `<a href="${to.replace("https://network.roomofais.xyz", "")}">${text}</a>`)).join("");
const block = (b) => b.startsWith("```") ? `<pre class="code" tabindex="0">${esc(b.replace(/^```\n|\n```$/g, ""))}</pre>`
  : /^(- |1\. )/.test(b) ? `<${b[0] === "-" ? "ul" : "ol"}>${b.split("\n").map((l) => `<li>${inline(l.replace(/^(- |\d+\. )/, ""))}</li>`).join("")}</${b[0] === "-" ? "ul" : "ol"}>`
  : `<p>${inline(b.replaceAll("\n", " "))}</p>`;
const blocks = (body) => (body.match(/```[\s\S]*?```|(?:(?!\n\n)[\s\S])+/g) ?? []).map((b) => b.trim()).filter(Boolean).map(block).join("");
const topics = [...new Set(entries.map((e) => e.topic))].map((name) => ({ name, id: `t-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, entries: entries.filter((e) => e.topic === name) }));
const pane = (text, open, close, html) => {
  const [a, rest] = text.split(open);
  const b = rest?.split(close)[1];
  if (b === undefined) throw new Error(`help.html: ${open} not found`);
  return `${a}${open}\n${html}\n${close}${b}`;
};
out.set("help.html", pane(pane(out.get("help.html"), "<!-- guide -->", "<!-- /guide -->", [
  `<nav aria-label="Topics" class="self-start lg:sticky lg:top-24"><ul class="flex flex-wrap gap-x-5 gap-y-2 text-ui lg:block lg:space-y-2.5">${topics.map((t) => `<li><a class="text-muted no-underline transition hover:text-fg" href="#${t.id}">${esc(t.name)}</a></li>`).join("")}</ul></nav>`,
  `<div id="guide" class="min-w-0 max-w-3xl space-y-12">`,
  ...topics.map((t) => `<section><h2 id="${t.id}" class="mb-4 scroll-mt-24 font-head text-2xl font-semibold tracking-tight">${esc(t.name)}</h2>\n<div class="rows">${t.entries.map((e) => `<details class="ask" id="${e.id}" data-also="${esc(e.also)}"><summary>${esc(e.title)}</summary><div class="prose">${blocks(e.body)}</div></details>`).join("\n")}</div></section>`),
  "</div>",
].join("\n")), "/* find */", "/* /find */", finder.slice(finder.indexOf("function findAnswers"))));
const guideText = `// Built from guide/guide.md by \`npm run build:hub -w @agent-platform/chat-design\`. Edit that file, not this one.\nexport const GUIDE = ${JSON.stringify(guide)};\n`;

// The stylesheet holds the classes the pages use, so the pages are written before they are scanned.
if (!process.argv.includes("--check")) for (const [file, text] of out) writeFileSync(join(pagesDir, file), text);

const source = join(here, "annex.css");
const tailwind = await compile(read(source), { base: here, from: source, onDependency() {} });
const scanner = new Scanner({ sources: tailwind.sources });
const css = optimize(tailwind.build(scanner.scan()), { minify: true }).code.trim().replace(/url\("?(flakes-(?:far-)?(?:dark|light)\.svg)"?\)/g, "url(/snow/$1)");
if (css.split("url(/snow/").length !== 5) throw new Error("annex.css: the four snow pictures are not all there");
out.set("annex.css", `/* Built from apps/chat-design/hub/annex.css. Don't edit this file: see that one. */\n${css}\n`);

const snow = resolve(here, "../../../brand/snow");
out.set("snow.js", read(join(snow, "snow.js")));
out.set("choices.js", read(resolve(here, "../../../brand/choices/choices.js")));
out.set("ask.js", read(resolve(here, "../../../brand/ask/ask.js")));
for (const file of readdirSync(snow).filter((f) => f.endsWith(".svg"))) out.set(`snow/${file}`, read(join(snow, file)));

if (!process.argv.includes("--check")) {
  mkdirSync(join(pagesDir, "snow"), { recursive: true });
  for (const [file, text] of out) writeFileSync(join(pagesDir, file), text);
  writeFileSync(join(core, "guide-text.ts"), guideText);
  console.log(`wrote ${[...out.keys()].join(", ")}`);
} else {
  const same = (file, text) => { try { return read(join(pagesDir, file)) === text; } catch { return false; } };
  const problems = [...out].filter(([file, text]) => !same(file, text))
    .map(([file]) => `network/static/${file} is out of date: run npm run build:hub -w @agent-platform/chat-design`);
  if (read(join(core, "guide-text.ts")) !== guideText) problems.push("packages/core/src/guide-text.ts is out of date: run npm run build:hub -w @agent-platform/chat-design");
  const tokens = read(resolve(here, "../../../brand/tokens.css"));
  const theme = read(resolve(here, "../src/theme.ts"));
  const [dark, light] = tokens.split("@media");
  for (const [id, block] of [["terminal", dark], ["paper", light]]) {
    const line = theme.split("\n").find((l) => l.includes(`{ id: "${id}"`)) ?? "";
    for (const name of ["bg", "panel", "raised", "line", "text", "muted"]) {
      const site = new RegExp(`\\b${name}: "(#[0-9a-f]+)"`).exec(line)?.[1];
      const shared = new RegExp(`--${name}: (#[0-9a-f]+)`).exec(block)?.[1];
      if (!site || site !== shared) problems.push(`${id} ${name}: ${site} on the websites, ${shared} in brand/tokens.css`);
    }
  }
  const teal = theme.split("\n").find((l) => l.includes('{ id: "teal"')) ?? "";
  for (const [ours, theirs] of [["accent-base", "base"], ["accent-strong", "strong"], ["accent-text", "text"], ["accent-ink", "ink"]]) {
    const site = new RegExp(`\\b${theirs}: "(#[0-9a-f]+)"`).exec(teal)?.[1];
    if (!site || !dark.includes(`--${ours}: ${site}`)) problems.push(`teal ${theirs}: ${site} on the websites, not in brand/tokens.css`);
  }
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  console.log("the hub's pages and colours are up to date");
}
