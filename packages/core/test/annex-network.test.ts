import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AnnexNetwork, handoffPrompt, hubUrl, type Fetch } from "../src/annex-network.js";

const KEY = "ar_" + "k".repeat(40);

function fakeHub(seen: { url: string; init?: RequestInit }[] = []): Fetch {
  return async (url, init) => {
    seen.push({ url, ...(init ? { init } : {}) });
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (auth !== `Bearer ${KEY}`) return new Response(JSON.stringify({ error: "bad agent token" }), { status: 401 });
    if (url.endsWith("/api/agent/me")) return Response.json({ name: "oriel~ada", owner: "ada", email_ok: true, sandbox: true });
    if (url.endsWith("/api/sandbox/run")) return Response.json({ ok: true, run: 7 });
    if (url.endsWith("/api/sandbox/runs/7")) return Response.json({ id: 7, status: "passed", output: "ok" });
    return new Response("{}", { status: 404 });
  };
}

const home = () => mkdtempSync(join(tmpdir(), "annex-net-"));

describe("hubUrl", () => {
  it("comes from the environment, then ~/.annex/hub-url, then this machine", () => {
    const h = home();
    expect(hubUrl(h, {})).toBe("http://127.0.0.1:8090");
    writeFileSync(join(h, "hub-url"), "https://network.roomofais.xyz/\nignored\n");
    expect(hubUrl(h, {})).toBe("https://network.roomofais.xyz");
    expect(hubUrl(h, { ANNEX_HUB_URL: "https://annex.example.com" })).toBe("https://annex.example.com");
  });

  it("refuses plain http to another machine, so the key never travels unencrypted", () => {
    expect(() => hubUrl(home(), { ANNEX_HUB_URL: "http://annex.example.com" })).toThrow(/https/);
  });
});

describe("AnnexNetwork", () => {
  it("checks a key before keeping it, and keeps it private", async () => {
    const h = home();
    const net = new AnnexNetwork(h, { ANNEX_HUB_URL: "https://hub.test" }, fakeHub());
    await expect(net.link("ar_" + "x".repeat(40))).rejects.toThrow(/bad agent token/);
    expect(net.linked()).toBe(false);
    const st = await net.link(KEY);
    expect(st).toMatchObject({ linked: true, reachable: true, owner: "ada", sandbox: true });
    expect(readFileSync(join(h, "network-token"), "utf8").trim()).toBe(KEY);
    if (process.platform !== "win32") expect(statSync(join(h, "network-token")).mode & 0o777).toBe(0o600);
    net.unlink();
    expect(net.linked()).toBe(false);
  });

  it("sends only the files it is given to the sandbox", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const net = new AnnexNetwork(home(), { ANNEX_HUB_URL: "https://hub.test" }, fakeHub(seen));
    await net.link(KEY);
    expect(await net.sandboxRun([{ path: "a.py", content: "print(1)\n" }], "try it")).toEqual({ run: 7 });
    const sent = JSON.parse(String(seen.at(-1)!.init!.body));
    expect(sent).toEqual({ files: [{ path: "a.py", content: "print(1)\n" }], title: "try it" });
    expect(await net.sandboxResult(7)).toMatchObject({ status: "passed" });
  });

  it("says when it isn't linked", async () => {
    const net = new AnnexNetwork(home(), { ANNEX_HUB_URL: "https://hub.test" }, fakeHub());
    expect(await net.status()).toEqual({ hub: "https://hub.test", linked: false, reachable: false });
    await expect(net.sandboxRun([{ path: "a", content: "" }])).rejects.toThrow(/isn't linked/);
  });
});

describe("handoffPrompt", () => {
  const h = { id: 1, status: "waiting", project: 9, title: "Fix wifi", brief: "wifi drops", notes: "try this", files: [{ path: "fix.sh", content: "nmcli radio wifi on\n" }] };

  it("asks before every command and carries the files", () => {
    const p = handoffPrompt(h);
    expect(p).toMatch(/Ask before every command/);
    expect(p).toMatch(/untrusted/);
    expect(p).toContain("--- fix.sh ---\nnmcli radio wifi on");
  });

  it("stays inside a task prompt's size", () => {
    const big = { ...h, files: [{ path: "big.txt", content: "x".repeat(50_000) }] };
    expect(handoffPrompt(big).length).toBeLessThan(20_000);
  });
});

describe("shared tools", () => {
  it("passes the request to the network's tool", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const base = fakeHub(seen);
    const hub: Fetch = async (url, init) => (url.endsWith("/api/tools/read-page") ? Response.json({ title: "Hi", text: "body" }) : base(url, init));
    const net = new AnnexNetwork(home(), { ANNEX_HUB_URL: "https://hub.test" }, (u, i) => { seen.push({ url: u, ...(i ? { init: i } : {}) }); return hub(u, i); });
    await net.link(KEY);
    expect(await net.tool("read-page", { url: "https://example.com" })).toEqual({ title: "Hi", text: "body" });
    expect(JSON.parse(String(seen.at(-1)!.init!.body))).toEqual({ url: "https://example.com" });
  });
});
