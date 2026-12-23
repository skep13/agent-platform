import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import type { ChatFn, Turn, TurnFn } from "../src/llm.js";
import { PreviewStore, type PreviewKind } from "../src/previews.js";
import { ProjectStore } from "../src/projects.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { shareRoutes } from "../src/share-routes.js";
import { ShareStore } from "../src/shares.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type TaskOptions } from "../src/tasks.js";

const DAY = 86_400_000;
const PUBLIC_NAME = "annex.example.com";
const LOCAL = "http://127.0.0.1:4400";
const WRONG = "x".repeat(43);
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-shares-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

interface Setup {
  data?: "local-only";
  hosts?: string[];
  auth?: "token" | "off";
  answer?: string;
  summary?: string;
}

async function setup({ data, hosts = [], auth: mode = "token", answer = "The capital is Paris.", summary = "Added the greeting." }: Setup = {}) {
  const workspace = tmp("repo");
  git(workspace, "init", "-q", "-b", "main");
  writeFileSync(join(workspace, "README.md"), "hi\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "start");
  const clock = { now: Date.parse("2026-12-23T12:00:00.000Z") };
  const answers = [answer];
  const turn: TurnFn = async (req) => (req.messages.some((m) => m.role === "tool") ? { content: summary, toolCalls: [] } : call("write_file", { path: "greeting.txt", content: "SECRET-FILE-LINE\n" }));
  const chat: ChatFn = async (req) => (req.messages[0]!.content.includes("route") ? '{"skill":"answer","reason":"x"}' : (answers.shift() ?? "A later answer."));
  const cfg = normalizeConfig({ server: { auth: mode, ...(hosts.length ? { allowedHosts: hosts } : {}) }, providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }], models: { "home/coder": { roles: ["worker"], score: 0.9 } } });
  const registry = new Registry(cfg, async () => ["coder"]);
  await registry.refresh();
  const home = tmp("home");
  const dataDir = tmp("data");
  const previews = new PreviewStore(join(home, "previews"));
  const tasks = new TaskStore(registry, chat, dataDir, DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [], sandboxDir: join(home, "sandboxes"), previews });
  const projects = new ProjectStore(dataDir, home);
  tasks.useProjects(projects);
  const chats = new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => tasks.repos(), resolveRepo: (given) => tasks.resolveRepo(given), projects, previews });
  const chat1 = (await chats.create({ repo: workspace, model: "home/coder", ...(data ? { data } : {}) })).id;
  const auth = mode === "token" ? new Auth(dataDir) : undefined;
  const start = () => {
    const shares = new ShareStore(join(dataDir, "shares"), () => clock.now);
    return createApp(cfg, registry, tasks, auth, chats, undefined, undefined, undefined, null, undefined, undefined, projects, { mounts: [shareRoutes({ shares, tasks, chats, previews, server: cfg.server, privateNames: [workspace, home, dataDir], now: () => clock.now })] });
  };
  const running = { app: start() };
  const owner = auth ? readFileSync(auth.ownerTokenPath, "utf8").trim() : "";
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    running.app.request(`${LOCAL}${path}`, { method, headers: { ...(owner ? { authorization: `Bearer ${owner}` } : {}), "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const visit = (path: string, headers: Record<string, string> = {}, method = "GET", socket?: string) => running.app.request(`${LOCAL}${path}`, { method, headers }, socket === undefined ? undefined : { incoming: { socket: { remoteAddress: socket } } });
  const finished = async (id: string) => {
    while (["queued", "running"].includes(tasks.get(id)!.status)) await new Promise((done) => setTimeout(done, 5));
    return tasks.get(id)!;
  };
  const run = (prompt = "What is the capital of France?", options: TaskOptions = {}) => finished(tasks.create(prompt, { ...(data ? { data } : {}), ...options }).id);
  const share = async (what: Record<string, unknown>) => {
    const res = await send("POST", "/api/shares", what);
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  const show = (files: Record<string, string | Buffer>, kind: PreviewKind, path: string, extra: Record<string, unknown> = {}, from: string | { task: string } = chat1) => {
    const root = tmp("work");
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), content);
    }
    return previews.add(from, root, { kind, title: "Shop", path, ...extra });
  };
  return { answers, auth, cfg, chat1, chats, clock, dataDir, finished, previews, projects, restart: () => (running.app = start()), run, send, share, show, tasks, visit, workspace };
}

