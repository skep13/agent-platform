import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { createPreviewTool, PREVIEW_LIMITS, previewPolicy, PreviewStore, reportSources, type Preview } from "../src/previews.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { SessionStore, type SavedSession } from "../src/sessions.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";
import type { ToolContext } from "../src/tools.js";

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-previews-${name}-`));
const ctx = { root: "", policy: { allow: [] }, commandTimeoutMs: 1000 } as unknown as ToolContext;

function workCopy(): string {
  const root = tmp("root");
  mkdirSync(join(root, "site/css"), { recursive: true });
  writeFileSync(join(root, "site/index.html"), '<!doctype html><link rel="stylesheet" href="css/look.css"><h1>Hello</h1>');
  writeFileSync(join(root, "site/css/look.css"), "h1 { color: teal }");
  writeFileSync(join(root, "site/.env"), "SECRET=1");
  mkdirSync(join(root, "reports"));
  writeFileSync(join(root, "reports/heat.md"), "# Heat pumps\n\nThey work [1].\n");
  writeFileSync(join(root, "secret.txt"), "not for previews");
  return root;
}

describe("preview store", () => {
  it("copies a site's folder, without hidden files, and serves only inside the copy", () => {
    const root = workCopy();
    const store = new PreviewStore(tmp("store"));
    const p = store.add("chat1", root, { kind: "site", title: "My site", path: "site/index.html" });
    expect(p.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(p).toMatchObject({ chat: "chat1", kind: "site", title: "My site", entry: "index.html", from: "site/index.html" });
    expect(store.file(p.id, "")?.type).toBe("text/html; charset=utf-8");
    expect(store.file(p.id, "css/look.css")?.type).toBe("text/css; charset=utf-8");
    expect(store.file(p.id, ".env")).toBeNull();
    expect(store.file(p.id, "../preview.json")).toBeNull();
    expect(store.file(p.id, "..%2Fpreview.json")).toBeNull();
    expect(store.file(p.id, "../../secret.txt")).toBeNull();
    expect(store.file("not-an-id", "")).toBeNull();
    expect(store.forChat("chat1").map((x) => x.id)).toEqual([p.id]);
    store.removeChat("chat1");
    expect(store.get(p.id)).toBeNull();
  });

  it("keeps the preview as shown even when the working copy changes", () => {
    const root = workCopy();
    const store = new PreviewStore(tmp("store"));
    const p = store.add("c", root, { kind: "document", title: "", path: "reports/heat.md" });
    writeFileSync(join(root, "reports/heat.md"), "changed");
    expect(p.title).toBe("heat.md");
    expect(store.file(p.id, "")?.type).toBe("text/markdown; charset=utf-8");
    expect(store.file(p.id, "heat.md")).not.toBeNull();
  });

  it("refuses files outside the working copy, missing files, wrong kinds and links out", () => {
    const root = workCopy();
    const store = new PreviewStore(tmp("store"));
    expect(() => store.add("c", root, { kind: "site", title: "x", path: "/etc/hosts" })).toThrow(/inside the working copy/);
    expect(() => store.add("c", root, { kind: "site", title: "x", path: "../x.html" })).toThrow(/no file/);
    expect(() => store.add("c", root, { kind: "site", title: "x", path: "nope.html" })).toThrow(/no file/);
    expect(() => store.add("c", root, { kind: "design", title: "x", path: "reports/heat.md" })).toThrow(/design preview shows/);
    const outside = tmp("outside");
    writeFileSync(join(outside, "page.html"), "<p>out</p>");
    symlinkSync(join(outside, "page.html"), join(root, "link.html"));
    expect(() => store.add("c", root, { kind: "site", title: "x", path: "link.html" })).toThrow(/not a file in the working copy/);
  });

  it("refuses a hidden file, or one in a hidden folder, however the path is written", () => {
    const root = workCopy();
    mkdirSync(join(root, ".private"));
    writeFileSync(join(root, ".private/notes.txt"), "secret");
    writeFileSync(join(root, "site/.draft.html"), "<p>secret</p>");
    const store = new PreviewStore(tmp("store"));
    for (const path of [".private/notes.txt", "site/../.private/notes.txt", "site/.draft.html"]) {
      expect(() => store.add("c", root, { kind: "document", title: "x", path }), path).toThrow(/[Hh]idden/);
    }
    symlinkSync(join(root, ".private"), join(root, "open"), "junction");
    expect(() => store.add("c", root, { kind: "document", title: "x", path: "open/notes.txt" })).toThrow(/[Hh]idden/);
  });

  it("serves nothing for device names, drives, network shares and Windows separators", () => {
    const store = new PreviewStore(tmp("store"));
    const p = store.add("c", workCopy(), { kind: "site", title: "x", path: "site/index.html" });
    for (const rest of ["NUL", "CON", "COM1", "nul.txt", "..\\preview.json", "..%5Cpreview.json", "C:/Windows/win.ini", "//127.0.0.1/c$/x", "\\\\?\\C:\\Windows\\win.ini", "%00", "%"]) expect(store.file(p.id, rest), rest).toBeNull();
  });

  it("keeps only a chat's newest previews, and leaves other chats' alone", () => {
    const root = workCopy();
    const store = new PreviewStore(tmp("store"));
    const other = store.add("other", root, { kind: "document", title: "other", path: "reports/heat.md" });
    const ids = Array.from({ length: PREVIEW_LIMITS.perChat + 2 }, (_, i) => store.add("c", root, { kind: "document", title: `n${i}`, path: "reports/heat.md" }).id);
    const kept = store.forChat("c").map((p) => p.id);
    expect(kept).toHaveLength(PREVIEW_LIMITS.perChat);
    expect(kept).toContain(ids.at(-1));
    expect(store.get(ids[0]!)).toBeNull();
    expect(store.get(other.id)).not.toBeNull();
  });

  it.skipIf(process.platform === "win32")("keeps other accounts on the machine out of the folder that lists the ids", () => {
    const dir = join(tmp("store"), "previews");
    new PreviewStore(dir).add("c", workCopy(), { kind: "document", title: "x", path: "reports/heat.md" });
    expect(statSync(dir).mode & 0o077).toBe(0);
  });

  it("goes when its chat is dropped for being old", () => {
    const home = tmp("home");
    const store = new PreviewStore(join(home, "previews"));
    const p = store.add("oldchat1", workCopy(), { kind: "document", title: "x", path: "reports/heat.md" });
    const sessions = new SessionStore(home);
    sessions.save({ id: "oldchat1", history: [], updated: "2020-01-01T00:00:00.000Z" } as unknown as SavedSession);
    expect(sessions.list()).toEqual([]);
    expect(store.get(p.id)).toBeNull();
    expect(existsSync(join(home, "previews")) ? readdirSync(join(home, "previews")) : []).toEqual([]);
  });

  it("refuses a site whose folder is too big", () => {
    const root = tmp("big");
    writeFileSync(join(root, "index.html"), "<p>hi</p>");
    for (let i = 0; i <= PREVIEW_LIMITS.files; i++) writeFileSync(join(root, `f${i}.txt`), "x");
    expect(() => new PreviewStore(tmp("store")).add("c", root, { kind: "site", title: "x", path: "index.html" })).toThrow(/too big/);
  });
});

describe("what a preview copies and serves", () => {
  it("leaves out links inside a site's folder, so they bring in nothing from elsewhere", () => {
    const root = workCopy();
    const outside = tmp("outside");
    writeFileSync(join(outside, "key.txt"), "private");
    symlinkSync(join(outside, "key.txt"), join(root, "site/key.txt"));
    symlinkSync(outside, join(root, "site/more"), "junction");
    const store = new PreviewStore(tmp("store"));
    const p = store.add("c", root, { kind: "site", title: "x", path: "site/index.html" });
    expect(readdirSync(join(store.dir, p.id, "files")).sort()).toEqual(["css", "index.html"]);
  });

  it("serves nothing through a link that turns up in the copy later", () => {
    const outside = tmp("outside");
    writeFileSync(join(outside, "key.txt"), "private");
    const store = new PreviewStore(tmp("store"));
    const p = store.add("c", workCopy(), { kind: "site", title: "x", path: "site/index.html" });
    symlinkSync(outside, join(store.dir, p.id, "files/more"), "junction");
    expect(existsSync(join(store.dir, p.id, "files/more/key.txt"))).toBe(true);
    expect(store.file(p.id, "more/key.txt")).toBeNull();
  });

  it("takes a site of exactly the most bytes, and refuses one byte more", () => {
    const root = tmp("heavy");
    const page = "<p>hi</p>";
    writeFileSync(join(root, "index.html"), page);
    writeFileSync(join(root, "film.bin"), "");
    const store = new PreviewStore(tmp("store"));
    const show = () => store.add("c", root, { kind: "site", title: "x", path: "index.html" });
    truncateSync(join(root, "film.bin"), PREVIEW_LIMITS.bytes - page.length);
    expect(show().entry).toBe("index.html");
    truncateSync(join(root, "film.bin"), PREVIEW_LIMITS.bytes - page.length + 1);
    expect(show).toThrow(/too big/);
    expect(PREVIEW_LIMITS.bytes).toBe(25 * 1024 * 1024);
  });

  it.each([false, true])("may send no form anywhere and be framed only by the app (local only: %s)", (offline) => {
    const rules = previewPolicy("localhost", offline).split("; ");
    expect(rules).toContain("form-action 'none'");
    expect(rules).toContain("frame-ancestors 'self'");
  });
});

describe("report sources", () => {
  const fetched = new Map([["https://a.example/one", ""], ["https://b.example/two", "Two"]]);

  it("marks each named source read only if the chat fetched it", () => {
    const sources = reportSources(
      [
        { title: "One", url: "https://a.example/one#part" },
        { url: "https://c.example/never" },
        { url: "javascript:alert(1)" },
        { url: "https://a.example/one" },
      ],
      fetched,
    );
    expect(sources).toEqual([
      { url: "https://a.example/one", title: "One", read: true },
      { url: "https://c.example/never", title: "c.example", read: false },
    ]);
  });

  it("uses every page read when the agent names none", () => {
    expect(reportSources(undefined, fetched).map((s) => [s.url, s.read])).toEqual([
      ["https://a.example/one", true],
      ["https://b.example/two", true],
    ]);
  });

  it("the tool refuses a report with no sources", async () => {
    const root = workCopy();
    const shown: Preview[] = [];
    const tool = createPreviewTool(new PreviewStore(tmp("store")), "c", () => root, () => new Map(), (p) => shown.push(p));
    const r = await tool.run({ kind: "report", title: "Heat", path: "reports/heat.md" }, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/needs sources/);
    const doc = await tool.run({ kind: "document", title: "Heat", path: "reports/heat.md" }, ctx);
    expect(doc.ok).toBe(true);
    expect(shown).toHaveLength(1);
  });
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

describe("previews in a chat", () => {
  it("a chat kept to local models marks what it shows as offline", async () => {
    const workspace = tmp("repo");
    git(workspace, "init", "-q", "-b", "main");
    writeFileSync(join(workspace, "notes.md"), "hi\n");
    git(workspace, "add", "-A");
    git(workspace, "commit", "-q", "-m", "start");
    const turn: TurnFn = async (req) => (req.messages.some((m) => m.role === "tool") ? { content: "Done.", toolCalls: [] } : call("show_preview", { kind: "document", title: "Notes", path: "notes.md" }));
    const home = tmp("home");
    const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://127.0.0.1:1/v1", data: "local-only" }], models: { "home/coder": { roles: ["worker"], score: 0.9 } } });
    const reg = new Registry(cfg, async () => ["coder"]);
    await reg.refresh();
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => workspace, previews: new PreviewStore(join(home, "previews")) });
    const made = await chats.create({ data: "local-only" });
    await chats.ask(made.id, "show me the notes");
    expect((await chats.get(made.id)).previews).toMatchObject([{ title: "Notes", offline: true }]);
  });

  it("the agent writes a site, shows it, and it is served sandboxed by its id alone", async () => {
    const workspace = tmp("repo");
    git(workspace, "init", "-q", "-b", "main");
    writeFileSync(join(workspace, "README.md"), "hi\n");
    git(workspace, "add", "-A");
    git(workspace, "commit", "-q", "-m", "start");
    const turn: TurnFn = async (req) => {
      const results = req.messages.filter((m) => m.role === "tool").length;
      if (results === 0) return call("write_file", { path: "site/index.html", content: "<h1>Shop</h1>" });
      if (results === 1) return call("show_preview", { kind: "site", title: "Shop", path: "site/index.html" });
      return { content: "Here it is.", toolCalls: [] };
    };
    const home = tmp("home");
    const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], score: 0.9 } } });
    const reg = new Registry(cfg, async () => ["coder"]);
    await reg.refresh();
    const tasks = new TaskStore(reg, async () => "", tmp("data"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [] });
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => tasks.repos(), resolveRepo: (g) => tasks.resolveRepo(g), previews: new PreviewStore(join(home, "previews")) });
    const app = createApp(cfg, reg, tasks, undefined, chats);
    const made = (await (await app.request("/api/chats", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as { id: string };
    const answer = await chats.ask(made.id, "make me a shop page");
    expect(answer).toBe("Here it is.");
    const got = (await (await app.request(`/api/chats/${made.id}`)).json()) as { previews: Preview[] };
    expect(got.previews).toHaveLength(1);
    const pid = got.previews[0]!.id;

    const page = await app.request(`/api/previews/${pid}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>Shop</h1>");
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toBe(previewPolicy("localhost"));
    expect(policy).toMatch(/^sandbox allow-scripts/);
    expect(policy).not.toMatch(/allow-same-origin/);
    expect(policy).toMatch(/connect-src 'none'/);
    expect(policy).toMatch(/script-src http:\/\/localhost https:\/\/localhost 'unsafe-inline'/);
    expect(previewPolicy("oriel.example.com")).toMatch(/default-src http:\/\/oriel.example.com https:\/\/oriel.example.com data:/);
    expect(previewPolicy("[::1]:4400")).toMatch(/http:\/\/\[::1\]:4400/);
    expect(previewPolicy("x' ; script-src *")).toMatch(/script-src 'none'/);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await app.request(`/api/previews/${pid}`)).headers.get("location")).toBe(`/api/previews/${pid}/`);
    expect((await app.request(`/api/previews/${"x".repeat(22)}/`)).status).toBe(404);
    expect((await app.request(`/api/previews/${pid}/../preview.json`)).status).toBe(404);

    await app.request(`/api/chats/${made.id}`, { method: "DELETE" });
    expect((await app.request(`/api/previews/${pid}/`)).status).toBe(404);
  });

  it("a local-only chat's preview may load nothing from other machines", async () => {
    const home = tmp("home");
    const store = new PreviewStore(join(home, "previews"));
    const shown: Preview[] = [];
    const tool = createPreviewTool(store, "c", workCopy, () => new Map(), (p) => shown.push(p), () => true);
    await tool.run({ kind: "site", title: "x", path: "site/index.html" }, ctx);
    expect(shown[0]!.offline).toBe(true);
    const cfg = normalizeConfig({ server: { auth: "off" } });
    const reg = new Registry(cfg, async () => []);
    const tasks = new TaskStore(reg, async () => "", tmp("data"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 });
    const chats = new ChatService({ registry: reg, turn: async () => ({ content: "", toolCalls: [] }), home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null, previews: store });
    const app = createApp(cfg, reg, tasks, undefined, chats);
    const policyOf = async (id: string) => (await app.request(`/api/previews/${id}/`)).headers.get("content-security-policy")!;
    expect(await policyOf(shown[0]!.id)).not.toMatch(/https:(;|$| )/);
    expect(await policyOf(shown[0]!.id)).toMatch(/^sandbox allow-scripts allow-forms;/);
    const open = store.add("c", workCopy(), { kind: "site", title: "x", path: "site/index.html" });
    expect(open.offline).toBeUndefined();
    expect(await policyOf(open.id)).toMatch(/img-src [^;]* https:(;|$)/);
    expect(await policyOf(open.id)).toMatch(/^sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms;/);
  });

  it("needs no sign-in for a preview but still checks the host", async () => {
    const home = tmp("home");
    const store = new PreviewStore(join(home, "previews"));
    const root = workCopy();
    const p = store.add("c", root, { kind: "site", title: "x", path: "site/index.html" });
    const cfg = normalizeConfig({ server: { auth: "token" } });
    const reg = new Registry(cfg, async () => []);
    const tasks = new TaskStore(reg, async () => "", tmp("data"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 });
    const chats = new ChatService({ registry: reg, turn: async () => ({ content: "", toolCalls: [] }), home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null, previews: store });
    const { Auth } = await import("../src/auth.js");
    const app = createApp(cfg, reg, tasks, new Auth(tmp("auth")), chats);
    expect((await app.request(`http://127.0.0.1:4400/api/previews/${p.id}/`)).status).toBe(200);
    expect((await app.request(`http://127.0.0.1:4400/api/chats/c`)).status).toBe(401);
    expect((await app.request(`http://evil.test/api/previews/${p.id}/`, { headers: { host: "evil.test" } })).status).toBe(403);
  });
});
