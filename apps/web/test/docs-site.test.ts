import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { buildSite, isInFolder, LEFT_OUT, slugOf } from "../scripts/build-docs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const made: string[] = [];
const tmp = () => made[made.push(mkdtempSync(join(tmpdir(), "docs-site-"))) - 1]!;
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const OUTSIDE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;
const TAG = /<(a|script|img|link|iframe|source|video|audio|embed|object|form)\b([^>]*)>/g;
const ADDRESS = /\s(?:href|src|srcset|data|action|poster)="([^"]*)"/g;

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const addresses = (html: string) => [...html.matchAll(TAG)].flatMap(([, tag, attributes]) => [...attributes!.matchAll(ADDRESS)].map(([, address]) => ({ tag: tag!, address: address!.replaceAll("&amp;", "&") })));
const idsIn = (html: string) => new Set([...html.matchAll(/\sid="([^"]*)"/g)].map(([, id]) => id));

function faults(dir: string): string[] {
  const found: string[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".html"))) {
    for (const { tag, address } of addresses(read(dir, file))) {
      if (OUTSIDE.test(address)) {
        if (tag !== "a") found.push(`${file} loads ${address}`);
        continue;
      }
      const [path, fragment] = address.split("#");
      const target = path || file;
      if (!existsSync(join(dir, target))) found.push(`${file}: no file ${address}`);
      else if (fragment && !idsIn(read(dir, target)).has(decodeURIComponent(fragment))) found.push(`${file}: no heading ${address}`);
    }
  }
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".css"))) if (/url\(|@import/.test(read(dir, file))) found.push(`${file} loads something`);
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".js") && name !== "search-index.js")) if (/https?:|fetch\(|XMLHttpRequest|import\(|sendBeacon/.test(read(dir, file))) found.push(`${file} reaches out`);
  return found;
}

const README = "# Project\n\n[Guide](docs/GUIDE.md#set-up) and\n\n```sh\ngit clone https://git.example/owner/project.git\n```\n";
const MENU = [{ title: "Start", pages: ["README.md", "docs/GUIDE.md"] }];

function fixture(files: Record<string, string> = {}) {
  const from = join(tmp(), "repository");
  const all = { "README.md": README, "docs/GUIDE.md": "# Guide\n\n## Set up\n", "brand/tokens.css": ":root {}", "brand/oriel.svg": "<svg/>", ...files };
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(dirname(join(from, name)), { recursive: true });
    writeFileSync(join(from, name), content);
  }
  const out = join(tmp(), "site");
  return { from, out, build: (leftOut: string[] = []) => buildSite({ root: from, out, menu: MENU, leftOut }) };
}

