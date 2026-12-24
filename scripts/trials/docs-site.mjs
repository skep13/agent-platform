import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { buildSite } from "../../apps/web/scripts/build-docs.mjs";
import { ask, check, ROOT, runTrial } from "./trial.mjs";

const SUB_PATH = "/some/folder/";
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };
const LOADED_OR_LINKED = /<(a|link|script|img)\b[^>]*?\s(?:href|src)="([^"]*)"/g;
const OUTSIDE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

function serveFolder(folder) {
  const server = createServer((request, reply) => {
    const path = new URL(request.url, "http://host").pathname;
    const file = join(folder, normalize(path.slice(SUB_PATH.length) || "index.html"));
    const isThere = path.startsWith(SUB_PATH) && file.startsWith(folder) && statSync(file, { throwIfNoEntry: false })?.isFile();
    reply.writeHead(isThere ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    reply.end(isThere ? readFileSync(file) : undefined);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}${SUB_PATH}`, stop: () => server.close() })));
}

await runTrial("The docs site on a static host, under a sub-path", async (trial) => {
  const out = join(trial.temporaryFolder(), "site");
  const { pages } = await trial.step("the site builds", async () => buildSite({ root: ROOT, out }));
  const host = await serveFolder(out);
  trial.onEnd(host.stop);

  const opened = await trial.step(`all ${pages.length} pages open from the host`, async () =>
    Promise.all(pages.map(async ({ file }) => {
      const url = new URL(file, host.url);
      const { status, text } = await ask(url);
      check(status === 200, `${file} answers ${status}`);
      return { file, url, text };
    })),
  );
  const addresses = opened.flatMap(({ file, url, text }) => [...text.matchAll(LOADED_OR_LINKED)].map(([, tag, address]) => ({ file, url, tag, address: address.replaceAll("&amp;", "&") })));
  await trial.step("no page loads anything from elsewhere", async () => {
    const foreign = addresses.find(({ tag, address }) => tag !== "a" && OUTSIDE.test(address));
    check(!foreign, `${foreign?.file} loads ${foreign?.address}`);
  });
  await trial.step("every link and file between the pages opens", async () => {
    const targets = new Map(addresses.filter(({ address }) => !OUTSIDE.test(address)).map(({ file, url, address }) => [new URL(address, url).href.split("#")[0], `${file} names ${address}`]));
    for (const [target, origin] of targets) {
      const { status } = await ask(target);
      check(status === 200, `${origin}, which answers ${status}`);
    }
  });
  await trial.step("the search has an entry for every page", async () => {
    const index = (await ask(new URL("search-index.js", host.url))).text;
    const missing = pages.find(({ file }) => !index.includes(`"href":"${file}`));
    check(!missing, `${missing?.file} is not in the search`);
  });
});
