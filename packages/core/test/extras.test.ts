import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runAgent } from "../src/agent.js";
import { compactMessages, estimateTokens } from "../src/context.js";
import { findOnPath, runDelegate } from "../src/delegates.js";
import { loadInstructions, repoOverview } from "../src/instructions.js";
import { chatTurn, sseData, ThinkFilter, type AgentMessage, type Turn, type TurnFn } from "../src/llm.js";
import { startMcp } from "../src/mcp.js";
import { profileFor } from "../src/profiles.js";
import { discoverProviders, ProviderBook } from "../src/providers.js";
import { DEFAULT_COMMAND_POLICY, type ToolContext } from "../src/tools.js";
import { createFetchTool, createTodoTool, defaultTools, globToRegExp, htmlToText } from "../src/tools-extra.js";

const provider = { id: "t", baseUrl: "http://t.invalid/v1" };
const tmp = (p = "annex-x-") => mkdtempSync(join(tmpdir(), p));
const ctx = (root: string, approve?: (r: { command: string; reason: string }) => Promise<boolean>) => ({ root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 5000, approve });
const tool = (name: string) => defaultTools().find((t) => t.spec.name === name)!;

describe("streaming", () => {
  it("hides <think> blocks even when a tag is split across chunks", () => {
    const f = new ThinkFilter();
    const out = ["Hel", "lo <thi", "nk>secret</th", "ink> wor", "ld"].map((c) => f.push(c)).join("") + f.flush();
    expect(out).toBe("Hello  world");
    expect(new ThinkFilter().push("a < b")).toBe("a < b");
  });

  it("assembles text and tool calls from a server-sent stream", async () => {
    const events = [
      { choices: [{ delta: { content: "Look" } }] },
      { choices: [{ delta: { content: "ing." } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_", arguments: '{"pa' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "file", arguments: 'th":"a"}' } }] } }] },
    ];
    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", async (_u: string, init: { body: string }) => {
      expect(JSON.parse(init.body).stream).toBe(true);
      return new Response(body, { status: 200 });
    });
    const seen: string[] = [];
    const turn = await chatTurn({ provider, model: "m", messages: [{ role: "user", content: "x" }], onText: (d) => seen.push(d) });
    vi.unstubAllGlobals();
    expect(seen.join("")).toBe("Looking.");
    expect(turn.content).toBe("Looking.");
    expect(turn.toolCalls).toEqual([{ id: "c1", name: "read_file", arguments: '{"path":"a"}' }]);
  });

  it("reads data lines", async () => {
    const stream = new Response("data: a\n\nignored\ndata: b").body!;
    const got: string[] = [];
    for await (const d of sseData(stream)) got.push(d);
    expect(got).toEqual(["a", "b"]);
  });
});

describe("context", () => {
  const msgs = (n: number): AgentMessage[] => [
    { role: "system", content: "sys" },
    ...Array.from({ length: n }, (_, i): AgentMessage[] => [
      { role: "user", content: `ask ${i}` },
      { role: "assistant", content: null, toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: `c${i}`, content: "x".repeat(300) },
    ]).flat(),
  ];

  it("summarises the old part, keeps the system message and recent turns, and never splits a tool pair", async () => {
    const m = msgs(6);
    const out = (await compactMessages(m, async () => "SUMMARY", 5))!;
    expect(out[0]).toEqual(m[0]);
    expect((out[1] as { content: string }).content).toContain("SUMMARY");
    expect(out[2]!.role).not.toBe("tool");
    expect(out.length).toBeLessThan(m.length);
    expect(out.at(-1)).toEqual(m.at(-1));
  });

  it("does nothing when there is little to summarise", async () => {
    expect(await compactMessages(msgs(1), async () => "S", 8)).toBeNull();
    expect(await compactMessages(msgs(5), async () => "  ", 3)).toBeNull();
  });

  it("is triggered by the agent when the conversation nears the context size", async () => {
    const root = tmp();
    writeFileSync(join(root, "a.txt"), "x".repeat(2000));
    let summarised = 0;
    let n = 0;
    const turn: TurnFn = async (req) => {
      if (req.messages[0]!.role === "system" && String(req.messages[0]!.content).startsWith("Summarise")) {
        summarised++;
        return { content: "short summary", toolCalls: [] };
      }
      n++;
      return n < 6 ? { content: "", toolCalls: [{ id: `c${n}`, name: "read_file", arguments: '{"path":"a.txt"}' }] } : { content: "done", toolCalls: [] };
    };
    let compacted = 0;
    const r = await runAgent({ provider, model: "m", turn, task: "go", root, contextTokens: 1500, onCompact: () => compacted++ });
    expect(summarised).toBeGreaterThan(0);
    expect(compacted).toBe(summarised);
    expect(r.stopReason).toBe("finished");
    expect(estimateTokens(r.messages)).toBeLessThan(6000);
  });
});

describe("search, find, fetch and todo", () => {
  it("searches text with line numbers, a glob and ignore-case, and refuses a bad pattern", async () => {
    const root = tmp();
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "const Foo = 1;\nconst bar = 2;\n");
    writeFileSync(join(root, "b.md"), "foo in docs\n");
    const r = await tool("search_text").run({ pattern: "foo", ignore_case: true }, ctx(root));
    expect(r.output.split("\n")).toEqual(["b.md:1: foo in docs", "src/a.ts:1: const Foo = 1;"]);
    expect((await tool("search_text").run({ pattern: "foo", glob: "*.ts", ignore_case: true }, ctx(root))).output).not.toContain("b.md");
    expect((await tool("search_text").run({ pattern: "(" }, ctx(root))).ok).toBe(false);
    expect((await tool("search_text").run({ pattern: "zzz" }, ctx(root))).output).toMatch(/No matches/);
    await expect(tool("search_text").run({ pattern: "x", path: ".." }, ctx(root))).rejects.toThrow();
  });

  it("shows the ends of a long file, says what it left out, and searches that one file", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-long-"));
    const lines = Array.from({ length: 3000 }, (_, n) => `line ${n + 1} ok`);
    lines[1499] = "line 1500 FAILED";
    writeFileSync(join(root, "long.log"), `${lines.join("\n")}\n`);
    const whole = (await tool("read_file").run({ path: "long.log" }, ctx(root))).output;
    expect(whole.length).toBeLessThan(12_000);
    expect(whole).toMatch(/^line 1 ok\n[^]*lines \d+ to \d+ of 3000 left out[^]*line 3000 ok\n$/);
    const [, from, to] = /lines (\d+) to (\d+)/.exec(whole)!;
    expect(whole).toContain(`line ${Number(from) - 1} ok\n[`);
    expect(whole).toContain(`]\nline ${Number(to) + 1} ok`);
    expect((await tool("read_file").run({ path: "long.log", offset: 1500, limit: 1 }, ctx(root))).output).toContain("FAILED");
    expect((await tool("search_text").run({ pattern: "FAILED", path: "long.log" }, ctx(root))).output).toBe("long.log:1500: line 1500 FAILED");
    writeFileSync(join(root, "one-line.json"), "x".repeat(40_000));
    expect((await tool("read_file").run({ path: "one-line.json" }, ctx(root))).output).toContain("[cut: 10000 more characters]");
    writeFileSync(join(root, "big.log"), `${"y".repeat(99)}\n`.repeat(11_000) + "needle\n");
    expect((await tool("search_text").run({ pattern: "needle" }, ctx(root))).output).toContain("not searched, too big: big.log");
    expect((await tool("search_text").run({ pattern: "needle", path: "big.log" }, ctx(root))).output).toBe("big.log:11001: needle");
  });

  it("finds files by glob", async () => {
    const root = tmp();
    mkdirSync(join(root, "a", "b"), { recursive: true });
    writeFileSync(join(root, "a", "b", "x.test.ts"), "");
    writeFileSync(join(root, "y.ts"), "");
    expect((await tool("find_files").run({ pattern: "**/*.test.ts" }, ctx(root))).output).toBe("a/b/x.test.ts");
    expect((await tool("find_files").run({ pattern: "*.ts" }, ctx(root))).output.split("\n").sort()).toEqual(["a/b/x.test.ts", "y.ts"]);
    expect(globToRegExp("src/*.js").test("src/a/b.js")).toBe(false);
  });

  it("turns html into text", () => {
    expect(htmlToText("<html><style>p{}</style><body><h1>Hi</h1><p>A &amp; B</p><script>x()</script></body></html>")).toBe("Hi\n\nA & B");
  });

  it("asks before fetching, follows redirects only with approval of the new host, and refuses non-text", async () => {
    const root = tmp();
    const asked: string[] = [];
    const fetchTool = createFetchTool(async (url) => {
      if (url === "https://a.test/") return new Response(null, { status: 302, headers: { location: "https://b.test/page" } });
      if (url === "https://b.test/page") return new Response("<p>hello</p>", { status: 200, headers: { "content-type": "text/html" } });
      return new Response("bin", { status: 200, headers: { "content-type": "image/png" } });
    });
    const approve = async (r: { command: string }) => (asked.push(r.command), !r.command.includes("denied"));
    expect((await fetchTool.run({ url: "https://a.test/" }, ctx(root, approve))).output).toBe("hello");
    expect(asked).toEqual(["fetch https://a.test/", "fetch https://b.test/page"]);
    expect((await fetchTool.run({ url: "https://denied.test/" }, ctx(root, approve))).ok).toBe(false);
    expect((await fetchTool.run({ url: "https://c.test/img" }, ctx(root, approve))).output).toMatch(/not text/);
    expect((await fetchTool.run({ url: "file:///etc/passwd" }, ctx(root, approve))).ok).toBe(false);
    expect((await fetchTool.run({ url: "https://a.test/" }, ctx(root))).output).toMatch(/needs an owner/);
  });

  it("connects to the addresses the approval checked, not to a second DNS answer, and keeps the site's name", async () => {
    const seen: { host?: string }[] = [];
    const server = createHttpServer((req, res) => (seen.push({ host: req.headers.host }), res.writeHead(200, { "content-type": "text/plain" }).end("from the checked address")));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const port = (server.address() as AddressInfo).port;
    try {
      const pinToLoopback: ToolContext["approve"] = async (r) => (r.pin?.(["127.0.0.1"]), true);
      const r = await createFetchTool().run({ url: `http://rebinding.invalid:${port}/page` }, ctx(tmp(), pinToLoopback));
      expect(r.output).toBe("from the checked address");
      expect(seen).toEqual([{ host: `rebinding.invalid:${port}` }]);
      const given: (string[] | undefined)[] = [];
      const fake = createFetchTool(async (_url, init) => (given.push(init.addresses), new Response("ok", { headers: { "content-type": "text/plain" } })));
      const pinToPublic: ToolContext["approve"] = async (q) => (q.pin?.(["93.184.215.14"]), true);
      await fake.run({ url: "https://example.org/" }, ctx(tmp(), pinToPublic));
      await fake.run({ url: "https://example.org/" }, ctx(tmp(), async () => true));
      expect(given).toEqual([["93.184.215.14"], undefined]);
    } finally {
      server.close();
    }
  });

  it("keeps the todo list", async () => {
    let saved: unknown;
    const t = createTodoTool((i) => (saved = i));
    const r = await t.run({ items: [{ text: "a", status: "done" }, { text: "b", status: "weird" }] }, ctx(tmp()));
    expect(r.ok).toBe(true);
    expect(saved).toEqual([{ text: "a", status: "done" }, { text: "b", status: "pending" }]);
    expect((await t.run({ items: "no" }, ctx(tmp()))).ok).toBe(false);
  });
});

