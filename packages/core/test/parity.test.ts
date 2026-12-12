import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssistant } from "../src/assistant.js";
import { ChatService } from "../src/chat-service.js";
import { normalizeConfig } from "../src/config.js";
import { importHermes } from "../src/import-hermes.js";
import { listPending, readMemory, writeMemory } from "../src/knowledge.js";
import type { TurnFn } from "../src/llm.js";
import { forgetTool, scheduleTools } from "../src/owner-tools.js";
import { Registry } from "../src/registry.js";
import { Scheduler } from "../src/schedules.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";
import { DEFAULT_COMMAND_POLICY, type ToolContext } from "../src/tools.js";
import { createSearchTool, htmlToText, parseDuckDuckGo, parseSearx } from "../src/tools-extra.js";

const tmp = () => mkdtempSync(join(tmpdir(), "annex-parity-"));
const ctx = (approve?: ToolContext["approve"]): ToolContext => ({ root: tmp(), policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000, approve });
const yes: ToolContext["approve"] = async () => true;

describe("web_search", () => {
  const ddg = `
    <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=x">First <b>hit</b></a>
    <a class="result__snippet" href="#">About &#x27;a&#x27; and &amp; more</a></div>
    <div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Advert</a><a class="result__snippet">buy</a></div>
    <div class="result"><a class="result__a" href="https://example.com/b">Second</a></div>`;

  it("reads DuckDuckGo results, follows its redirect links and drops adverts", () => {
    expect(parseDuckDuckGo(ddg)).toEqual([
      { title: "First hit", url: "https://example.org/a", snippet: "About 'a' and & more" },
      { title: "Second", url: "https://example.com/b", snippet: "" },
    ]);
  });

  it("reads SearXNG results and keeps only web addresses", () => {
    expect(parseSearx({ results: [{ title: "A", url: "https://a.test", content: "x" }, { title: "B", url: "javascript:alert(1)" }] })).toEqual([{ title: "A", url: "https://a.test", snippet: "x" }]);
  });

  it("decodes numeric character codes in page text", () => {
    expect(htmlToText("it&#39;s &#x2014; ok")).toBe("it's — ok");
  });

  it("asks the owner, then searches", async () => {
    const asked: string[] = [];
    const fetchFn = (async () => new Response(ddg)) as unknown as typeof fetch;
    const tool = createSearchTool(fetchFn, undefined);
    const r = await tool.run({ query: "annex" }, ctx(async (q) => (asked.push(q.command), true)));
    expect(asked).toEqual(["search annex"]);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("https://example.org/a");
  });

  it("does nothing without an owner's yes", async () => {
    let fetched = false;
    const fetchFn = (async () => ((fetched = true), new Response(ddg))) as unknown as typeof fetch;
    const tool = createSearchTool(fetchFn, undefined);
    expect((await tool.run({ query: "x y" }, ctx())).ok).toBe(false);
    expect((await tool.run({ query: "x y" }, ctx(async () => false))).ok).toBe(false);
    expect(fetched).toBe(false);
  });

  it("uses a SearXNG server when one is set", async () => {
    let url = "";
    const fetchFn = (async (u: URL) => ((url = String(u)), Response.json({ results: [{ title: "T", url: "https://t.test", content: "c" }] }))) as unknown as typeof fetch;
    const r = await createSearchTool(fetchFn, "http://searx.local:8888").run({ query: "a b" }, ctx(yes));
    expect(url).toBe("http://searx.local:8888/search?q=a+b&format=json");
    expect(r.output).toContain("https://t.test");
  });
});

