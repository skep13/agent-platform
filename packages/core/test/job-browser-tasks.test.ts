import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { findChrome } from "../src/browser.js";
import { normalizeConfig } from "../src/config.js";
import { DEFAULT_JOB_BROWSER, type JobBrowserSettings } from "../src/job-browser-policy.js";
import type { ChatFn, Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { PreviewStore } from "../src/previews.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type Task, type TaskEvent } from "../src/tasks.js";
import { closers, closeWorlds, lookup, page, processesWith, profilesIn, PublicLoopback, TIMEOUT_MS, until, web, type Pages } from "./job-browser-world.js";

afterEach(closeWorlds);
afterAll(() => rmSync(PROFILES, { recursive: true, force: true }));

const A_DAY_MS = 86_400_000;
const HOST = "127.0.0.1:4400";
const FAKE_CHROME = "/no/such/chrome";
const PROFILES = mkdtempSync(join(tmpdir(), "annex-browser-tasks-profiles-"));
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-browser-tasks-${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
const call = (name: string, args: Record<string, unknown> = {}): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });
const say = (content: string): Turn => ({ content, toolCalls: [] });

interface Setup {
  settings?: Partial<JobBrowserSettings>;
  chrome?: string | undefined;
  vision?: boolean;
  steps?: Turn[];
  level?: string;
}