describe("MCP", () => {
  const fake = fileURLToPath(new URL("./fixtures/fake-mcp.mjs", import.meta.url));

  it("lists a server's tools and asks before each call unless the server is trusted", async () => {
    const reports: string[] = [];
    const { tools, stop } = await startMcp([{ name: "fake", command: process.execPath, args: [fake] }, { name: "broken", command: "definitely-not-a-command" }], (l) => reports.push(l));
    try {
      expect(reports.join("\n")).toMatch(/mcp fake: 1 tools/);
      expect(reports.join("\n")).toMatch(/mcp broken: not available/);
      const echo = tools[0]!;
      expect(echo.spec.name).toBe("mcp_fake_echo");
      expect((await echo.run({ text: "hi" }, ctx(tmp()))).output).toMatch(/needs an owner/);
      expect((await echo.run({ text: "hi" }, ctx(tmp(), async () => false))).ok).toBe(false);
      expect((await echo.run({ text: "hi" }, ctx(tmp(), async () => true))).output).toBe("echo: hi");
    } finally {
      stop();
    }
    const trusted = await startMcp([{ name: "fake", command: process.execPath, args: [fake], trusted: true }], () => undefined);
    try {
      expect((await trusted.tools[0]!.run({ text: "x" }, ctx(tmp()))).output).toBe("echo: x");
    } finally {
      trusted.stop();
    }
  });
});

