import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { BrowserError, findChrome } from "../src/browser.js";
import { holdsStored, type PageSnapshot } from "../src/job-browser-picture.js";
import { PipeReader } from "../src/job-browser-pipe.js";
import { SecretMask } from "../src/secret-mask.js";
import { closeWorlds, page, removeProfiles, TIMEOUT_MS, world, type Pages } from "./job-browser-world.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HALVES = [VALUE.slice(0, 10), VALUE.slice(10)] as const;
const PAST_THE_OLD_LIMIT = 2_100_000;
const SLICE_CHARS = 256 * 1024;
const SLOW_SLICE_MS = 20;
const REFUSED = "cannot be hidden in a picture";
const mask = new SecretMask();
mask.add({ name: "shop-api", value: VALUE });
const hidesStored = () => mask.hide;

afterEach(closeWorlds);
afterAll(removeProfiles);

describe("looking for a stored value in what a page shows", () => {
  const snapshotOf = (...texts: string[]): PageSnapshot => ({ strings: texts, documents: [{ nodes: { nodeType: texts.map(() => 3), nodeValue: texts.map((_, i) => i) }, layout: { text: [] } }] });
  const goOn = () => undefined;

  it("finds it at every place around the edge of a slice, and in pieces that stand side by side", async () => {
    for (const before of [SLICE_CHARS - VALUE.length - 1, SLICE_CHARS - 10, SLICE_CHARS, SLICE_CHARS + 1]) expect(await holdsStored(snapshotOf(`${"x".repeat(before)}${VALUE}`), mask.hide, goOn), String(before)).toBe(true);
    expect(await holdsStored(snapshotOf(...HALVES), mask.hide, goOn)).toBe(true);
    expect(await holdsStored(snapshotOf("nothing", "of it"), mask.hide, goOn)).toBe(false);
  });

  it("finds it in pieces that stand side by side only in what is laid out, as what styles write does", async () => {
    const onlyLaidOut: PageSnapshot = { strings: [HALVES[1], "between", HALVES[0]], documents: [{ nodes: {}, layout: { text: [2, 0] } }] };
    expect(await holdsStored(onlyLaidOut, mask.hide, goOn)).toBe(true);
  });

  it("lets others work between two slices, and stops when it may not go on", async () => {
    let slices = 0;
    const stop = () => {
      if (++slices === 2) throw new Error("too late");
    };
    await expect(holdsStored(snapshotOf("x".repeat(SLICE_CHARS * 5)), mask.hide, stop)).rejects.toThrow("too late");
    expect(slices).toBe(2);
  });
});

describe("reading what Chrome says", () => {
  it("puts messages together from any pieces, and drops one that is too long but names it", () => {
    const [messages, dropped]: [string[], number[]] = [[], []];
    const reader = new PipeReader((message) => messages.push(message), (id) => dropped.push(id), 30);
    const said = `{"id":1}\0{"id":27,"result":"${"x".repeat(40)}"}\0{"method":"${"y".repeat(40)}"}\0{"id":3}\0`;
    for (const size of [1, 7, said.length]) for (let at = 0; at < said.length; at += size) reader.read(said.slice(at, at + size));
    expect(messages).toEqual(['{"id":1}', '{"id":3}', '{"id":1}', '{"id":3}', '{"id":1}', '{"id":3}']);
    expect(dropped).toEqual([27, 27, 27]);
  });
});