async function core({ settings = { enabled: true }, vision = false, steps = [], level, ...rest }: Setup = {}) {
  const chrome = "chrome" in rest ? rest.chrome : FAKE_CHROME;
  const workspace = tmp("repo");
  git(workspace, "init", "-q", "-b", "main");
  writeFileSync(join(workspace, "README.md"), "hi\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "start");
  const asked: TurnRequest[] = [];
  const replies = [...steps];
  const turn: TurnFn = async (req) => {
    asked.push({ ...req, messages: [...req.messages] });
    return replies.shift() ?? say("Done.");
  };
  const chat: ChatFn = async () => '{"verdict":"approve","reason":"x"}';
  const cfg = normalizeConfig({ server: { auth: "token" }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9, ...(vision ? { vision: true } : {}), ...(level ? { data: level } : {}) } } });
  const registry = new Registry(cfg, async () => ["coder"]);
  await registry.refresh();
  const data = tmp("data");
  const auth = new Auth(data);
  const browser = { settings: { ...DEFAULT_JOB_BROWSER, ...settings }, chrome, profiles: PROFILES, lookup, rules: new PublicLoopback() };
  const tasks = new TaskStore(registry, chat, data, DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [], previews: new PreviewStore(join(data, "previews")), browser });
  closers.push(() => tasks.close());
  const app = createApp(cfg, registry, tasks, auth);
  const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const phone = auth.createToken("phone").token;
  const ask = (path: string, body?: unknown, token = owner) =>
    app.fetch(new Request(`http://${HOST}${path}`, { method: body === undefined ? "GET" : "POST", headers: { host: HOST, authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const start = async (over: Record<string, unknown> = {}, token = owner) => {
    const res = await ask("/api/tasks", { prompt: "look at the shop", skill: "code", interactive: true, browser: { sites: ["shop.example"] }, ...over }, token);
    return { status: res.status, body: (await res.json()) as Task & { error?: string } };
  };
  const ended = async (id: string): Promise<Task> => {
    await until(() => !["queued", "running"].includes(tasks.get(id)!.status), "the task to end", 40_000);
    return tasks.get(id)!;
  };
  const toolNames = () => (asked[0]?.tools ?? []).map((tool) => tool.name).filter((name) => name.startsWith("browser_"));
  return { ask, asked, ended, owner, phone, registry, replies, start, tasks, toolNames };
}

const events = <T extends TaskEvent["type"]>(task: Task, type: T) => task.events.filter((e): e is Extract<TaskEvent, { type: T }> => e.type === type);
const browserOf = (env: { tasks: TaskStore }, id: string) => (env.tasks as unknown as { browsers: Map<string, { end: (reason: string) => void }> }).browsers.get(id)!;
const nextQuestion = async (tasks: TaskStore, id: string) => {
  const open = () => events(tasks.get(id)!, "approval").at(-1);
  await until(() => open() !== undefined, "a question", 40_000);
  return open()!;
};

describe("who may give a job a browser", () => {
  it("nobody, until the owner turns it on", async () => {
    const off = await core({ settings: {} });
    const refused = await off.start();
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("browser.jobs.enabled") } });
    expect((await (await core({ chrome: undefined })).start()).body.error).toContain("no Chrome or Chromium");
  });

  it("only the owner's token, for a coding job that may use the network, on a model that uses the core's tools", async () => {
    const on = await core();
    expect((await on.start({}, on.phone)).status).toBe(403);
    expect((await on.start({ skill: undefined })).body.error).toContain('give skill "code"');
    for (const tier of ["read-only", "workspace-write"]) expect((await on.start({ tier })).status, tier).toBe(400);
    expect((await on.start({ browser: { sites: ["localhost"] } })).status).toBe(400);
    expect((await on.start({ browser: true })).status).toBe(400);
    expect(on.tasks.list()).toEqual([]);
  });

  it("gives the tools only to the job that asked for them", async () => {
    const on = await core();
    const { body } = await on.start({ browser: undefined });
    await on.ended(body.id);
    expect(on.toolNames()).toEqual([]);
    expect(on.asked[0]!.messages[0]!.content).toContain("You cannot open web pages here");
    const other = await core();
    await other.ended((await other.start()).body.id);
    expect(other.toolNames().sort()).toEqual(["browser_click", "browser_open", "browser_read", "browser_save", "browser_scroll", "browser_type"]);
    expect(other.asked[0]!.messages[0]!.content).not.toContain("You cannot open web pages here");
  });

  it("offers pictures only to a model that can see", async () => {
    const seeing = await core({ vision: true });
    await seeing.ended((await seeing.start()).body.id);
    expect(seeing.toolNames()).toContain("browser_picture");
  });

  it("never hands a job with a browser to a subscription, which runs its own tools", async () => {
    const on = await core();
    const picked = vi.spyOn(on.registry, "pickTaskWorker");
    const mayBeSubscription = async (over: Record<string, unknown>) => {
      picked.mockClear();
      await on.ended((await on.start(over)).body.id);
      return new Set(picked.mock.calls.map(([, withSubscriptions]) => withSubscriptions));
    };
    expect(await mayBeSubscription({ browser: undefined })).toEqual(new Set([true]));
    expect(await mayBeSubscription({})).toEqual(new Set([false]));
  });

  it("takes the browser away from a job a named token has written in", async () => {
    const on = await core();
    const { id } = (await on.start()).body;
    await on.ended(id);
    on.asked.splice(0);
    expect((await on.ask(`/api/tasks/${id}/message`, { note: "open my bank" }, on.phone)).status).toBeLessThan(300);
    await until(() => on.asked.length > 0, "the revision");
    await on.ended(id);
    expect(on.toolNames()).toEqual([]);
  });
});

describe("the settings of a job's browser", () => {
  const jobs = (given: unknown) => normalizeConfig({ browser: { jobs: given } }).browser.jobs;
  it("are off with limits by default, and refuse what is not a limit", () => {
    expect(normalizeConfig({}).browser.jobs).toEqual({ enabled: false, pages: 50, minutes: 15, memoryMB: 1500, megabytes: 200 });
    expect(jobs({ enabled: true, pages: 5 })).toMatchObject({ enabled: true, pages: 5, minutes: 15 });
    for (const bad of [{ enabled: "yes" }, { pages: 0 }, { minutes: -1 }, { memoryMB: 1.5 }, { megabytes: 1e9 }, { colour: "red" }]) expect(() => jobs(bad), JSON.stringify(bad)).toThrow(/browser\.jobs/);
  });
});