describe("instructions and profiles", () => {
  it("reads project instructions and builds a short overview", () => {
    const root = tmp();
    writeFileSync(join(root, "AGENTS.md"), "Use tabs.");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "main.ts"), "");
    mkdirSync(join(root, "node_modules"));
    expect(loadInstructions(root)).toContain("Use tabs.");
    expect(loadInstructions(tmp())).toBe("");
    const o = repoOverview(root);
    expect(o).toContain("src/");
    expect(o).toContain("  main.ts");
    expect(o).not.toContain("node_modules");
  });

  it("matches model families and lets the owner override", () => {
    const none = join(tmp(), "none.json");
    expect(profileFor("narwhal-qwen4", none).contextTokens).toBe(28_000);
    expect(profileFor("claude-sonnet-5-5", none).contextTokens).toBeGreaterThan(100_000);
    expect(profileFor("unknown-model", none).contextTokens).toBe(12_000);
    const f = join(tmp(), "profiles.json");
    writeFileSync(f, JSON.stringify({ "^narwhal": { contextTokens: 64_000 } }));
    expect(profileFor("narwhal", f)).toEqual({ contextTokens: 64_000, temperature: 0.3 + 0 });
    writeFileSync(f, "not json");
    expect(profileFor("narwhal", f).contextTokens).toBe(12_000);
  });
});