describe.runIf(Boolean(findChrome()))("a picture of a page while a secret is stored, with real Chrome", { timeout: TIMEOUT_MS }, () => {
  const opened = async (pages: Pages, hides: () => ((text: string) => string) | undefined = hidesStored) => {
    const w = await world(pages, { seesPictures: true, hidesStored: hides });
    expect((await w.use("browser_open", { url: w.at("shop.example/") })).ok).toBe(true);
    return w;
  };

  it.each<[string, Pages]>([
    ["after the first two million characters", { "shop.example/": page(`<p id=p></p><script>p.textContent = "y".repeat(${PAST_THE_OLD_LIMIT}) + ["${HALVES.join('","')}"].join("")</script>`) }],
    ["in an open shadow root", { "shop.example/": page(`<div id=d></div><script>d.attachShadow({ mode: "open" }).textContent = ["${HALVES.join('","')}"].join("")</script>`) }],
    ["in a closed shadow root", { "shop.example/": page(`<div id=d></div><script>d.attachShadow({ mode: "closed" }).textContent = ["${HALVES.join('","')}"].join("")</script>`) }],
    ["in a frame of the same site", { "shop.example/": page('<iframe src="/in"></iframe>'), "shop.example/in": page(VALUE) }],
    ["in a frame of another site inside a frame", { "shop.example/": page('<iframe src="http://other.example:PORT/"></iframe>'), "other.example/": page('<iframe src="http://third.example:PORT/"></iframe>'), "third.example/": page(VALUE) }],
    ["in a field a script filled", { "shop.example/": page(`<input id=i><script>i.value = ["${HALVES.join('","')}"].join("")</script>`) }],
    ["in what only its styles write", { "shop.example/": page(`<style>p::after { content: "${HALVES[0]}" "${HALVES[1]}" }</style><p>Key: </p>`) }],
    ["only in its source", { "shop.example/": page(`<p data-key="${VALUE}">Hello</p>`) }],
  ])("is not made when the page holds the value %s", async (_where, pages) => {
    const w = await opened(pages);
    const picture = await w.use("browser_picture");
    expect(picture).toMatchObject({ ok: false, output: expect.stringContaining(REFUSED) });
    expect(picture.images).toBeUndefined();
    expect((await w.use("browser_save", { as: "picture", path: "shop.png" })).ok).toBe(false);
    expect(existsSync(join(w.root, "shop.png"))).toBe(false);
    await expect(w.browser.picture()).rejects.toThrow(REFUSED);
  });

  it("is made of a page without the value, frames and all, and of any page while nothing is stored", async () => {
    const frames = { "other.example/": page("far"), "shop.example/in": page("near") };
    const clean = await opened({ "shop.example/": page('<iframe src="/in"></iframe><iframe src="http://other.example:PORT/"></iframe>'), ...frames });
    expect((await clean.use("browser_picture")).images).toHaveLength(1);
    expect(clean.browser.takeNotes()).toEqual([]);
    expect((await clean.use("browser_read")).output).toContain("Shop");
    const nothingStored = await opened({ "shop.example/": page(VALUE) }, () => undefined);
    expect((await nothingStored.use("browser_picture")).images).toHaveLength(1);
  });

  it("is taken once for everyone who watches at the same moment", async () => {
    const w = await opened({ "shop.example/": page("<p>Hello</p>") });
    const both = await Promise.all([w.browser.livePicture(), w.browser.livePicture()]);
    expect(both[0]).toBe(both[1]);
    expect(await w.browser.livePicture()).not.toBe(both[0]);
  });

  it("is thrown away when the value comes onto the page while it is taken", async () => {
    const w = await opened({ "shop.example/": page("<p>Hello</p>") });
    const inside = w.browser as unknown as { capture: (...given: unknown[]) => Promise<Buffer>; evaluate: (tab: unknown, script: string) => Promise<unknown>; tab: unknown };
    const capture = inside.capture.bind(w.browser);
    inside.capture = async (...given) => (await inside.evaluate(inside.tab, `document.body.append("${VALUE}")`), capture(...given));
    expect(await w.use("browser_picture")).toMatchObject({ ok: false, output: expect.stringContaining(REFUSED) });
  });

  it("is not made when the page can't be checked in time or whole, and the job is told why", async () => {
    const w = await opened({ "shop.example/": page("<p>Hello</p>") });
    const inside = w.browser as unknown as { times: { pictureCheckMs: number }; snapshotOf: () => Promise<PageSnapshot> };
    const times = inside.times;
    const snapshotOf = inside.snapshotOf;
    inside.times = { ...times, pictureCheckMs: 100 };
    inside.snapshotOf = () => new Promise(() => undefined);
    expect((await w.use("browser_picture")).output).toMatch(/could not be checked whole.*longer than 0\.1 seconds.*Read the page instead/);
    inside.times = times;
    inside.snapshotOf = snapshotOf;
    const reader = w.browser as unknown as { answer: (message: { id?: number; result?: { documents?: unknown }; error?: { message: string } }) => void };
    const answer = reader.answer.bind(w.browser);
    reader.answer = (message) => answer(message.result?.documents ? { id: message.id!, error: { message: "Chrome's answer was too long to read" } } : message);
    expect((await w.use("browser_picture")).output).toMatch(/could not be checked whole.*too long to read/);
  });

  it("is not made when a frame that is still on the page can't be read", async () => {
    const w = await opened({ "shop.example/": page('<iframe src="http://other.example:PORT/"></iframe>'), "other.example/": page("far") });
    const inside = w.browser as unknown as { tab: { session: string }; snapshotOf: (session: string) => Promise<PageSnapshot> };
    const snapshotOf = inside.snapshotOf.bind(w.browser);
    inside.snapshotOf = (session) => (session === inside.tab.session ? snapshotOf(session) : Promise.reject(new BrowserError("the frame did not answer")));
    expect(await w.use("browser_picture")).toMatchObject({ ok: false, output: expect.stringMatching(/could not be checked whole.*the frame did not answer/) });
  });

  it("is looked through no further once the time for it is over", async () => {
    let slices = 0;
    const slowly = (text: string) => {
      slices += 1;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOW_SLICE_MS);
      return text;
    };
    const w = await opened({ "shop.example/": page("<p>Hello</p>") }, () => slowly);
    const inside = w.browser as unknown as { times: { pictureCheckMs: number }; snapshotOf: () => Promise<PageSnapshot> };
    inside.times = { ...inside.times, pictureCheckMs: SLOW_SLICE_MS * 5 };
    inside.snapshotOf = async () => ({ strings: ["x".repeat(SLICE_CHARS * 40)], documents: [] });
    await expect(w.browser.picture()).rejects.toThrow("could not be checked whole");
    const whenRefused = slices;
    await new Promise((done) => setTimeout(done, SLOW_SLICE_MS * 10));
    expect(slices - whenRefused).toBeLessThanOrEqual(1);
  });
});