describe.runIf(Boolean(findChrome()))("a job with a browser, with real Chrome", { timeout: TIMEOUT_MS }, () => {
  const real = async (pages: Pages, over: Setup = {}) => {
    const sites = await web(pages);
    const env = await core({ chrome: findChrome(), ...over });
    closers.push(sites.close);
    return { ...sites, ...env, at: (path: string) => `http://shop.example:${sites.outside.port}${path}` };
  };

  it("puts each page on the timeline, serves its picture to the owner alone, and asks for a press at the publish tier", async () => {
    const env = await real({ "shop.example/": page(`<button onclick="fetch('/bought', { method: 'POST' })">Buy</button>`), "shop.example/bought": "ok" });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_click", { n: 1 }), call("browser_click", { n: 1 }));
    const { id } = (await env.start()).body;
    const first = await nextQuestion(env.tasks, id);
    expect(first).toMatchObject({ command: `browser on ${env.at("/")} click "Buy"`, tier: "publish" });
    expect(events(env.tasks.get(id)!, "browser")).toMatchObject([{ phase: "page", address: env.at("/"), title: "Shop" }]);
    const picture = await env.ask(`/api/tasks/${id}/browser/picture`);
    expect([picture.status, picture.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    expect(Buffer.from(await picture.arrayBuffer()).subarray(0, 2).toString("hex")).toBe("ffd8");
    expect((await env.ask(`/api/tasks/${id}/browser/picture`, undefined, env.phone)).status).toBe(403);
    expect((await env.ask(`/api/tasks/${id}/approvals/${first.id}`, { decision: "once" }, env.phone)).status).toBe(403);
    expect(env.outside.asked).toEqual(["GET shop.example/"]);
    await env.ask(`/api/tasks/${id}/approvals/${first.id}`, { decision: "always" });
    await until(() => events(env.tasks.get(id)!, "approval").length === 2, "the question about what the page sends", 40_000);
    const sending = events(env.tasks.get(id)!, "approval")[1]!;
    expect(sending).toMatchObject({ command: `browser send POST to ${env.at("/bought")}, cookies: no`, tier: "publish" });
    expect(env.outside.asked).not.toContain("POST shop.example/bought");
    await env.ask(`/api/tasks/${id}/approvals/${sending.id}`, { decision: "always" });
    await until(() => events(env.tasks.get(id)!, "approval").length === 3, "the question about the second press", 40_000);
    expect(env.outside.asked).toContain("POST shop.example/bought");
    await env.ask(`/api/tasks/${id}/approvals/${(await nextQuestion(env.tasks, id)).id}`, { decision: "deny" });
    await env.ended(id);
    expect(env.outside.asked.filter((line) => line.startsWith("POST"))).toHaveLength(1);
    expect(env.tasks.actionsOf(id).filter((a) => a.action.startsWith("browser")).every((a) => a.tier === "publish")).toBe(true);
    await until(() => profilesIn(PROFILES).length === 0, "the profile to go");
    expect((await env.ask(`/api/tasks/${id}/browser/picture`)).status).toBe(404);
  });

  it("asks before a listed site's address when the job is local-only, and not otherwise", async () => {
    const pages = { "shop.example/": page("<p>Forty engines</p>") };
    const env = await real(pages, { level: "local-only" });
    env.replies.push(call("browser_open", { url: env.at("/?q=1") }));
    const { id } = (await env.start({ data: "local-only" })).body;
    expect(await nextQuestion(env.tasks, id)).toMatchObject({ command: `browser open ${env.at("/?q=1")}`, tier: "publish" });
    expect(env.outside.asked).toEqual([]);
    await env.ask(`/api/tasks/${id}/stop`, {});
    const free = await real(pages);
    free.replies.push(call("browser_open", { url: free.at("/") }));
    expect(events(await free.ended((await free.start()).body.id), "approval")).toEqual([]);
  });

  const STOPPED_WITHIN_MS = 1_000;
  const LATER_MS = 1_500;
  const ON_ITS_WAY_MS = 250;
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const isGone = () => processesWith(PROFILES).length === 0;
  const expectNothingMore = async (env: Awaited<ReturnType<typeof real>>, id: string, stop: () => unknown) => {
    const stoppedAt = Date.now();
    await stop();
    await until(isGone, "Chrome to be gone", STOPPED_WITHIN_MS);
    expect(Date.now() - stoppedAt).toBeLessThan(STOPPED_WITHIN_MS);
    // What Chrome had sent before it ended can still be on its way to the server.
    await pause(ON_ITS_WAY_MS);
    const [sent, questions] = [env.outside.asked.length, events(env.tasks.get(id)!, "approval").length];
    await pause(LATER_MS);
    expect(env.outside.asked).toHaveLength(sent);
    expect(events(env.tasks.get(id)!, "approval")).toHaveLength(questions);
    await until(() => profilesIn(PROFILES).length === 0, "the profile to go");
  };

  it("closes the browser at once when the job is stopped while a page loads", async () => {
    const env = await real({ "shop.example/": page(`<script>setInterval(() => fetch("/more"), 50)</script><img src="/never">`), "shop.example/more": "ok", "shop.example/never": { waitMs: 60_000 } });
    env.replies.push(call("browser_open", { url: env.at("/") }));
    const { id } = (await env.start()).body;
    await until(() => env.outside.asked.filter((line) => line.endsWith("/more")).length > 5, "the page to be busy", 40_000);
    await expectNothingMore(env, id, () => env.ask(`/api/tasks/${id}/stop`, {}));
  });

  it("asks and sends nothing more when the job is stopped after a press the owner allowed", async () => {
    const env = await real({ "shop.example/": page(`<button onclick="fetch('/pressed'); setTimeout(() => fetch('/later', { method: 'POST' }), 500)">Buy</button>`), "shop.example/pressed": "ok", "shop.example/later": "ok" });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_click", { n: 1 }));
    const { id } = (await env.start()).body;
    await env.ask(`/api/tasks/${id}/approvals/${(await nextQuestion(env.tasks, id)).id}`, { decision: "once" });
    await until(() => env.outside.asked.includes("GET shop.example/pressed"), "the press");
    await expectNothingMore(env, id, () => env.ask(`/api/tasks/${id}/stop`, {}));
    expect(events(env.tasks.get(id)!, "approval")).toHaveLength(1);
  });

  it.each([
    ["the owner stops the job", (env: Awaited<ReturnType<typeof real>>, id: string) => env.ask(`/api/tasks/${id}/stop`, {}), "stopped"],
    ["the core closes", (env: Awaited<ReturnType<typeof real>>) => env.tasks.close(), "stopped"],
    ["the browser reaches a limit", (env: Awaited<ReturnType<typeof real>>, id: string) => browserOf(env, id).end("a limit"), "nobody (what asked is closed)"],
  ])("refuses a question about a request, and sends nothing, when %s", async (_when, stop, who) => {
    const env = await real({ "shop.example/": page(`<button onclick="fetch('/bought', { method: 'POST' })">Buy</button>`), "shop.example/bought": "ok" });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_click", { n: 1 }));
    const { id } = (await env.start()).body;
    await env.ask(`/api/tasks/${id}/approvals/${(await nextQuestion(env.tasks, id)).id}`, { decision: "once" });
    await until(() => events(env.tasks.get(id)!, "approval").length === 2, "the question about the request", 40_000);
    const waiting = events(env.tasks.get(id)!, "approval")[1]!;
    await expectNothingMore(env, id, () => stop(env, id));
    expect((await env.ask(`/api/tasks/${id}/approvals/${waiting.id}`, { decision: "once" })).status).toBe(404);
    expect(env.tasks.actionsOf(id).filter((a) => a.action === "answer").at(-1)).toMatchObject({ who, result: "denied" });
    expect(env.outside.asked.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("puts no question to the owner for a job that is over, whatever asks it", { timeout: 30_000 }, async () => {
    const env = await core();
    const { id } = (await env.start()).body;
    const task = await env.ended(id);
    const { askOwner } = env.tasks as unknown as { askOwner: (task: Task, signal: AbortSignal, req: object, asker: string, jailed: boolean, withdrawn?: { signal: AbortSignal; why: string }) => Promise<boolean> };
    const late = { command: "npm publish", reason: "late", tier: "publish" };
    const answers = [
      askOwner.call(env.tasks, task, AbortSignal.abort(), late, "worker", false),
      askOwner.call(env.tasks, task, new AbortController().signal, late, "worker", false, { signal: AbortSignal.abort(), why: "closed" }),
    ];
    expect(events(task, "approval")).toEqual([]);
    expect(await Promise.all(answers)).toEqual([false, false]);
  });

  it("has ended a stopped job's work before it answers the questions that waited", { timeout: 30_000 }, async () => {
    const env = await core({ steps: [call("run_command", { command: "npm publish" })] });
    const { id } = (await env.start()).body;
    await nextQuestion(env.tasks, id);
    const { pending, running } = env.tasks as unknown as { pending: Map<string, { resolve: (...answer: unknown[]) => void }>; running: Map<string, AbortController> };
    const [{ signal }, question] = [running.get(id)!, [...pending.values()][0]!];
    const answer = question.resolve;
    const wasEnded: boolean[] = [];
    question.resolve = (...given) => (wasEnded.push(signal.aborted), answer(...given));
    pending.set("kept", { ...question, resolve: question.resolve });
    await env.ask(`/api/tasks/${id}/stop`, {});
    pending.delete("kept");
    expect(wasEnded).toEqual([true]);
  });

  it("closes the browser when the job's token budget is used up, before the job counts as over", async () => {
    const env = await real({ "shop.example/": page("<p>Shop</p>") });
    env.replies.push({ ...call("browser_open", { url: env.at("/") }), usage: { inputTokens: 90, outputTokens: 20 } });
    const { id } = (await env.start({ budget: { tokens: 100 } })).body;
    const task = await env.ended(id);
    expect(events(task, "browser")).toHaveLength(1);
    expect(env.asked).toHaveLength(1);
    expect([isGone(), profilesIn(PROFILES)]).toEqual([true, []]);
  });

  it("closes the browser when the job's time is used up, before the job counts as over", async () => {
    const env = await real({ "shop.example/": page("<button>Buy</button>") });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_click", { n: 1 }), call("browser_read"));
    const { id } = (await env.start()).body;
    const question = await nextQuestion(env.tasks, id);
    const realNow = Date.now.bind(Date);
    // The day passes while the model works: the time a question is open does not count.
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + (env.asked.length > 2 ? A_DAY_MS : 0));
    try {
      await env.ask(`/api/tasks/${id}/approvals/${question.id}`, { decision: "deny" });
      expect((await env.ended(id)).result).toContain("ran out of time");
      expect([isGone(), profilesIn(PROFILES), env.asked.length]).toEqual([true, [], 3]);
    } finally {
      clock.mockRestore();
    }
  });

  it("counts a page it opened as read when a report names it, and hands a picture to a model that sees", async () => {
    const env = await real({ "shop.example/": page("<p>Forty engines</p>") }, { vision: true });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_picture"), call("show_preview", { kind: "report", title: "Notes", path: "README.md", sources: [{ url: env.at("/") }, { url: "https://a.example/one" }] }));
    const { id } = (await env.start()).body;
    const task = await env.ended(id);
    expect(events(task, "preview")[0]!.preview.sources!.map((s) => s.read)).toEqual([true, false]);
    const withPicture = env.asked[2]!.messages.at(-1)!;
    expect(withPicture.role === "user" && withPicture.images?.[0]?.mediaType).toBe("image/jpeg");
  });
});