describe("providers", () => {
  it("finds running local servers and keys in the environment", async () => {
    const probe = async (url: string) => (url.includes("11434") ? ["llama3.2:3b"] : null);
    const found = await discoverProviders({ OPENAI_API_KEY: "sk-x" }, probe);
    expect(found.map((f) => `${f.provider.id}:${f.how}`)).toEqual(["ollama:running", "openai:key"]);
    expect(found[1]!.provider.apiKeyEnv).toBe("OPENAI_API_KEY");
    expect(found[0]!.models).toEqual(["llama3.2:3b"]);
  });

  it("stores a key in its own private file and never in providers.json", () => {
    const dir = tmp("annex-home-");
    const book = new ProviderBook(dir);
    const p = book.add({ id: "mine", baseUrl: "https://api.example.com/v1/", apiKey: "sk-secret-123" });
    expect(p.baseUrl).toBe("https://api.example.com/v1");
    expect(readFileSync(join(dir, "providers.json"), "utf8")).not.toContain("sk-secret-123");
    expect(readFileSync(p.apiKeyFile!, "utf8").trim()).toBe("sk-secret-123");
    if (process.platform !== "win32") expect(statSync(p.apiKeyFile!).mode & 0o077).toBe(0);
    expect(book.list().map((x) => x.id)).toEqual(["mine"]);
    book.add({ id: "mine", baseUrl: "https://other.example.com/v1" });
    expect(book.list()).toHaveLength(1);
    expect(book.remove("mine")).toBe(true);
    expect(book.remove("mine")).toBe(false);
    expect(() => book.add({ id: "bad name", baseUrl: "https://x.test/v1" })).toThrow(/letters/);
    expect(() => book.add({ id: "ok", baseUrl: "ftp://x" })).toThrow(/not an address/);
  });
});

describe("delegates", () => {
  it("finds programs on the path and runs one in the working copy without our keys", async () => {
    const bin = tmp("annex-bin-");
    const script = join(bin, "fakeagent");
    writeFileSync(script, 'console.log("task: " + process.argv[2]);\nconsole.log("key: " + (process.env.SECRET_KEY ?? "none"));\nconsole.log(process.cwd());\nrequire("node:fs").writeFileSync("made.txt", "made");\n');
    chmodSync(script, 0o755);
    expect(findOnPath("fakeagent", bin)).toBe(script);
    expect(findOnPath("nope", bin)).toBeNull();
    const cwd = tmp("annex-cwd-");
    process.env.SECRET_KEY = "leak";
    const streamed: string[] = [];
    const r = await runDelegate({ name: "fake", command: process.execPath, args: [script, "{task}"], description: "" }, "do it", cwd, { onText: (t) => streamed.push(t) });
    delete process.env.SECRET_KEY;
    expect(r.code).toBe(0);
    expect(r.output).toContain("task: do it");
    expect(r.output).toContain("key: none");
    expect(existsSync(join(cwd, "made.txt"))).toBe(true);
    expect(streamed.join("")).toContain("task: do it");
  });
});