const pageOf = async (res: Response) => ({ status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() });
const innerPage = (html: string) => /srcdoc="([^"]*)"/.exec(html)![1]!.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

describe("making a share link", () => {
  it("shares nothing until the owner makes a link, then a page with the answer for 7 days", async () => {
    const { run, send, share, visit } = await setup();
    const task = await run();
    expect(((await (await send("GET", "/api/shares")).json()) as { shares: unknown[] }).shares).toEqual([]);
    const made = await share({ task: task.id });
    expect(made.status).toBe(201);
    expect(made.json.path).toMatch(/^\/api\/shared\/[A-Za-z0-9_-]{43}$/);
    expect(made.json.share).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/), of: { task: task.id }, title: "What is the capital of France?", created: "2026-12-23T12:00:00.000Z", expires: "2026-12-30T12:00:00.000Z" });
    const page = await pageOf(await visit(made.json.path));
    expect(page.status).toBe(200);
    expect(page.text).toContain("The capital is Paris.");
  });

  it("keeps only a hash of the token, in files only the core's account can read", async () => {
    const { dataDir, run, send, share } = await setup();
    const { json } = await share({ task: (await run()).id });
    const token = json.path.split("/").pop() as string;
    const folder = join(dataDir, "shares");
    const [file] = readdirSync(folder);
    const stored = readFileSync(join(folder, file!), "utf8");
    expect(stored).not.toContain(token);
    expect(await (await send("GET", "/api/shares")).text()).not.toContain(token);
    expect((await share({ task: json.share.of.task })).json.path).not.toBe(json.path);
    if (process.platform !== "win32") expect([statSync(folder).mode & 0o077, statSync(join(folder, file!)).mode & 0o077]).toEqual([0, 0]);
  });

  it("always has an end date, at most 30 days away", async () => {
    const { run, share } = await setup();
    const task = (await run()).id;
    expect((await share({ task, days: 30 })).json.share.expires).toBe("2027-01-22T12:00:00.000Z");
    expect((await share({ task, days: 1 })).json.share.expires).toBe("2026-12-24T12:00:00.000Z");
    for (const days of [0, -1, 31, 1.5, "7", null, 1e9]) expect((await share({ task, days })).status, String(days)).toBe(400);
  });

  it("takes one finished task or one preview, and nothing it does not know", async () => {
    const { run, share, tasks } = await setup();
    const task = (await run()).id;
    for (const body of [{}, { task, preview: "x".repeat(22) }, { task: 7 }, { task, token: "chosen" }, { task, live: true }, { task, title: 5 }]) expect((await share(body)).status, JSON.stringify(body)).toBe(400);
    expect((await share({ task: "no-such-task" })).status).toBe(404);
    expect((await share({ preview: "x".repeat(22) })).status).toBe(404);
    for (const status of ["queued", "running", "stopped", "failed", "rejected"] as const) {
      tasks.get(task)!.status = status;
      expect((await share({ task })).status, status).toBe(409);
    }
  });

  it("is for the owner only: a named token and a visitor can neither make, list nor revoke links", async () => {
    const { auth, run, share, visit } = await setup();
    const task = (await run()).id;
    const { json } = await share({ task });
    const named = { authorization: `Bearer ${auth!.createToken("phone").token}` };
    for (const [method, path] of [["POST", "/api/shares"], ["GET", "/api/shares"], ["DELETE", `/api/shares/${json.share.id}`]] as const) {
      expect((await visit(path, named, method)).status).toBe(403);
      expect((await visit(path, {}, method)).status).toBe(401);
    }
    expect((await visit(json.path)).status).toBe(200);
  });

  it("notes on the task's action log that a link was made and revoked, without the token", async () => {
    const { run, send, share, tasks } = await setup();
    const task = (await run()).id;
    const { json } = await share({ task });
    await send("DELETE", `/api/shares/${json.share.id}`);
    const log = tasks.actionsOf(task).filter((a) => a.action.endsWith("share link"));
    expect(log.map((a) => [a.who, a.action])).toEqual([["owner", "make share link"], ["owner", "revoke share link"]]);
    expect(JSON.stringify(log)).not.toContain(json.path.split("/").pop());
  });
});