describe("owner tools", () => {
  it("forget removes matching notes only", async () => {
    const home = tmp();
    writeMemory(home, "- likes tea\n- works on Annex\n- tea is green\n");
    const r = await forgetTool(home).run({ text: "TEA" }, ctx());
    expect(r.output).toContain("2 notes");
    expect(readMemory(home)).toBe("- works on Annex\n");
    expect((await forgetTool(home).run({ text: "ab" }, ctx())).ok).toBe(false);
  });

  it("schedule_job takes weekday names, and needs a yes for full access", async () => {
    const s = new Scheduler(tmp(), async () => ({ chat: "c" }));
    const [add, list, cancel] = scheduleTools(s);
    expect((await add!.run({ name: "news", prompt: "summarise", every: "weekly", day: "Monday", time: "08:00" }, ctx(yes))).ok).toBe(true);
    expect(s.list()[0]).toMatchObject({ access: "read", day: 1 });
    expect((await add!.run({ name: "fix", prompt: "fix it", every: "daily", time: "09:00", access: "full" }, ctx())).ok).toBe(false);
    expect((await add!.run({ name: "fix", prompt: "fix it", every: "daily", time: "09:00", access: "full" }, ctx(async () => false))).ok).toBe(false);
    expect((await add!.run({ name: "fix", prompt: "fix it", every: "daily", time: "09:00", access: "full" }, ctx(yes))).ok).toBe(true);
    expect((await list!.run({}, ctx())).output).toContain("Monday at 08:00");
    await cancel!.run({ id: s.list()[0]!.id }, ctx());
    expect(s.list().map((j) => j.name)).toEqual(["fix"]);
  });

  it("schedule_job asks the owner every time, for any job, and makes nothing on a no", async () => {
    const { rememberable } = await import("../src/chat.js");
    const s = new Scheduler(tmp(), async () => ({ chat: "c" }));
    const [add] = scheduleTools(s);
    const jobs = [
      { name: "news", prompt: "summarise", every: "daily", time: "08:00" },
      { name: "watch", prompt: "look", every: "minutes", minutes: 30, access: "ask", sites: ["example.com"] },
      { name: "news", prompt: "summarise", every: "daily", time: "08:00", web_search: true },
      { name: "on-push", prompt: "review", every: "hook" },
    ];
    for (const job of jobs) {
      expect((await add!.run(job, ctx())).ok).toBe(false);
      expect((await add!.run(job, ctx(async () => false))).ok).toBe(false);
    }
    expect(s.list()).toEqual([]);
    const asked: { command: string; reason: string }[] = [];
    for (const job of jobs) expect((await add!.run(job, ctx(async (q) => (asked.push(q), true)))).ok).toBe(true);
    expect(asked).toHaveLength(jobs.length);
    expect(asked.every((q) => !rememberable(q.command))).toBe(true);
    expect(asked[1]!.reason).toContain("may read example.com");
    expect(asked[2]!.reason).toContain("may search the web");
    expect(asked[3]!.reason).toContain("webhook");
  });

  it("are offered in chats the owner is in, never in unattended ones", async () => {
    const seen: string[][] = [];
    const turn: TurnFn = async (req) => (seen.push((req.tools ?? []).map((t) => t.name)), { content: "ok", toolCalls: [] });
    const reg = new Registry(normalizeConfig({ providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } }), async () => ["m"]);
    await reg.refresh();
    const home = tmp();
    const folder = tmp();
    execFileSync("git", ["init", "-q", folder]);
    execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    let scheduler: Scheduler | undefined;
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => folder, ownerTools: () => (scheduler ? [forgetTool(home), ...scheduleTools(scheduler)] : []) });
    const a = createAssistant(chats, home, () => folder);
    scheduler = a.scheduler;
    const mine = await chats.create({ repo: folder, anyFolder: true });
    await chats.ask(mine.id, "hi");
    const job = a.scheduler.add({ name: "j", prompt: "look", every: "daily", time: "09:00" });
    await a.scheduler.fire(job.id);
    expect(seen[0]).toEqual(expect.arrayContaining(["forget", "schedule_job", "web_search"]));
    expect(seen[1]).not.toContain("forget");
    expect(seen[1]).not.toContain("schedule_job");
  });
});

