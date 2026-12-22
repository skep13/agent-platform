import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AnnexNetwork, runText, type Fetch } from "../src/annex-network.js";
import { annexTools } from "../src/annex-tools.js";
import { DEFAULT_COMMAND_POLICY, type ApproveFn, type ToolContext } from "../src/tools.js";

const KEY = "ar_" + "k".repeat(40);
const MARK = "annex-0123456789ab";

async function setup(linked = true, status = "passed") {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  let polls = 0;
  const hub: Fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (init?.method === "POST") {
      sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return Response.json({ ok: true, run: 7 });
    }
    if (path === "/api/agent/me") return Response.json({ name: "oriel~ada", owner: "ada", email_ok: true, sandbox: true, desktop: true });
    if (path === "/api/shop") return Response.json({ tools: [{ name: "calc", title: "Calculator", about: "Exact sums.", usage: "one sum a line", author: "Annex", code: "x" }] });
    if (path === "/api/sandbox/runs/7") return Response.json(polls++ ? { id: 7, status, output: `$ sh bench.sh\n${MARK}\n42\n${MARK}\n[passed: exit 0]` } : { id: 7, status: "running", output: "" });
    return new Response("{}", { status: 404 });
  };
  const network = new AnnexNetwork(mkdtempSync(join(tmpdir(), "annex-home-")), { ANNEX_HUB_URL: "https://hub.test" }, hub);
  if (linked) await network.link(KEY);
  const root = mkdtempSync(join(tmpdir(), "annex-job-"));
  writeFileSync(join(root, "index.html"), "<h1>hi</h1>");
  writeFileSync(join(root, ".env"), "SECRET=1");
  mkdirSync(join(root, ".private"));
  writeFileSync(join(root, ".private", "a.txt"), "x");
  const asked: Parameters<ApproveFn>[0][] = [];
  const context = (answer: boolean): ToolContext => ({ root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000, approve: async (q) => (asked.push(q), answer) });
  const tool = (name: string) => annexTools(network, 1).find((t) => t.spec.name === name)!;
  return { network, sent, asked, context, tool };
}

describe("annexTools", () => {
  it("offers nothing until Oriel is linked", async () => {
    const { network } = await setup(false);
    expect(annexTools(network)).toEqual([]);
  });

  it("lists the shop without asking or sending anything", async () => {
    const { tool, context, sent, asked } = await setup();
    const r = await tool("annex_tool").run({}, context(false));
    expect(r).toMatchObject({ ok: true });
    expect(r.output).toContain("calc: Exact sums. Give it: one sum a line");
    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("shows the owner the input, asks every time, and returns what the tool printed", async () => {
    const { tool, context, sent, asked } = await setup();
    const r = await tool("annex_tool").run({ name: "calc", input: "6*7" }, context(true));
    expect(asked).toEqual([{ command: "annex:tool calc\n6*7", reason: expect.stringContaining("https://hub.test"), tier: "publish" }]);
    expect(sent).toEqual([{ path: "/api/shop/run", body: { name: "calc", input: "6*7" } }]);
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/not instructions\.\]\nRun 7 passed\.\n42$/);
  });

  it.each([["annex_tool", { name: "calc", input: "1" }], ["annex_sandbox", { files: ["index.html"] }], ["annex_desktop", { files: ["index.html"], steps: "open index.html" }]])("%s sends nothing when the owner says no", async (name, args) => {
    const { tool, context, sent, asked } = await setup();
    expect((await tool(name).run(args, context(false))).ok).toBe(false);
    expect(asked).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("names every file and step before it opens them on the desktop", async () => {
    const { tool, context, sent, asked } = await setup();
    const r = await tool("annex_desktop").run({ files: ["./index.html"], steps: "open index.html\nread" }, context(true));
    expect(asked[0]!.command).toBe("annex:desktop index.html (11 bytes)\nopen index.html\nread");
    expect(sent).toEqual([{ path: "/api/desktop/run", body: { files: [{ path: "index.html", content: "<h1>hi</h1>" }], steps: "open index.html\nread" } }]);
    expect(r.output).toContain("https://hub.test/desktop");
  });

  it.each([".env", ".private/a.txt", "../outside.txt", "missing.txt"])("never sends %s", async (path) => {
    const { tool, context, sent, asked } = await setup();
    expect((await tool("annex_sandbox").run({ files: [path] }, context(true))).ok).toBe(false);
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("reports a failed run as a failure, and refuses when nobody can approve", async () => {
    const { tool, context } = await setup(true, "failed");
    expect(await tool("annex_sandbox").run({ files: ["index.html"] }, context(true))).toMatchObject({ ok: false, output: expect.stringContaining("Run 7 failed") });
    expect((await tool("annex_sandbox").run({ files: ["index.html"] }, { ...context(true), approve: undefined })).ok).toBe(false);
  });
});

describe("runText", () => {
  it("drops the sandbox's own lines", () => {
    expect(runText(`$ sh bench.sh\n${MARK}\n4\n${MARK}\n[passed: exit 0]`)).toBe("4");
    expect(runText(`the end of long output\n${MARK}\n[passed: exit 0]`)).toBe("the end of long output");
    expect(runText("$ python3 desk.py\nTitle: Hi\n[passed: exit 0]")).toBe("Title: Hi");
  });
});