describe("local-only work", () => {
  it("cannot be shared: not the task, not a preview of it, not a preview of a local-only chat", async () => {
    const { run, share, show } = await setup({ data: "local-only" });
    const task = (await run()).id;
    const refused = [await share({ task }), await share({ preview: show({ "a.md": "hi" }, "document", "a.md", {}, { task }).id }), await share({ preview: show({ "a.md": "hi" }, "document", "a.md", { offline: true }).id })];
    for (const { status, json } of refused) {
      expect(status).toBe(403);
      expect(json.error).toMatch(/local-only/);
      expect(json).not.toHaveProperty("path");
    }
  });

  it("stays unshareable after its project is opened up, and a link ends when its project is closed", async () => {
    const { projects, run, share, visit } = await setup();
    projects.create({ id: "home", data: "local-only" }, "owner");
    const kept = (await run("private question", { project: "home" })).id;
    projects.update("home", { data: "allow" });
    expect((await share({ task: kept })).status).toBe(403);
    const open = await share({ task: (await run("open question", { project: "home" })).id });
    expect((await visit(open.json.path)).status).toBe(200);
    projects.update("home", { data: "local-only" });
    expect((await visit(open.json.path)).status).toBe(404);
    projects.update("home", { data: "allow" });
    expect((await visit(open.json.path)).status).toBe(404);
  });

  it("closes the links of a chat's preview when its project is closed or removed, and makes no new one", async () => {
    const { chats, projects, share, show, visit, workspace } = await setup();
    for (const [id, close] of [["closed", () => projects.update("closed", { data: "local-only" })], ["removed", () => projects.remove("removed")]] as const) {
      projects.create({ id, data: "allow" }, "owner");
      const chat = (await chats.create({ repo: workspace, model: "home/coder", project: id })).id;
      const preview = show({ "a.md": "hi" }, "document", "a.md", {}, chat).id;
      const made = await share({ preview });
      expect((await visit(made.json.path)).status, id).toBe(200);
      close();
      expect((await visit(made.json.path)).status, id).toBe(404);
      expect((await share({ preview })).status, id).toBe(403);
    }
  });

  it("follows a closed project also for a task and its preview that were given a level of their own", async () => {
    const { projects, run, share, show, visit } = await setup();
    projects.create({ id: "home", data: "allow" }, "owner");
    const task = (await run("open question", { project: "home", data: "allow" })).id;
    const preview = show({ "a.md": "hi" }, "document", "a.md", {}, { task }).id;
    const made = [await share({ task }), await share({ preview })];
    projects.update("home", { data: "local-only" });
    for (const { json } of made) expect((await visit(json.path)).status).toBe(404);
    expect([(await share({ task })).status, (await share({ preview })).status]).toEqual([403, 403]);
  });

  it("refuses a preview marked offline, also when its chat is open", async () => {
    const { share, show } = await setup();
    expect((await share({ preview: show({ "a.md": "hi" }, "document", "a.md", { offline: true }).id })).status).toBe(403);
  });

  it("refuses a preview of a local-only chat, also when the preview is not marked offline", async () => {
    const { share, show } = await setup({ data: "local-only" });
    expect((await share({ preview: show({ "a.md": "hi" }, "document", "a.md").id })).status).toBe(403);
  });

  it("refuses a task with a local-only upload, and one with a level it cannot read", async () => {
    const { run, share, tasks, visit } = await setup();
    const withUpload = async (data: unknown) => {
      const { id } = await run();
      const { json } = await share({ task: id });
      const created = tasks.get(id)!.events.find((e) => e.type === "created")!;
      Object.assign(created, { uploads: [{ id: "u", name: "a.txt", type: "text/plain", kind: "text", size: 1, data }] });
      return { again: (await share({ task: id })).status, old: (await visit(json.path)).status };
    };
    expect(await withUpload("allow")).toEqual({ again: 201, old: 200 });
    for (const data of ["local-only", "secret", undefined]) expect(await withUpload(data), String(data)).toEqual({ again: 403, old: 404 });
  });
});

