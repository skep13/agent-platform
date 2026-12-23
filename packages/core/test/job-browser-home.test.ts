import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { findChrome } from "../src/browser.js";
import { closers, closeWorlds, page, removeProfiles, TIMEOUT_MS, until, world, type Driven } from "./job-browser-world.js";

afterEach(closeWorlds);
afterAll(removeProfiles);

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const said = (d: Pick<Driven, "asked">) => d.asked.map((q) => q.command);

describe.runIf(Boolean(findChrome()))("what a page cannot do to a host at home, with real Chrome", { timeout: TIMEOUT_MS, concurrent: false }, () => {
  it("reach a host at home from elsewhere: a fetch or beacon as it is left, a late redirect, a window", async () => {
    const late = (path: string, method: string) => `fetch("/${path}", { method: "${method}", keepalive: true, mode: "no-cors" }).catch(() => 0);`;
    const w = await world({
      "shop.example/": page(`<button onclick="window.open('http://nas.lan:PORT/window')">Open</button><form action="http://nas.lan:PORT/form"><button>Go</button></form><script>${late("late-get", "GET")} ${late("late-post", "POST")}
        addEventListener("pagehide", () => { for (const method of ["GET", "POST"]) fetch("http://nas.lan:PORT/hide", { method, keepalive: true, mode: "no-cors" }); navigator.sendBeacon("http://nas.lan:PORT/beacon", "x") });</script>`),
      "shop.example/late-get": { redirect: "http://nas.lan:PORT/late", waitMs: 5_000 },
      "shop.example/late-post": { redirect: "http://nas.lan:PORT/late", status: 307, waitMs: 5_000 },
      "nas.lan/": page("<p>Files</p>", "NAS"),
      "nas.lan/window": page("<p>Window</p>"),
    }, { access: { sites: ["shop.example"], local: ["nas.lan"] }, answer: () => true });
    const read = await w.use("browser_open", { url: w.at("shop.example/") });
    expect((await w.use("browser_click", { n: w.numberOf(read, "Open") })).output).toContain("may not open by itself");
    const again = await w.use("browser_open", { url: w.at("shop.example/") });
    expect((await w.use("browser_click", { n: w.numberOf(again, "Go") })).output).toContain("may not open by itself");
    await w.use("browser_open", { url: w.at("shop.example/") });
    expect((await w.use("browser_open", { url: w.at("nas.lan/") })).output).toContain("Files");
    await pause(4_000);
    expect(w.inside.asked).toEqual(["GET nas.lan/"]);
  });

  it("use a host at home from a frame, or from another host's redirect, while that host's own page works", async () => {
    const w = await world({
      "nas.lan/": page(`<img src="/logo"><img src="http://pictures.example:PORT/p"><iframe src="http://evil.example:PORT/f"></iframe><button onclick="window.open('/own')">Own</button><button onclick="window.open('http://shop.example:PORT/')">Shop</button>
        <button onclick="fetch('/reboot', { method: 'POST', body: 'now' })">Restart</button>
        <script>new Worker(URL.createObjectURL(new Blob(["fetch('http://nas.lan:PORT/worker')"]))); fetch("/load", { method: "POST" }).catch(() => 0)</script>`),
      "pictures.example/p": { redirect: "http://nas.lan:PORT/redirected" },
      "evil.example/f": page(`<script>fetch("http://nas.lan:PORT/frame", { mode: "no-cors" }); fetch("http://nas.lan:PORT/frame", { method: "POST", mode: "no-cors" })</script>`),
      "nas.lan/logo": { redirect: "/logo.png" },
      "nas.lan/own": page("<p>Own window</p>"),
    }, { access: { sites: ["shop.example"], local: ["nas.lan"] }, answer: () => true });
    const read = await w.use("browser_open", { url: w.at("nas.lan/") });
    await until(() => w.inside.asked.includes("GET nas.lan/worker"), "the page's own worker");
    expect((await w.use("browser_click", { n: w.numberOf(read, "Restart") })).ok).toBe(true);
    expect(said(w)[1]).toBe(`browser send POST to ${w.at("nas.lan/reboot")} with "(text, 3 characters)" as "text/plain;charset=UTF-8", cookies: no`);
    expect((await w.use("browser_click", { n: w.numberOf(read, "Own") })).output).toContain("Own window");
    await w.use("browser_open", { url: w.at("nas.lan/") });
    const again = await w.use("browser_read");
    expect((await w.use("browser_click", { n: w.numberOf(again, "Shop") })).output).toContain("may not open by itself");
    expect(new Set(w.inside.asked)).toEqual(new Set(["GET nas.lan/", "GET nas.lan/logo", "GET nas.lan/logo.png", "GET nas.lan/worker", "POST nas.lan/reboot now", "GET nas.lan/own"]));
    expect(w.outside.asked.some((line) => /evil|shop/.test(line))).toBe(false);
  });

  it("stay connected to a host at home, or keep what it stored, once the job goes elsewhere", async () => {
    let isStreaming = false;
    const nas = createServer((req, res) => {
      if (req.url === "/stream") {
        isStreaming = true;
        res.writeHead(200, { "content-type": "text/event-stream" }).write("data: 1\n\n");
        return void res.once("close", () => (isStreaming = false));
      }
      res.writeHead(200, { "content-type": "text/html" }).end(page(`<p id=c></p><script>c.textContent = "cookie:" + document.cookie; document.cookie = "a=1"; new EventSource("/stream")</script>`));
    });
    await new Promise<void>((done) => nas.listen(0, "::1", done));
    closers.push(() => (nas.closeAllConnections(), nas.close()));
    const port = (nas.address() as AddressInfo).port;
    const w = await world({ "shop.example/": page("<p>Shop</p>") }, { access: { sites: ["shop.example"], local: [`nas.lan:${port}`] } });
    const open = () => w.use("browser_open", { url: `http://nas.lan:${port}/` });
    await open();
    expect((await open()).output).toContain("cookie:a=1");
    const { gate } = w.browser as unknown as { gate: { ticketFor: (method: string, address: string) => unknown; tickets: Map<string, string> } };
    gate.ticketFor("GET", `http://nas.lan:${port}/late`);
    await until(() => isStreaming, "the stream");
    await w.use("browser_open", { url: w.at("shop.example/") });
    await until(() => !isStreaming, "the stream to close", 1_000);
    expect(gate.tickets.size).toBe(0);
    expect((await open()).output).toMatch(/cookie:$/m);
  });
});
