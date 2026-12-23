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
    expect(sending).toMatchObject({ command: `browser send POST to ${env.at("/bought")}`, tier: "publish" });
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

  it("closes the browser when the job is stopped in the middle of a question", async () => {
    const env = await real({ "shop.example/": page("<button>Buy</button>") });
    env.replies.push(call("browser_open", { url: env.at("/") }), call("browser_click", { n: 1 }));
    const { id } = (await env.start()).body;
    await nextQuestion(env.tasks, id);
    expect(profilesIn(PROFILES)).toHaveLength(1);
    expect((await env.ask(`/api/tasks/${id}/stop`, {})).status).toBeLessThan(300);
    await until(() => profilesIn(PROFILES).length === 0, "the profile to go");
    await until(() => processesWith(PROFILES).length === 0, "Chrome to be gone", 2_000);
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