describe("what a link shows", () => {
  it("is a fixed copy: later changes to the task do not reach it", async () => {
    const { finished, run, share, tasks, visit } = await setup();
    const task = (await run()).id;
    const { json } = await share({ task });
    const before = await (await visit(json.path)).text();
    tasks.message(task, "answer again");
    expect((await finished(task)).result).toBe("A later answer.");
    expect(await (await visit(json.path)).text()).toBe(before);
  });

  it("leaves out the diff, files, checks, branch, steps, models and the chat a coding job came from", async () => {
    const { run, share, tasks, visit, workspace } = await setup();
    const task = await run('Add a greeting\n\nThis job was handed off from the chat "Family". The conversation so far is below:\nOwner:\n| PRIVATE-CHAT-LINE', { skill: "code" });
    expect(task.result).toContain("SECRET-FILE-LINE");
    const other = await run("OTHER-TASK-PROMPT");
    const { json } = await share({ task: task.id });
    const page = await (await visit(json.path)).text();
    expect(page).toContain("Added the greeting.");
    expect(page).toContain("Add a greeting");
    for (const hidden of ["SECRET-FILE-LINE", "greeting.txt", "annex/", "PRIVATE-CHAT-LINE", "Family", "No check was run", "write_file", "home/coder", "OTHER-TASK-PROMPT", other.id, task.id, workspace, tasks.actionsOf(task.id)[0]!.detail, "Files changed"]) expect(page, hidden).not.toContain(hidden);
  });

  it("hides secrets, private addresses and paths of this machine that the answer mentions", async () => {
    const answer = ["Key ghp_" + "0123456789abcdefghijABCDEFGHIJ012345 works.", "Server: http://192.168.1.20:4400/api and 10.1.2.3:11434 and http://localhost:3000/x and https://nas.local/y.", "See /home/someone/notes.md and https://annex.example.com/z.", "DB: postgres://admin:pw1234@db.example.net/x, [2001:db8::5]:80, fe80::1, 203.0.113.9:4400.", "Run C:\\Users\\someone\\run.bat or file:///srv/data/list.txt.", "Docs: https://docs.example.org/guide"].join("\n");
    const { run, share, visit } = await setup({ answer, hosts: [PUBLIC_NAME] });
    const { json } = await share({ task: (await run()).id, title: "Setup" });
    const page = await (await visit(json.path)).text();
    for (const hidden of ["ghp_", "192.168", "10.1.2.3", "localhost", "nas.local", "/home/someone", PUBLIC_NAME, "admin", "db.example.net", "2001:db8", "fe80", "203.0.113", "run.bat", "list.txt"]) expect(page, hidden).not.toContain(hidden);
    expect(page).toContain("https://docs.example.org/guide");
  });

  it("hides a path after a colon and bare local names, and keeps public names and code that look alike", async () => {
    const answer = ["cwd:/home/other/x", "Open box.corp, nas.home:8080 or nas.home.", "Path.home() and https://www.home.example.org/guide and https://docs.example.org:8443/home/start stay."].join("\n");
    const { run, share, visit } = await setup({ answer });
    const page = await (await visit((await share({ task: (await run()).id, title: "Names" })).json.path)).text();
    for (const hidden of ["/home/other", "box.corp", "nas.home"]) expect(page, hidden).not.toContain(hidden);
    for (const kept of ["Path.home()", "https://www.home.example.org/guide", "https://docs.example.org:8443/home/start"]) expect(page).toContain(kept);
  });

  it("hides what only reads whole once comments, dropped tags and quotes are gone", async () => {
    const { share, show, visit } = await setup();
    const html = `<p>192.168.<!-- -->1.5</p><p>10.1.<script>1</script>2.3</p><p>/home/<!-- -->someone/notes</p><p title='token="abcd1234efgh"'>x</p><style>b::after { content: "172.16./* */4.4" }</style><img src="/home/logo.png">`;
    const preview = show({ "index.html": html, "home/logo.png": Buffer.from("PNGDATA") }, "site", "index.html").id;
    const inner = innerPage(await (await visit((await share({ preview })).json.path)).text());
    for (const hidden of ["192.168", "10.1.", "someone", "abcd1234efgh", "172.16"]) expect(inner, hidden).not.toContain(hidden);
    expect(inner).toContain(`data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}`);
  });

  it("keeps a style whole when a single-quoted picture in it holds double quotes", async () => {
    const { share, show, visit } = await setup();
    const html = `<style>b { background: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>') } i { color: teal }</style>`;
    const inner = innerPage(await (await visit((await share({ preview: show({ "index.html": html }, "site", "index.html").id })).json.path)).text());
    expect(inner).toContain(`url("data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22/>") } i { color: teal }`);
  });

  it("cleans an .svg picture: no scripts, outside addresses, comments or private details", async () => {
    const { share, show, visit } = await setup();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="steal()"><!-- HIDDEN-COMMENT --><script>INLINE</script><image href="https://evil.example/t.png"/><text>nas at 192.168.1.5</text><circle r="4"/></svg>`;
    for (const [files, kind, path] of [[{ "a.svg": svg }, "design", "a.svg"], [{ "index.html": '<img src="a.svg">', "a.svg": svg }, "site", "index.html"]] as const) {
      const page = await (await visit((await share({ preview: show(files, kind, path).id })).json.path)).text();
      const picture = Buffer.from(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/.exec(page)![1]!, "base64").toString();
      expect(picture).toContain('<circle r="4"/>');
      for (const hidden of ["onload", "HIDDEN-COMMENT", "INLINE", "evil.example", "192.168.1.5"]) expect(picture, hidden).not.toContain(hidden);
    }
  });

  it("shows markup in an answer or a title as text", async () => {
    const { run, share, visit } = await setup({ answer: '</pre><script>alert(1)</script><img src=x onerror="alert(1)">' });
    const { json } = await share({ task: (await run()).id, title: '</title><script>alert("t")</script>' });
    const page = await (await visit(json.path)).text();
    expect(page).not.toMatch(/<script|<img/i);
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shares a site as one page: its own styles and pictures, no scripts, nothing the page does not use", async () => {
    const { share, show, visit } = await setup();
    const html = `<!doctype html><!-- HIDDEN-COMMENT --><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/">
<link rel="stylesheet" href="css/look.css"><script src="app.js"></script><script>const INLINE = 1;</script>
<body onload="steal()"><h1 style="background:url(https://evil.example/s.png)">Shop "&" more</h1><img src="logo.png" alt="logo"><img src="https://evil.example/t.png"><img src="../preview.json"><img src="notes.txt">
<a href="https://evil.example/">out</a><a href="#top">top</a><a href="javascript:alert(1)">js</a><form action="https://evil.example/"><button formaction="https://evil.example/">x</button></form><iframe src="https://evil.example/"></iframe></body>`;
    const preview = show({ "site/index.html": html, "site/css/look.css": 'h1 { color: teal; background: url("../logo.png") } b { background: url(//evil.example/b.png) }', "site/logo.png": Buffer.from("PNGDATA"), "site/app.js": "APP-CODE", "site/notes.txt": "UNUSED-FILE", "site/database.json": "UNUSED-JSON" }, "site", "site/index.html");
    const { json } = await share({ preview: preview.id });
    const page = await (await visit(json.path)).text();
    const inner = innerPage(page);
    expect(page).toMatch(/<iframe sandbox="" [^>]*srcdoc="/);
    expect(inner).toContain("color: teal");
    const logo = `data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}`;
    expect(inner.split(logo)).toHaveLength(3);
    expect(inner).toContain('href="#top"');
    for (const hidden of ["evil.example", "HIDDEN-COMMENT", "INLINE", "APP-CODE", "UNUSED-FILE", "UNUSED-JSON", "onload", "javascript:", "<script", "<iframe", "<base", "http-equiv", "preview.json", preview.id]) expect(inner, hidden).not.toContain(hidden);
    expect(Buffer.from(page).includes(Buffer.from("UNUSED-JSON").toString("base64"))).toBe(false);
  });

  it("shares a report as text with its sources, without their queries", async () => {
    const { share, show, visit } = await setup();
    const sources = [{ title: "Heat", url: "https://a.example/one?session=abc", read: true }, { title: "Router", url: "http://192.168.0.1/admin", read: false }];
    const { json } = await share({ preview: show({ "r.md": "# Heat\n\nIt works [1]." }, "report", "r.md", { sources }).id });
    const page = await (await visit(json.path)).text();
    for (const shown of ["It works [1].", "Heat", "https://a.example/one", "Router", "not read"]) expect(page).toContain(shown);
    for (const hidden of ["session=abc", "192.168.0.1", "<a "]) expect(page).not.toContain(hidden);
  });

  it("shares a picture inside the page, and refuses a page too big for one", async () => {
    const { share, show, visit } = await setup();
    const { json } = await share({ preview: show({ "a.png": Buffer.from("PNGDATA") }, "design", "a.png").id });
    expect(await (await visit(json.path)).text()).toContain(`<img src="data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}"`);
    const big = await share({ preview: show({ "b.png": Buffer.alloc(6 * 1024 * 1024) }, "design", "b.png").id });
    expect(big.status).toBe(413);
  });

  it("takes up to 1 MB of text, from a task or a file", async () => {
    const most = "a ".repeat(512 * 1024);
    for (const [text, status] of [[most, 201], [`${most}a`, 413]] as const) {
      const { run, share, show } = await setup({ answer: `${text.slice(0, -1)}b` });
      expect((await share({ task: (await run()).id })).status).toBe(status);
      expect((await share({ preview: show({ "a.md": text }, "document", "a.md").id })).status).toBe(status);
    }
  });
});

describe("misusing a link", () => {
  it("opens nothing else: not as a token, a cookie, another method or a path below it", async () => {
    const { run, share, visit } = await setup();
    const task = (await run()).id;
    const { json } = await share({ task });
    const token = json.path.split("/").pop();
    const opened = await visit(json.path);
    expect(opened.headers.get("set-cookie")).toBeNull();
    for (const path of ["/api/tasks", `/api/tasks/${task}`, "/api/shares", "/api/chats", "/api/info", "/api/events", `/api/tasks/${task}/diff`]) {
      expect((await visit(path, { authorization: `Bearer ${token}` })).status, path).toBe(401);
      expect((await visit(path, { cookie: `annex_session=${token}` })).status, path).toBe(401);
      expect((await visit(`${path}?token=${token}`)).status, path).toBe(401);
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await visit(json.path, {}, method)).status, method).toBe(401);
    for (const below of ["/", "/tasks", "/../../tasks", "/%2e%2e/%2e%2e/tasks", "%2f..%2f..%2ftasks"]) expect([401, 404], below).toContain((await visit(`${json.path}${below}`)).status);
  });

  it("gives a wrong, an ended and a revoked link the same answer", async () => {
    const { clock, run, send, share, visit } = await setup();
    const task = (await run()).id;
    const [revoked, ended] = [await share({ task }), await share({ task, days: 1 })];
    expect((await send("DELETE", `/api/shares/${revoked.json.share.id}`)).status).toBe(200);
    const afterRevoking = await pageOf(await visit(revoked.json.path));
    clock.now += DAY;
    const answers = [afterRevoking, await pageOf(await visit(ended.json.path)), await pageOf(await visit(`/api/shared/${WRONG}`)), await pageOf(await visit("/api/shared/short")), await pageOf(await visit("/api/shared/%00")), await pageOf(await visit(`/api/shared/${ended.json.share.id}`))];
    expect(answers[0]!.status).toBe(404);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it("ends to the second, deletes the copy, and stays ended after a restart", async () => {
    const { clock, dataDir, restart, run, send, share, visit } = await setup();
    const task = (await run()).id;
    const [short, long] = [await share({ task, days: 1 }), await share({ task, days: 2 })];
    clock.now += DAY - 1;
    expect((await visit(short.json.path)).status).toBe(200);
    clock.now += 1;
    expect((await visit(short.json.path)).status).toBe(404);
    expect(readdirSync(join(dataDir, "shares"))).toHaveLength(1);
    restart();
    expect((await visit(short.json.path)).status).toBe(404);
    expect((await visit(long.json.path)).status).toBe(200);
    await send("DELETE", `/api/shares/${long.json.share.id}`);
    restart();
    expect((await visit(long.json.path)).status).toBe(404);
    expect(readdirSync(join(dataDir, "shares"))).toEqual([]);
  });

  it("does not trust a stored link whose dates were changed to outlast the limit", async () => {
    const { dataDir, restart, run, share, visit } = await setup();
    const { json } = await share({ task: (await run()).id });
    const file = join(dataDir, "shares", `${json.share.id}.json`);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    for (const expires of ["2099-01-01T00:00:00.000Z", "never", undefined]) {
      writeFileSync(file, JSON.stringify({ ...stored, expires }));
      restart();
      expect((await visit(json.path)).status, String(expires)).toBe(404);
    }
  });

  it("ends when the task is rejected or the preview is deleted", async () => {
    const { chat1, previews, run, share, show, tasks, visit } = await setup();
    const task = (await run()).id;
    const ofTask = await share({ task });
    const ofPreview = await share({ preview: show({ "a.md": "hi" }, "document", "a.md").id });
    tasks.reject(task);
    previews.removeChat(chat1);
    expect([(await visit(ofTask.json.path)).status, (await visit(ofPreview.json.path)).status]).toEqual([404, 404]);
  });

  it("limits tries per visitor before looking the link up, and in all", async () => {
    const { clock, run, share, visit } = await setup({ hosts: [PUBLIC_NAME] });
    const { json } = await share({ task: (await run()).id });
    const from = (ip: string, path = `/api/shared/${WRONG}`) => visit(path, { "x-forwarded-for": `1.1.1.1, ${ip}` });
    for (let i = 0; i < 30; i++) expect((await from("7.7.7.7")).status).toBe(404);
    const [wrong, right] = [await pageOf(await from("7.7.7.7")), await pageOf(await from("7.7.7.7", json.path))];
    expect(right.status).toBe(429);
    expect(right.headers["retry-after"]).toBe("60");
    expect(right).toEqual(wrong);
    expect((await from("8.8.8.8", json.path)).status).toBe(200);
    for (let i = 0; i < 300; i++) await from(`9.9.${i % 250}.${i}`);
    expect((await from("8.8.4.4", json.path)).status).toBe(429);
    clock.now += 60_000;
    expect((await from("7.7.7.7", json.path)).status).toBe(200);
  });

  it("counts tries by the address a visitor connects from, whatever the visitor's headers say", async () => {
    const { run, share, visit } = await setup({ hosts: [PUBLIC_NAME] });
    const { json } = await share({ task: (await run()).id });
    const from = (socket: string, claimed: string) => visit(json.path, { "x-forwarded-for": claimed }, "GET", socket);
    for (let i = 0; i < 30; i++) expect((await from("7.7.7.7", `9.9.9.${i}`)).status).toBe(200);
    expect((await from("7.7.7.7", "9.9.9.99")).status).toBe(429);
    expect((await from("8.8.8.8", "9.9.9.99")).status).toBe(200);
  });

  it("refuses a request over 16 KB", async () => {
    const { run, share } = await setup();
    const task = (await run()).id;
    expect((await share({ task, title: "x".repeat(16 * 1024) })).status).toBe(413);
    expect((await share({ task, title: "x".repeat(15 * 1024) })).status).toBe(201);
  });

  it("refuses a 101st link until one is revoked", async () => {
    const { run, send, share } = await setup();
    const task = (await run()).id;
    const first = await share({ task });
    for (let i = 1; i < 100; i++) expect((await share({ task })).status).toBe(201);
    expect((await share({ task })).status).toBe(409);
    await send("DELETE", `/api/shares/${first.json.share.id}`);
    expect((await share({ task })).status).toBe(201);
  });

  it("is sent with a strict policy, no referrer and no cache, also when it is wrong", async () => {
    const { run, share, show, visit } = await setup();
    const text = await share({ task: (await run()).id });
    const site = await share({ preview: show({ "index.html": "<h1>x</h1>" }, "site", "index.html").id });
    for (const path of [text.json.path, site.json.path, `/api/shared/${WRONG}`]) {
      const { headers } = await visit(path);
      const policy = headers.get("content-security-policy")!;
      for (const rule of ["default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) expect(policy.split("; "), path).toContain(rule);
      expect(policy).toMatch(/(^|; )sandbox($|;)/);
      expect(policy).not.toMatch(/script-src|connect-src|https?:|\*/);
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      expect(headers.get("cache-control")).toBe("no-store");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    expect((await visit(text.json.path)).headers.get("content-security-policy")).not.toContain("unsafe-inline");
  });

  it("still answers only the core's own names, and nobody through a proxy with auth off", async () => {
    const { run, share, visit } = await setup();
    const { json } = await share({ task: (await run()).id });
    expect((await visit(json.path, { host: "evil.example" })).status).toBe(403);
    const open = await setup({ auth: "off" });
    const local = await open.share({ task: (await open.run()).id });
    expect((await open.visit(local.json.path)).status).toBe(200);
    expect((await open.visit(local.json.path, { "x-forwarded-for": "7.7.7.7" })).status).toBe(403);
  });
});

describe("where a link opens", () => {
  it("says plainly that it opens only on this computer when the core has no other name", async () => {
    const { run, send, share } = await setup();
    const { json } = await share({ task: (await run()).id });
    expect(json.url).toBe(`${LOCAL}${json.path}`);
    expect(json.reach).toEqual({ elsewhere: false, note: expect.stringMatching(/only on this computer/) });
    expect(((await (await send("GET", "/api/shares")).json()) as { reach: unknown }).reach).toEqual(json.reach);
  });

  it("follows a name added while the core runs", async () => {
    const { cfg, run, share } = await setup();
    const task = (await run()).id;
    expect((await share({ task })).json.reach.elsewhere).toBe(false);
    cfg.server.allowedHosts.push(PUBLIC_NAME);
    const { json } = await share({ task });
    expect([json.reach.elsewhere, json.url]).toEqual([true, `https://${PUBLIC_NAME}${json.path}`]);
  });

  it("uses the public name when there is one, whichever way the owner came in", async () => {
    const { run, send, share } = await setup({ hosts: [PUBLIC_NAME] });
    const task = (await run()).id;
    const { json } = await share({ task });
    expect(json.url).toBe(`https://${PUBLIC_NAME}${json.path}`);
    expect(json.reach).toEqual({ elsewhere: true, note: expect.stringContaining(PUBLIC_NAME) });
    const through = (await (await send("POST", "/api/shares", { task }, { host: PUBLIC_NAME, "x-forwarded-proto": "https" })).json()) as { url: string };
    expect(through.url).toMatch(new RegExp(`^https://${PUBLIC_NAME}/api/shared/`));
  });
});
