import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AnnexNetwork, runText, type Fetch } from "../src/annex-network.js";
import { annexTools } from "../src/annex-tools.js";
import { DEFAULT_COMMAND_POLICY, type ApproveFn, type ToolContext } from "../src/tools.js";

const beforeOpening = vi.hoisted(() => ({ once: undefined as (() => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, openSync: (...args: Parameters<typeof fs.openSync>) => {
    const hook = beforeOpening.once;
    beforeOpening.once = undefined;
    hook?.();
    return fs.openSync(...args);
  } };
});

const KEY = "ar_" + "k".repeat(40);
const MARK = "annex-0123456789ab";

async function setup(linked = true, status = "passed", printed = "42") {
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
    if (path === "/api/sandbox/runs/7") return Response.json(polls++ ? { id: 7, status, output: `$ sh bench.sh\n${MARK}\n${printed}\n${MARK}\n[passed: exit 0]` } : { id: 7, status: "running", output: "" });
    return new Response("{}", { status: 404 });
  };
  const network = new AnnexNetwork(mkdtempSync(join(tmpdir(), "annex-home-")), { ANNEX_HUB_URL: "https://hub.test" }, hub);
  if (linked) await network.link(KEY);
  const around = mkdtempSync(join(tmpdir(), "annex-job-"));
  const root = join(around, "job");
  mkdirSync(root);
  writeFileSync(join(around, "outside.txt"), "not this project's");
  writeFileSync(join(root, "index.html"), "<h1>hi</h1>");
  writeFileSync(join(root, ".env"), "SECRET=1");
  mkdirSync(join(root, ".private"));
  writeFileSync(join(root, ".private", "a.txt"), "x");
  const asked: Parameters<ApproveFn>[0][] = [];
  const context = (answer: boolean): ToolContext => ({ root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000, approve: async (q) => (asked.push(q), answer) });
  const tool = (name: string) => annexTools(network, 1).find((t) => t.spec.name === name)!;
  return { network, sent, asked, context, tool, root };
}

describe("annexTools", () => {
  it.each([
    ["the input of a tool", "annex_tool", { name: "calc", input: "sum tok_stored" }, "input"],
    ["the name of a tool", "annex_tool", { name: "tok_stored", input: "1" }, "name"],
    ["a file for the sandbox", "annex_sandbox", { files: ["index.html", "key.txt"] }, "key.txt"],
    ["a file for the desktop", "annex_desktop", { files: ["key.txt"], steps: "read" }, "key.txt"],
    ["the steps on the desktop", "annex_desktop", { files: ["index.html"], steps: 'type "tok_stored" into "Key"' }, "the steps"],
  ])("neither asks for nor sends a stored secret in %s", async (_where, name, args, named) => {
    const { tool, context, sent, asked, root } = await setup();
    writeFileSync(join(root, "key.txt"), "key: tok_stored\n");
    const hide = (text: string): string => text.replaceAll("tok_stored", "[secret hidden: shop-api]");
    const { ok: isOk, output } = await tool(name).run(args, { ...context(true), hide });
    expect(isOk).toBe(false);
    expect(output).toMatch(new RegExp(`^${named}: a secret the owner stored`));
    expect(output).not.toContain("tok_stored");
    expect([sent, asked]).toEqual([[], []]);
  });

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

  it.each([["annex_tool", { name: "calc", input: "1" }], ["annex_sandbox", { files: ["index.html"] }], ["annex_desktop", { files: ["index.html"], steps: "read" }]])("%s shows the start and the end of a long answer", async (name, args) => {
    const { tool, context } = await setup(true, "passed", `THE START\n${"x".repeat(14_000)}\nTHE RESULT`);
    const { output } = await tool(name).run(args, context(true));
    expect(output).toContain("Run 7 passed.\nTHE START");
    expect(output).toMatch(/characters left out …\]\nx+\nTHE RESULT(\nThe owner can see the pictures at .*)?$/);
    expect(output.length).toBeLessThan(8_300);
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

  it.each([".env", ".private/a.txt", "../outside.txt", "<root>/../outside.txt", "missing.txt"])("never sends %s", async (given) => {
    const { tool, context, sent, asked, root } = await setup();
    const path = given.replace("<root>/..", dirname(root));
    const r = await tool("annex_sandbox").run({ files: [path] }, context(true));
    expect(r.ok).toBe(false);
    if (given.startsWith("<root>")) expect(r.output).toContain("outside the job's folder");
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("judges and shows where a link leads, not what it is called", async () => {
    const { tool, context, sent, asked, root } = await setup();
    symlinkSync(".env", join(root, "notes.txt"));
    symlinkSync(".private", join(root, "docs"));
    symlinkSync("index.html", join(root, "page.html"));
    for (const path of ["notes.txt", "docs/a.txt"]) {
      expect(await tool("annex_sandbox").run({ files: [path] }, context(true)), path).toMatchObject({ ok: false, output: expect.stringContaining("hidden files are never sent") });
    }
    expect(asked).toEqual([]);
    await tool("annex_sandbox").run({ files: ["page.html"] }, context(true));
    expect(asked[0]!.command).toBe("annex:sandbox page.html (really index.html, 11 bytes)");
    expect(sent).toEqual([{ path: "/api/sandbox/run", body: { files: [{ path: "page.html", content: "<h1>hi</h1>" }], title: "page.html" } }]);
  });

  it.skipIf(process.platform === "win32")("sends what the owner was shown, even when the file is swapped", async () => {
    const { tool, context, sent, root } = await setup();
    const swap = () => {
      rmSync(join(root, "index.html"));
      symlinkSync(".env", join(root, "index.html"));
    };
    await tool("annex_sandbox").run({ files: ["index.html"] }, { ...context(true), approve: async () => (swap(), true) });
    expect(JSON.stringify(sent)).toContain("<h1>hi</h1>");
    expect(JSON.stringify(sent)).not.toContain("SECRET");
  });

  it.skipIf(process.platform === "win32").each(["the file", "its folder"])("reads nothing when %s is swapped for a link just before it is opened", async (what) => {
    const { tool, context, sent, asked, root } = await setup();
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.txt"), "plain");
    beforeOpening.once = () => {
      if (what === "the file") rmSync(join(root, "src", "a.txt"));
      else renameSync(join(root, "src"), join(root, "old"));
      symlinkSync(what === "the file" ? "../.private/a.txt" : ".private", join(root, "src", ...(what === "the file" ? ["a.txt"] : [])));
    };
    expect((await tool("annex_sandbox").run({ files: ["src/a.txt"] }, context(true))).ok).toBe(false);
    expect(beforeOpening.once).toBeUndefined();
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