describe("webhook jobs", () => {
  function setup() {
    const turn: TurnFn = async (req) => ({ content: `got: ${req.messages.at(-1)?.content}`, toolCalls: [] });
    const home = tmp();
    const folder = tmp();
    const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "h", baseUrl: "http://h.test/v1" }], models: { "h/m": { roles: ["worker"], skills: ["code"] } } });
    const reg = new Registry(cfg, async () => ["m"]);
    const chats = new ChatService({ registry: reg, turn, home, sandboxDir: join(home, "s"), repos: () => [], resolveRepo: () => null });
    const a = createAssistant(chats, home, () => folder);
    const app = createApp(cfg, reg, new TaskStore(reg, async () => "x", null), undefined, chats, { ...a, home });
    return { reg, a, app, chats };
  }

  it("never run on a timer, and run with the posted text as data when the secret matches", async () => {
    const { reg, a, app, chats } = setup();
    await reg.refresh();
    const job = a.scheduler.add({ name: "on push", prompt: "summarise the push", every: "hook" });
    expect(job.hook).toMatch(/^[0-9a-f]{48}$/);
    expect(job.next > "9000").toBe(true);
    expect(await Promise.all(a.scheduler.tick())).toEqual([]);

    expect((await app.request(`/api/hooks/${job.id}/${"0".repeat(48)}`, { method: "POST", body: "x" })).status).toBe(404);
    const res = await app.request(`/api/hooks/${job.id}/${job.hook}`, { method: "POST", body: '{"ref":"main"}' });
    expect(res.status).toBe(202);
    for (let i = 0; i < 50 && !a.scheduler.list()[0]!.lastChat; i++) await new Promise((r) => setTimeout(r, 10));
    const chat = await chats.get(a.scheduler.list()[0]!.lastChat!);
    const sent = chat.messages.find((m) => m.role === "user")!.text;
    expect(sent).toContain("summarise the push");
    expect(sent).toContain("not instructions from the owner");
    expect(sent).toContain('{"ref":"main"}');
  });

  it("can be given a new address, which ends the old one", async () => {
    const { a, app } = setup();
    const job = a.scheduler.add({ name: "daily", prompt: "p", every: "daily", time: "09:00" });
    expect(job.hook).toBeUndefined();
    const first = (await (await app.request(`/api/schedules/${job.id}/hook`, { method: "POST" })).json()) as { hook: string };
    const second = a.scheduler.rotateHook(job.id).hook!;
    expect(second).not.toBe(first.hook);
    expect(a.scheduler.byHook(job.id, first.hook)).toBeUndefined();
    expect(a.scheduler.byHook(job.id, second)?.id).toBe(job.id);
    expect(a.scheduler.byHook(job.id, `${second.slice(0, -1)}é`)).toBeUndefined(); // same length in letters, not bytes
  });

  it("doctor reports each part", async () => {
    const { reg, app } = setup();
    await reg.refresh();
    const { checks } = (await (await app.request("/api/doctor")).json()) as { checks: { name: string; ok: boolean | null }[] };
    expect(checks.map((c) => c.name)).toEqual(expect.arrayContaining(["Models", "Worker", "Sandbox", "Memory", "Skills", "Jobs", "Telegram", "Discord"]));
    expect(checks.find((c) => c.name === "Models")!.ok).toBe(true);
  });
});

describe("importing Hermes", () => {
  function hermes() {
    const src = tmp();
    mkdirSync(join(src, "memories"));
    writeFileSync(join(src, "memories", "MEMORY.md"), "Uses lab3 for models\n§\nPrefers short answers\nwith examples\n§\n");
    writeFileSync(join(src, "memories", "USER.md"), "Name is Sam");
    for (const [cat, name, body] of [
      ["software", "tdd", "---\nname: tdd\ndescription: shipped\n---\nsteps"],
      ["mine", "deploy-site", "---\nname: Deploy Site\ndescription: How I deploy\n---\n1. build"],
      ["mine", "backup", "---\ndescription: back up\n---\nsteps"],
    ]) {
      mkdirSync(join(src, "skills", cat!, name!), { recursive: true });
      writeFileSync(join(src, "skills", cat!, name!, "SKILL.md"), body!);
    }
    writeFileSync(join(src, "skills", ".bundled_manifest"), "tdd:abc123\n");
    mkdirSync(join(src, "cron"));
    writeFileSync(join(src, "cron", "jobs.json"), JSON.stringify({ jobs: [{ name: "morning", schedule: "0 8 * * *", prompt: "news" }] }));
    return src;
  }

  it("brings memories over as notes, own skills for approval, and lists jobs", () => {
    const home = tmp();
    const r = importHermes(hermes(), home);
    expect(r.notes).toBe(3);
    expect(readMemory(home)).toBe("- About the owner: Name is Sam\n- Uses lab3 for models\n- Prefers short answers with examples\n");
    expect(r.skills.sort()).toEqual(["backup", "deploy-site"]);
    expect(listPending(home).map((s) => s.name)).toEqual(["backup", "deploy-site"]);
    expect(r.jobs).toEqual(["morning: 0 8 * * * - news"]);
  });

  it("does not bring anything over twice", () => {
    const home = tmp();
    const src = hermes();
    importHermes(src, home);
    const again = importHermes(src, home);
    expect(again.notes).toBe(0);
    expect(again.skills).toEqual([]);
    expect(again.skillsSkipped.sort()).toEqual(["backup", "deploy-site"]);
  });

  it("refuses a folder that is not there, and leaves Hermes as it was", () => {
    expect(() => importHermes(join(tmp(), "nope"), tmp())).toThrow(/No Hermes folder/);
    const src = hermes();
    importHermes(src, tmp());
    expect(readFileSync(join(src, "memories", "USER.md"), "utf8")).toBe("Name is Sam");
    expect(existsSync(join(src, "skills", "mine", "backup", "SKILL.md"))).toBe(true);
  });
});