describe("the docs site of this repository", () => {
  const out = join(tmp(), "site");
  const built = buildSite({ root, out });

  it("has a page for the README, every library's README and every file in docs that is not left out", () => {
    const docs = readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`);
    const libraries = readdirSync(join(root, "packages")).map((name) => `packages/${name}/README.md`).filter((source) => existsSync(join(root, source)));
    expect(libraries).toEqual(expect.arrayContaining(["packages/agents/README.md", "packages/registry/README.md", "packages/router/README.md"]));
    expect(built.pages.map(({ source }) => source).sort()).toEqual(["README.md", ...libraries, ...docs.filter((source) => !LEFT_OUT.includes(source))].sort());
    expect(new Set(built.pages.map(({ file }) => file)).size).toBe(built.pages.length);
    for (const { file } of built.pages) expect(existsSync(join(out, file)), file).toBe(true);
    expect(built.pages[0]).toEqual({ source: "README.md", file: "index.html" });
  });

  it("opens a library's README on the site from the overview", () => {
    expect(read(out, "index.html")).toContain('<a href="packages-registry.html">README</a>');
    expect(read(out, "packages-registry.html")).toContain("<title>@agent-platform/registry · ");
  });

  it("has no broken link and loads nothing from outside", () => {
    expect(faults(out)).toEqual([]);
  });

  it("orders the menu from start to project and marks the open page", () => {
    const html = read(out, "api.html");
    expect([...html.matchAll(/<p>([^<]*)<\/p><ul>/g)].map(([, title]) => title)).toEqual(["Start", "Using it", "Running it", "Reference", "Libraries", "Project"]);
    expect(html).toContain('<a href="api.html" aria-current="page">');
  });

  it("finds words with its own index, without a server", () => {
    const context: Record<string, any> = {};
    runInNewContext(read(out, "search-index.js"), context);
    runInNewContext(read(out, "search.js"), context);
    const found = context.findInDocs(context.SEARCH_INDEX, "SHARE links");
    expect(found.slice(0, 2).map(({ href }: { href: string }) => href)).toContain("api.html#share-links");
    expect(context.findInDocs(context.SEARCH_INDEX, "  ")).toEqual([]);
    expect(context.findInDocs(context.SEARCH_INDEX, "zzqxj")).toEqual([]);
  });
});

describe("building the docs site", () => {
  it("stops on a link to a file or a heading that is not there", () => {
    expect(() => fixture({ "docs/GUIDE.md": "# Guide\n\n## Set up\n\n[gone](GONE.md)" }).build()).toThrow("docs/GUIDE.md: broken link GONE.md");
    expect(() => fixture({ "docs/GUIDE.md": "# Guide\n" }).build()).toThrow("README.md: no heading for docs/GUIDE.md#set-up");
    expect(() => fixture({ "docs/GUIDE.md": "# Guide\n\n## Set up\n\n[up](#nowhere)" }).build()).toThrow("no heading for #nowhere");
  });

  it("stops on a page that is missing or in no list", () => {
    expect(() => fixture({ "docs/NEW.md": "# New\n" }).build()).toThrow("docs/NEW.md is in neither the menu nor the left-out list");
    expect(() => fixture({ "packages/new/README.md": "# New\n" }).build()).toThrow("packages/new/README.md is in neither the menu nor the left-out list");
    expect(() => buildSite({ root, out: join(tmp(), "site"), menu: [{ title: "Start", pages: ["README.md", "docs/GONE.md"] }], leftOut: [] })).toThrow("docs/GONE.md is in the menu but is missing");
  });

  it("shows raw HTML as text and keeps outside pictures and script links from loading or running", () => {
    const hostile = '# Guide\n\n## Set up\n\n<script src="https://bad.example/a.js"></script>\n\ntext <img src="https://bad.example/b.png" onerror="x()"> more\n\n![pic](https://bad.example/c.png)\n\n[run](javascript:alert(1))\n';
    const { out, build } = fixture({ "docs/GUIDE.md": hostile });
    build();
    const html = read(out, "guide.html");
    expect(html).toContain("&lt;script src=&quot;https://bad.example/a.js&quot;&gt;");
    expect(html).toContain("&lt;img src=");
    expect(html).toContain('<a href="https://bad.example/c.png">pic</a>');
    expect(html).not.toContain("javascript:");
    expect(faults(out)).toEqual([]);
  });

  it("links what it leaves out, and other files, to the repository, and copies local pictures", () => {
    const { out, build } = fixture({ "docs/GUIDE.md": "# Guide\n\n## Set up\n\n[plan](PLAN.md#a) [code](../brand) ![logo](../brand/oriel.svg)", "docs/PLAN.md": "# Plan\n" });
    build(["docs/PLAN.md"]);
    const html = read(out, "guide.html");
    expect(html).toContain('href="https://git.example/owner/project/blob/main/docs/PLAN.md#a"');
    expect(html).toContain('href="https://git.example/owner/project/tree/main/brand"');
    expect(html).toContain('src="files/brand/oriel.svg"');
    expect(faults(out)).toEqual([]);
  });

  const HIDDEN = "it is hidden or in a hidden folder";
  const NO_PICTURE = "it is not a picture file";
  const OUTSIDE_REPOSITORY = "it leads outside the repository";
  const picturePage = (target: string) => ({ "docs/GUIDE.md": `# Guide\n\n## Set up\n\n![a](${target})` });

  it("stops on a link that leads out of the repository, even to a file that is there", () => {
    const { from, build } = fixture({ "docs/GUIDE.md": "# Guide\n\n## Set up\n\n[out](../../outside.md)" });
    const outside = join(dirname(from), "outside.md");
    writeFileSync(outside, "# Outside\n");
    expect(build).toThrow("docs/GUIDE.md: broken link ../../outside.md");
  });

  it("stops on a picture that is hidden or is not a picture, and copies nothing", () => {
    const cases = [
      ["../.env", ".env", HIDDEN],
      ["../.private/a.png", ".private/a.png", HIDDEN],
      ["../notes.txt", "notes.txt", NO_PICTURE],
      ["GUIDE.md", "docs/GUIDE.md", NO_PICTURE],
      ["../a.png.txt", "a.png.txt", NO_PICTURE],
    ] as const;
    for (const [target, name, reason] of cases) {
      const { out, build } = fixture({ [name]: "SECRET=1", ...picturePage(target) });
      expect(build, target).toThrow(`docs/GUIDE.md: cannot copy picture ${target}: ${reason}`);
      expect(existsSync(out), target).toBe(false);
    }
    const { from, build } = fixture(picturePage("../folder.png"));
    mkdirSync(join(from, "folder.png"));
    expect(build).toThrow("docs/GUIDE.md: cannot copy picture ../folder.png: it is not a picture file");
  });

  it.skipIf(process.platform === "win32")("stops on a linked picture whose real file is outside, hidden or not a picture", () => {
    const elsewhere = tmp();
    writeFileSync(join(elsewhere, "real.png"), "outside");
    const cases = [
      [join(elsewhere, "real.png"), "../a.png", OUTSIDE_REPOSITORY],
      ["../.env", "../brand/a.png", HIDDEN],
      ["notes.txt", "../a.png", NO_PICTURE],
      ["brand/oriel.svg", "../.shown.svg", HIDDEN],
      ["brand/oriel.svg", "../notes.md", NO_PICTURE],
      [elsewhere, "../shots/real.png", OUTSIDE_REPOSITORY],
    ] as const;
    for (const [real, target, reason] of cases) {
      const { from, out, build } = fixture({ ".env": "SECRET=1", "notes.txt": "notes", ...picturePage(target) });
      symlinkSync(real, join(from, target.startsWith("../shots/") ? "shots" : target.slice(3)));
      expect(build, real).toThrow(`docs/GUIDE.md: cannot copy picture ${target}: ${reason}`);
      expect(existsSync(out), real).toBe(false);
    }
  });

  it.skipIf(process.platform === "win32")("takes a backslash for the end of a folder's name, so that a hidden one is seen", () => {
    const { build } = fixture({ "shots\\.private\\a.png": "SECRET=1", ...picturePage("../shots%5C.private%5Ca.png") });
    expect(build).toThrow(`: ${HIDDEN}`);
  });

  it("knows a file on another drive is outside", () => {
    expect(isInFolder("C:\\repository", "D:\\a.png", win32)).toBe(false);
    expect(isInFolder("C:\\repository", "C:\\a.png", win32)).toBe(false);
    expect(isInFolder("C:\\repository", "C:\\repository\\..a.png", win32)).toBe(true);
    expect(isInFolder("/repository", "/repository-2/a.png", posix)).toBe(false);
  });

  const svg = (inside: string, attributes = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attributes}>${inside}</svg>`;
  const SCRIPT = "a script";
  const HANDLER = "an event handler";
  const HTML = "a foreignObject or HTML in it";
  const LINK = "a link to something outside it";
  const STYLE = "a style that loads something outside it";
  const OWN_RULES = "entities or a style sheet of its own";

  it.each([
    [svg("<script>x()</script>"), SCRIPT],
    [svg('<s:script xmlns:s="http://www.w3.org/2000/svg"/>'), SCRIPT],
    [svg("", ' onload="x()"'), HANDLER],
    [svg("<rect\nonclick = 'x()'/>"), HANDLER],
    [svg('<set attributeName="onclick" to="x()"/>'), HANDLER],
    [svg("<foreignObject/>"), HTML],
    [svg('<h:p xmlns:h="http://www.w3.org/1999/xhtml"/>'), HTML],
    [svg('<h:p xmlns:h="http://www.w3.org/1999/&#120;html"/>'), HTML],
    [svg('<a href="https://bad.example"/>'), LINK],
    [svg('<a xlink:href="javascript:x()"/>'), LINK],
    [svg('<a href="&#x6a;avascript:x()"/>'), LINK],
    [svg('<image href="//bad.example/a.png"/>'), LINK],
    [svg('<image href="other.png"/>'), LINK],
    [svg('<image href="data:image/svg+xml,x"/>'), LINK],
    [svg('<set attributeName="xlink:href" to="https://bad.example"/>'), LINK],
    [svg('<rect fill="url(https://bad.example/a#b)"/>'), STYLE],
    [svg('<rect style="fill:&#117;rl(\'https://bad.example/a\')"/>'), STYLE],
    [svg("<style>@import 'https://bad.example/a.css';</style>"), STYLE],
    [svg("<style>a{fill:\\75rl(https://bad.example)}</style>"), STYLE],
    [svg('<style>a{fill:image-set("https://bad.example/a.png" 1x)}</style>'), STYLE],
    [`<!DOCTYPE svg [<!ENTITY x "y">]>${svg("&x;")}`, OWN_RULES],
    [`<?xml-stylesheet href="#a"?>${svg("")}`, OWN_RULES],
  ])("stops on an SVG that could run or load something: %s", (picture, reason) => {
    const { out, build } = fixture({ "a.SVG": picture, ...picturePage("../a.SVG") });
    expect(build).toThrow(`docs/GUIDE.md: cannot copy picture ../a.SVG: it is an SVG with ${reason}`);
    expect(existsSync(out)).toBe(false);
  });

  it("stops on an SVG it cannot read as UTF-8 text", () => {
    const { from, build } = fixture({ "a.svg": "", ...picturePage("../a.svg") });
    const texts = [Buffer.from(svg("<script/>"), "utf16le"), Buffer.from([0xff, 0xfe]), Buffer.from(`<?xml version="1.0" encoding="ISO-2022-JP"?>${svg("")}`)];
    for (const text of texts) {
      writeFileSync(join(from, "a.svg"), text);
      expect(build).toThrow("cannot copy picture ../a.svg: it is an SVG that is not UTF-8 text");
    }
  });

  it("copies an SVG that only points inside itself or holds a picture", () => {
    const picture = `<?xml version="1.0" encoding="UTF-8"?>${svg('<style>a{fill:url("#g")}</style><use xlink:href="#a"/><rect fill="url(#g)" font-size="1"/><image href="data:image/png;base64,AA=="/><text>go on = script</text>')}`;
    const { out, build } = fixture({ "a.svg": picture, ...picturePage("../a.svg") });
    build();
    expect(read(out, "files/a.svg")).toBe(picture);
  });

  it.skipIf(process.platform === "win32")("copies a picture linked to another picture of the repository, from a repository that is itself linked", () => {
    const { from } = fixture({ "brand/real.PNG": "picture", ...picturePage("../a.png") });
    symlinkSync("brand/real.PNG", join(from, "a.png"));
    const linkedRoot = join(tmp(), "linked");
    symlinkSync(from, linkedRoot);
    const out = join(tmp(), "site");
    buildSite({ root: linkedRoot, out, menu: MENU, leftOut: [] });
    expect(read(out, "files/a.png")).toBe("picture");
  });

  it("names headings the way the repository host does, so links written for it work", () => {
    expect(slugOf("Own account: annex install --system")).toBe("own-account-annex-install---system");
    const { out, build } = fixture({ "docs/GUIDE.md": "# Guide\n\n## Set up\n\n## Set up\n\n[second](#set-up-1)" });
    build();
    expect(read(out, "guide.html")).toContain('<h2 id="set-up-1">');
  });
});