describe("review fixes", () => {
  it("prefers providers on the owner's own machines over hosted ones, and keys 'always' by the full command for fetch, git and MCP", async () => {
    const { isLocalProvider, approvalKey } = await import("../src/chat.js");
    expect(isLocalProvider({ id: "a", baseUrl: "http://127.0.0.1:11434/v1" })).toBe(true);
    expect(isLocalProvider({ id: "b", baseUrl: "http://192.168.1.15:8080/v1" })).toBe(true);
    expect(isLocalProvider({ id: "c", baseUrl: "https://api.anthropic.com/v1" })).toBe(false);
    expect(approvalKey("uname -s")).toBe("uname");
    expect(approvalKey("fetch https://docs.test/x")).toBe("fetch https://docs.test/x");
    expect(approvalKey("git push origin main")).toBe("git push origin main");
    expect(approvalKey('srv:tool {"a":1}')).toBe('srv:tool {"a":1}');
    const { rememberable } = await import("../src/chat.js");
    expect(rememberable("schedule Backup")).toBe(false);
    expect(rememberable("computer:agent@vm")).toBe(false);
    expect(rememberable("schedule Backup web *")).toBe(false);
    expect(rememberable("uname -s")).toBe(true);
  });

  it("refuses a regular expression that could backtrack forever", async () => {
    const root = tmp();
    writeFileSync(join(root, "a.txt"), "a".repeat(40) + "!\n");
    const r = await tool("search_text").run({ pattern: "(a+)+$" }, ctx(root));
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/could hang/);
    expect((await tool("search_text").run({ pattern: "a{3,}" }, ctx(root))).ok).toBe(true);
  });

  it("fails cleanly, without crashing, when an MCP server has exited", async () => {
    const script = join(tmp(), "dies.mjs");
    writeFileSync(
      script,
      'import {createInterface} from "node:readline";const rl=createInterface({input:process.stdin});rl.on("line",l=>{const m=JSON.parse(l);if(m.method==="initialize"){console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{}}));}else if(m.method==="tools/list"){console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{tools:[{name:"t",inputSchema:{type:"object"}}]}}));setTimeout(()=>process.exit(0),20);}});',
    );
    const { tools, stop } = await startMcp([{ name: "dies", command: process.execPath, args: [script], trusted: true }], () => undefined);
    await new Promise((r) => setTimeout(r, 200));
    await expect(tools[0]!.run({}, ctx(tmp()))).rejects.toThrow(/not running|exited|closed/);
    stop();
  });

  it("reads a plain JSON reply to a streamed request, and errors on an empty stream", async () => {
    const json = JSON.stringify({ choices: [{ message: { content: "plain answer" } }] });
    vi.stubGlobal("fetch", async () => new Response(json, { status: 200, headers: { "content-type": "application/json" } }));
    const t = await chatTurn({ provider, model: "m", messages: [{ role: "user", content: "x" }], onText: () => undefined });
    expect(t.content).toBe("plain answer");
    vi.stubGlobal("fetch", async () => new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }));
    await expect(chatTurn({ provider, model: "m", messages: [{ role: "user", content: "x" }], onText: () => undefined })).rejects.toThrow(/ended before/);
    vi.unstubAllGlobals();
  });
});

describe("banner", () => {
  it("draws the Oriole beside the name in six lines, with colour only when asked", async () => {
    const { splashLines } = await import("../src/splash.js");
    const plain = splashLines(false);
    expect(plain).toHaveLength(6);
    expect(plain.join("\n")).not.toContain("\x1b[");
    expect(plain[0]).toMatch(/[▀▄█]/);
    expect(plain[2]).toMatch(/[▀▄█] {3}[▀▄█ ]+$/);
    expect(splashLines(true)[0]).toContain("\x1b[38;2;");
  });

  it("spells whatever brand.name is, not a fixed name", async () => {
    const { splashLines } = await import("../src/splash.js");
    const oriel = splashLines(false).join("\n");
    const other = splashLines(false, "Kestrel").join("\n");
    expect(other).not.toBe(oriel);
    expect(splashLines(false, "Kestrel")).toHaveLength(6);
  });
});

describe("welcome box and status line", () => {
  it("draws a box whose rows are all the same width, and a status line", async () => {
    const { welcomeBox, statusLine } = await import("../src/splash.js");
    const box = welcomeBox({ version: "0.0.1", model: "lab3/narwhal-qwen4", mode: "build", repo: "/r", branch: "annex/x", delegates: ["claude"] }, false);
    expect(box[0]).toContain("Oriel v0.0.1");
    expect(new Set(box.map((l) => [...l].length)).size).toBe(1);
    expect(box.join("\n")).toContain("lab3/narwhal-qwen4");
    expect(statusLine({ mode: "build", model: "m", contextPct: 12, changes: 1 }, false)).toBe("build · m · context 12% · 1 file changed");
  });
});

describe("spinner and input rule", () => {
  it("draws frames, wipes the line when stopped, and ignores a second stop", async () => {
    const { createSpinner, inputRule } = await import("../src/splash.js");
    const wrote: string[] = [];
    let tick: (() => void) | undefined;
    const s = createSpinner((t) => wrote.push(t), "thinking", ((f: () => void) => ((tick = f), 1)) as never, (() => undefined) as never);
    s.start();
    tick!();
    s.stop();
    s.stop();
    expect(wrote[0]).toContain("thinking");
    expect(wrote.length).toBe(3);
    expect(wrote.at(-1)).toBe("\r\x1b[2K");
    expect(inputRule(5).replace(/\x1b\[[0-9;]*m/g, "")).toBe("─────");
  });
});
