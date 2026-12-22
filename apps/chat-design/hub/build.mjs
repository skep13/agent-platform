// Builds what the hub's pages share: the stylesheet (Tailwind), and the bar and footer in each public page.
//   node hub/build.mjs           write them into network/static
//   node hub/build.mjs --check   fail if network/static is out of date, or the colours differ from the websites'
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";

const here = dirname(fileURLToPath(import.meta.url));
const pagesDir = resolve(here, "../../../network/static");
const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const links = [["/#how", "How it works"], ["/tools", "Tools"], ["/desktop", "Desktop"], ["/board", "Board"], ["/privacy", "Privacy"]];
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

const source = join(here, "annex.css");
const tailwind = await compile(read(source), { base: here, from: source, onDependency() {} });
const scanner = new Scanner({ sources: tailwind.sources });
const css = optimize(tailwind.build(scanner.scan()), { minify: true }).code.trim();
out.set("annex.css", `/* Built from apps/chat-design/hub/annex.css. Don't edit this file: see that one. */\n${css}\n`);

if (!process.argv.includes("--check")) {
  for (const [file, text] of out) writeFileSync(join(pagesDir, file), text);
  console.log(`wrote ${[...out.keys()].join(", ")}`);
} else {
  const problems = [...out].filter(([file, text]) => read(join(pagesDir, file)) !== text)
    .map(([file]) => `network/static/${file} is out of date: run npm run build:hub -w @agent-platform/chat-design`);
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
