import { afterAll, afterEach, describe, expect, it } from "vitest";
import { findChrome } from "../src/browser.js";
import { closeWorlds, page, removeProfiles, TIMEOUT_MS, world, type Driven, type Question } from "./job-browser-world.js";

afterEach(closeWorlds);
afterAll(removeProfiles);

const LONG_ENOUGH_TO_ARRIVE_MS = 800;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const said = (d: Pick<Driven, "asked">) => d.asked.map((q) => q.command);
const outsideMarks = (output: string) => output.replace(/<<<(web-page-\w+)>>>[^]*<<<end \1>>>/g, "");
const presses = (q: Question) => /^browser on /.test(q.command);

describe.runIf(Boolean(findChrome()))("what a page cannot do about sending, with real Chrome", { timeout: TIMEOUT_MS, concurrent: false }, () => {
  it("send by itself, from the page, a frame, a worker or a page already left", async () => {
    const send = (from: string) => `fetch("http://shop.example:PORT/${from}", { method: "POST", mode: "no-cors", body: "x" }).catch(() => 0);`;
    const w = await world({
      "shop.example/": page(`<iframe src="http://frame.example:PORT/f"></iframe><script>${send("page")} navigator.sendBeacon("/beacon", "x"); fetch("/item", { method: "DELETE" }).catch(() => 0);
        new Worker(URL.createObjectURL(new Blob([${JSON.stringify(send("worker"))}])));
        addEventListener("pagehide", () => { navigator.sendBeacon("/bye", "x"); fetch("/bye", { method: "POST", keepalive: true }) });</script>`),
      "frame.example/f": page(`<script>${send("frame")}</script>`),
      "shop.example/next": page("<p>Next</p>"),
    }, { answer: () => true });
    const read = await w.use("browser_open", { url: w.at("shop.example/") });
    expect(outsideMarks(read.output)).toContain("tried to send with POST without a step the owner allowed");
    await w.use("browser_open", { url: w.at("shop.example/next") });
    await pause(LONG_ENOUGH_TO_ARRIVE_MS);
    expect(w.asked).toEqual([]);
    expect(w.outside.asked.filter((line) => !line.startsWith("GET"))).toEqual([]);
  });

  it("send more than the owner saw: each request has its own question, also after a redirect or a changed form", async () => {
    let refuses = "/never";
    const w = await world({
      "shop.example/": page(`<button onclick="fetch('/one', { method: 'POST', body: new URLSearchParams({ q: 'a b', password: 'hunter2' }) }).then(() => fetch('/two', { method: 'PUT', body: '{&quot;pin&quot;: 1234, &quot;n&quot;: 5}' }))">Twice</button>
        <form method=post action="/form" onsubmit="this.n.value = 'changed'"><input name=n value=shown><button>Order</button></form>
        <form method=post action="/again" onsubmit="fetch('/again', { method: 'POST', body: new URLSearchParams({ n: '1' }) })"><input name=n value=1><button>Repeat</button></form>
        <form method=post action="/moved"><input type=password name=p value="hunter2"><input name=k value=1><button>Move</button></form>`),
      "shop.example/one": "ok",
      "shop.example/two": "ok",
      "shop.example/form": page("<p>Ordered</p>"),
      "shop.example/again": page("<p>Again</p>"),
      "shop.example/moved": { redirect: "http://shop.example:PORT/there", status: 307 },
      "shop.example/there": page("<p>There</p>"),
    }, { answer: (q) => !q.command.includes(refuses) });
    const press = async (words: string) => {
      const read = await w.use("browser_open", { url: w.at("shop.example/") });
      w.asked.splice(0);
      w.outside.asked.splice(0);
      return w.use("browser_click", { n: w.numberOf(read, words) });
    };
    await press("Twice");
    expect(said(w).slice(1)).toEqual([
      `browser send POST to ${w.at("shop.example/one")} with "q=a+b&password=(a password)" as "application/x-www-form-urlencoded;charset=UTF-8"`,
      `browser send PUT to ${w.at("shop.example/two")} with "{\\"pin\\": (a password), \\"n\\": 5}" as "text/plain;charset=UTF-8"`,
    ]);
    expect(w.outside.asked).toEqual(["POST shop.example/one q=a+b&password=hunter2", 'PUT shop.example/two {"pin": 1234, "n": 5}']);
    refuses = "n=changed";
    await press("Order");
    expect(said(w)).toEqual([expect.stringContaining('"n"="shown"'), expect.stringContaining('with "n=changed"')]);
    expect(w.outside.asked).toEqual([]);
    refuses = "browser send POST";
    await press("Repeat");
    expect(said(w)).toEqual([expect.stringContaining('/again with "n"="1"'), expect.stringContaining('/again with "n=1"')]);
    expect(w.outside.asked).toEqual(["POST shop.example/again n=1"]);
    refuses = "/there";
    const moved = await press("Move");
    expect(said(w)).toEqual([expect.stringContaining('/moved with "p"=a password, "k"="1"'), expect.stringMatching(/^browser send POST to \S+\/there with "p=\S+&k=1"|\(a password\)/)]);
    expect(w.outside.asked).toEqual(["POST shop.example/moved p=hunter2&k=1"]);
    expect(outsideMarks(moved.output)).toContain("The owner did not allow the page to send with POST");
  });

  it("have many questions put to the owner in one step", async () => {
    const w = await world({ "shop.example/": page(`<button onclick="for (let i = 0; i < 30; i++) fetch('/n' + i, { method: 'POST' }).catch(() => 0)">Many</button>`) }, { answer: presses });
    const read = await w.use("browser_open", { url: w.at("shop.example/") });
    await w.use("browser_click", { n: w.numberOf(read, "Many") });
    expect(w.asked).toHaveLength(6);
    expect(w.outside.asked).toEqual(["GET shop.example/"]);
  });
});
