import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSecureServer, type Server as SecureServer } from "node:tls";
import { createSocket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { findChrome } from "../src/browser.js";
import { newCertificate } from "../src/job-browser-certificate.js";
import { closers, closeWorlds, drive, page, removeProfiles, TIMEOUT_MS, world } from "./job-browser-world.js";

afterEach(closeWorlds);
afterAll(removeProfiles);

const LONG_ENOUGH_TO_ARRIVE_MS = 800;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function textUnlessLocked(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EBUSY") return undefined;
    throw error;
  }
}

describe.runIf(Boolean(findChrome()))("how a page cannot get out of the browser, with real Chrome", { timeout: TIMEOUT_MS, concurrent: false }, () => {
  const KINDS = ["mailto:a@b.example", "tel:123", "vscode://file/x", "annexown:x"];

  function startedPrograms(): () => string {
    const bin = mkdtempSync(join(tmpdir(), "annex-job-bin-"));
    const started = join(bin, "started");
    writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\necho "$@" >> ${started}\n`);
    chmodSync(join(bin, "xdg-open"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    closers.push(() => void (process.env.PATH = path));
    return () => (existsSync(started) ? readFileSync(started, "utf8") : "");
  }

  it.runIf(process.platform === "linux")("start another program with an address of its kind, by itself or in a frame", async () => {
    const started = startedPrograms();
    const w = await world(Object.fromEntries(KINDS.map((kind, i) => [`shop.example/${i}`, page(`<iframe src="${kind}"></iframe><script>setTimeout(() => (location = "${kind}"), 300)</script>`)])));
    for (const i of KINDS.keys()) await w.use("browser_open", { url: w.at(`shop.example/${i}`) });
    await pause(LONG_ENOUGH_TO_ARRIVE_MS);
    expect(started()).toBe("");
  });

  it.runIf(process.platform === "linux")("start another program with an address of its kind when pressed, or in a window", async () => {
    const started = startedPrograms();
    const w = await world({
      "shop.example/links": page(KINDS.map((kind, i) => `<a href="${kind}">Call ${i}</a>`).join(" ")),
      "shop.example/window": page(`<button onclick="window.open('mailto:c@d.example')">Write</button>`),
    }, { answer: () => true });
    for (const i of KINDS.keys()) {
      const links = await w.use("browser_open", { url: w.at("shop.example/links") });
      await w.use("browser_click", { n: w.numberOf(links, `Call ${i}`) });
    }
    const read = await w.use("browser_open", { url: w.at("shop.example/window") });
    await w.use("browser_click", { n: w.numberOf(read, "Write") });
    await pause(LONG_ENOUGH_TO_ARRIVE_MS);
    expect(started()).toBe("");
  });

  it("open many windows, download a file, or be opened with a name and password in its address", async () => {
    const w = await world({
      "shop.example/": page(`<button onclick="window.open('/')">Open</button>`),
      "shop.example/links": page(`<a download="planted.txt" href="data:text/plain,planted">Save</a><script>setTimeout(() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["planted"])); a.download = "planted.bin"; document.body.append(a); a.click(); }, 100)</script>`),
      "shop.example/file": { headers: { "content-disposition": "attachment; filename=planted.bin" }, body: "planted" },
    }, { answer: () => true });
    const inner = w.browser as unknown as { send: (method: string, params: Record<string, unknown>, session?: string) => Promise<unknown> };
    const send = inner.send.bind(w.browser);
    const told: string[] = [];
    inner.send = (method, params, session) => (told.push(`${method} ${JSON.stringify(params)}`), send(method, params, session));
    let read = await w.use("browser_open", { url: w.at("shop.example/") });
    expect(told).toContainEqual(expect.stringMatching(/^Browser\.setDownloadBehavior \{"behavior":"deny","browserContextId":/));
    for (let i = 0; i < 4; i++) read = await w.use("browser_click", { n: 1 });
    expect(read.output).not.toContain("more than 5 windows");
    expect((await w.use("browser_click", { n: 1 })).output).toContain("A page tried to open more than 5 windows.");
    await w.use("browser_open", { url: w.at("shop.example/file") });
    const links = await w.use("browser_open", { url: w.at("shop.example/links") });
    await w.use("browser_click", { n: w.numberOf(links, "Save") });
    await pause(LONG_ENOUGH_TO_ARRIVE_MS);
    const files = readdirSync(w.profiles, { recursive: true, encoding: "utf8" }).map((name) => join(w.profiles, name));
    expect(files.filter((file) => file.includes("planted") || (lstatSync(file).isFile() && textUnlessLocked(file) === "planted"))).toEqual([]);
    expect((await w.use("browser_open", { url: `http://me:secret@shop.example:${w.outside.port}/` })).output).toContain("name or password in it is not opened");
  });

  it("leave a service worker behind, or run in a browser with extensions; a safe page is safe through the gate", async () => {
    const { key, cert } = newCertificate("safe.example");
    const asked: string[] = [];
    const site = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      const isWorker = req.url === "/sw.js";
      res.writeHead(200, { "content-type": isWorker ? "text/javascript" : "text/html" }).end(isWorker ? "" : page(`<p id=o></p><script>fetch("/post", { method: "POST" }).catch(() => 0); navigator.serviceWorker.register("/sw.js").then(() => "registered", () => "refused").then((is) => (o.textContent = is + " " + isSecureContext))</script>`));
    });
    const server = createSecureServer({ key, cert }, (socket) => site.emit("connection", socket)).on("tlsClientError", () => undefined);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const driven = drive({ access: { sites: ["safe.example"] }, trusted: cert });
    closers.push(() => driven.browser.close(), () => (site.closeAllConnections(), server.close()));
    let { output } = await driven.use("browser_open", { url: `https://safe.example:${(server.address() as AddressInfo).port}/` });
    while (!/(refused|registered) (true|false)/.test(output)) output += (await driven.use("browser_read")).output;
    expect(output).toContain("refused true");
    expect(output).toContain("a service worker, which would go on after its page");
    expect(asked.filter((line) => line !== "GET /favicon.ico")).toEqual(["GET /"]);
    const { targetInfos } = await (driven.browser as unknown as { send: (method: string, params: unknown) => Promise<{ targetInfos: { type: string; url: string }[] }> }).send("Target.getTargets", { filter: [{}] });
    expect(targetInfos.filter(({ type, url }) => /extension|service_worker|background/.test(`${type} ${url}`))).toEqual([]);
  });

  it("be reached over a connection that is not the gate's own", async () => {
    const { key, cert } = newCertificate("job browser gate");
    const w = await world({}, { access: { sites: ["safe.example"] } });
    const { gate } = w.browser as unknown as { gate: { secureServer: SecureServer } };
    gate.secureServer.setSecureContext({ key, cert });
    expect((await w.use("browser_open", { url: "https://safe.example/" })).output).toContain("ERR_CERT_AUTHORITY_INVALID");
  });

  it("send packets around the gate", async () => {
    const udp = createSocket("udp4");
    let packets = 0;
    udp.on("message", () => packets++);
    await new Promise<void>((done) => udp.bind(0, "127.0.0.1", done));
    closers.push(() => udp.close());
    const w = await world({ "shop.example/": page(`<script>const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] }); c.createDataChannel("x"); c.createOffer().then((o) => c.setLocalDescription(o))</script>`) });
    await w.use("browser_open", { url: w.at("shop.example/") });
    await pause(LONG_ENOUGH_TO_ARRIVE_MS);
    expect(packets).toBe(0);
    if (process.platform !== "linux") return;
    const switches = readFileSync(`/proc/${w.browser.pid}/cmdline`, "utf8");
    for (const one of ["--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-extensions"]) expect(switches).toContain(one);
  });
});
