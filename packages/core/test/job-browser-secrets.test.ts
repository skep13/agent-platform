import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { findChrome } from "../src/browser.js";
import { normalizeConfig } from "../src/config.js";
import { jailAvailable } from "../src/jail.js";
import { DEFAULT_JOB_BROWSER } from "../src/job-browser-policy.js";
import type { Turn, TurnFn, TurnRequest } from "../src/llm.js";
import { Registry } from "../src/registry.js";
import { runningUnshielded, stopUnshielded } from "../src/running.js";
import { SecretStore } from "../src/secret-store.js";
import { SecretDesk } from "../src/secret-tools.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type TaskEvent } from "../src/tasks.js";
import { closers, closeWorlds, lookup, page, processesWith, profilesIn, PublicLoopback, TIMEOUT_MS, until, web, world, type Pages } from "./job-browser-world.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HIDDEN = "[secret hidden: shop-api]";
const STEP_MS = 40_000;
const APPARMOR_RULE = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const ALLOWS_A_SANDBOX_IN_A_SANDBOX = !existsSync(APPARMOR_RULE) || readFileSync(APPARMOR_RULE, "utf8").trim() === "0";
const CHROME_STARTS_BEHIND_THE_SHIELD = process.platform === "linux" && ALLOWS_A_SANDBOX_IN_A_SANDBOX;
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-browser-secrets-")));
const tmp = (name: string) => mkdtempSync(join(base, `${name}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
const call = (name: string, args: Record<string, unknown> = {}): Turn => ({ content: "", toolCalls: [{ id: `${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }] });
const SHOWS_IT = page(`<p>Your key is ${VALUE}</p><a href="/next?note=${VALUE}">Next ${VALUE}</a><form action="/save"><input name="note" value="${VALUE}"><button>Keep</button></form>`, `Key ${VALUE}`);

afterEach(closeWorlds);
afterAll(() => rmSync(base, { recursive: true, force: true }));

function storeWith(stored: boolean) {
  const store = new SecretStore(tmp("data"), () => true);
  const save = () => store.set("shop-api", { value: VALUE, hosts: ["api.example.com"], projects: ["shop"] });
  if (stored) save();
  closers.push(() => store.remove("shop-api"));
  return { store, save };
}

async function job(pages: Pages, steps: (at: (path: string) => string) => Turn[], whenAsked: (tasks: TaskStore, id: string) => Promise<unknown> = async () => undefined) {
  const sites = await web(pages);
  const at = (path: string) => `http://shop.example:${sites.outside.port}${path}`;
  const workspace = tmp("repo");
  git(workspace, "init", "-q", "-b", "main");
  writeFileSync(join(workspace, "README.md"), "hi\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "start");
  const heard: TurnRequest[] = [];
  const replies = steps(at);
  const turn: TurnFn = async (request) => {
    heard.push(structuredClone({ ...request, signal: undefined, onText: undefined, onThinking: undefined, onUsage: undefined }));
    return replies.shift() ?? { content: "Done.", toolCalls: [] };
  };
  const registry = new Registry(normalizeConfig({ providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9, vision: true } } }), async () => ["coder"]);
  await registry.refresh();
  const profiles = tmp("profiles");
  const sandboxDir = tmp("sandboxes");
  const browser = { settings: { ...DEFAULT_JOB_BROWSER, enabled: true }, chrome: findChrome(), profiles, lookup, rules: new PublicLoopback() };
  const tasks = new TaskStore(registry, async () => '{"verdict":"approve","reason":"x"}', tmp("tasks"), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 }, { turn, workspace, repos: [], sandboxDir, browser });
  tasks.useSecrets(new SecretDesk(storeWith(true).store, {}, true));
  closers.push(() => tasks.close(), sites.close);
  const byPhone: string[] = [];
  tasks.setRemoteApprover({ reachable: () => true, channel: () => "phone", confirm: async (question) => (byPhone.push(question), await whenAsked(tasks, id), { yes: true, who: "owner" }) });
  const { id } = tasks.create("look at the shop", { skill: "code", browser: { sites: ["shop.example"], local: [] } });
  await until(() => !["queued", "running"].includes(tasks.get(id)!.status), "the job to end", STEP_MS);
  const events = <T extends TaskEvent["type"]>(type: T) => tasks.get(id)!.events.filter((event): event is Extract<TaskEvent, { type: T }> => event.type === type);
  return { ...sites, at, byPhone, events, heard, id, profiles, sandboxDir, tasks };
}

function filesNamed(folder: string, name: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesNamed(join(folder, entry.name), name) : entry.name === name ? [join(folder, entry.name)] : []));
}

describe.runIf(Boolean(findChrome()) && jailAvailable() && CHROME_STARTS_BEHIND_THE_SHIELD)("a job's browser while a secret is stored", { timeout: TIMEOUT_MS }, () => {
  it("shows a stored value that a page holds by its name only: to the model, on the timeline, in the log, by phone and in a saved page", async () => {
    const env = await job({ "shop.example/": SHOWS_IT, "shop.example/save": page("<p>Kept</p>", "Kept") }, (at) => [
      call("browser_open", { url: at("/") }),
      call("browser_save", { as: "text", path: "shop.txt" }),
      call("browser_save", { as: "html", path: "shop.html" }),
      call("browser_picture"),
      call("browser_save", { as: "picture", path: "shop.png" }),
      call("browser_click", { n: 3 }),
    ]);
    const task = env.tasks.get(env.id)!;
    expect(env.events("approval").map(({ command }) => command)).toEqual([expect.stringContaining(`"note"="${HIDDEN}"`)]);
    expect(env.byPhone).toEqual([expect.stringContaining(`"note"="${HIDDEN}"`)]);
    expect(env.outside.asked.at(-1)).toBe(`GET shop.example/save?note=${VALUE}`);
    const saved = ["shop.txt", "shop.html"].map((name) => readFileSync(filesNamed(env.sandboxDir, name)[0]!, "utf8"));
    for (const text of saved) expect(text).toContain(HIDDEN);
    expect(filesNamed(env.sandboxDir, "shop.png")).toEqual([]);
    for (const [where, text] of Object.entries({ model: JSON.stringify(env.heard), task: JSON.stringify(task), log: JSON.stringify(env.tasks.actionsOf(env.id)), phone: env.byPhone.join(), saved: saved.join() })) expect(text, where).not.toContain(VALUE);
    expect(JSON.stringify(env.heard)).not.toContain("image/jpeg");
    expect(JSON.stringify(env.heard)).toContain("cannot be hidden in a picture");
  });

  it("gives the owner no live picture of a page that holds a stored value, and one of a page that does not", async () => {
    const pictures: string[] = [];
    const look = async (tasks: TaskStore, id: string) => pictures.push(await tasks.browserPicture(id).then((picture) => picture.subarray(0, 2).toString("hex"), (e: Error) => e.message));
    const next = page("<button>Go</button>");
    await job({ "shop.example/": SHOWS_IT, "shop.example/plain": next }, (at) => [call("browser_open", { url: at("/") }), call("browser_click", { n: 3 }), call("browser_open", { url: at("/plain") }), call("browser_click", { n: 1 })], look);
    expect(pictures).toEqual([expect.stringContaining("cannot be hidden in a picture"), "ffd8"]);
  });

  it("names the stored secret in the question when the job types its value, and types nothing after a no", async () => {
    const env = await world({ "shop.example/": page('<input name="note" aria-label="Note">') });
    const { store } = storeWith(true);
    const { mask } = new SecretDesk(store, {}, true);
    const opened = await env.use("browser_open", { url: env.at("shop.example/") });
    const typed = await env.use("browser_type", { n: env.numberOf(opened, "Note"), text: VALUE });
    expect(typed.ok).toBe(false);
    expect(mask.hide(env.asked[0]!.command)).toContain(`type "${HIDDEN}"`);
    expect((await env.use("browser_read")).output).not.toContain(VALUE);
  });

  it("runs behind the shield, opens pages there, and leaves no process or folder", async () => {
    storeWith(true);
    const env = await world({ "shop.example/": page("<p>Forty engines</p>") });
    expect((await env.use("browser_open", { url: env.at("shop.example/") })).output).toContain("Forty engines");
    const [profile] = profilesIn(env.profiles);
    expect(readFileSync(`/proc/${env.browser.pid}/cmdline`, "utf8")).toContain("--unshare-pid");
    expect(runningUnshielded().map(({ what }) => what)).not.toContain("a job's browser");
    const shieldFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith("annex-shield-"));
    const before = shieldFolders();
    await env.browser.close();
    expect(processesWith(profile!)).toEqual([]);
    expect(profilesIn(env.profiles)).not.toContain(profile);
    expect(shieldFolders().length).toBeLessThan(before.length);
  });
});

describe.runIf(Boolean(findChrome()) && jailAvailable())("a job's browser that was open when the first secret came", { timeout: TIMEOUT_MS }, () => {
  it("is listed when it started before the first secret, and is closed at its next step once one is stored", async () => {
    const { save } = storeWith(false);
    const env = await world({ "shop.example/": page("<p>Forty engines</p>") });
    await env.use("browser_open", { url: env.at("shop.example/") });
    expect(runningUnshielded().map(({ what }) => what)).toContain("a job's browser");
    save();
    const next = await env.use("browser_read");
    expect(next).toMatchObject({ ok: false, output: expect.stringContaining("only a browser behind the shield may go on") });
    await env.browser.close();
    expect(runningUnshielded().map(({ what }) => what)).not.toContain("a job's browser");
  });

  it("is closed at once, and says why, when the owner has what runs stopped to store the first secret", async () => {
    const env = await world({ "shop.example/": page("<p>Forty engines</p>") });
    await env.use("browser_open", { url: env.at("shop.example/") });
    const [profile] = profilesIn(env.profiles);
    await stopUnshielded();
    expect(env.news.at(-1)).toMatchObject({ phase: "closed", reason: expect.stringContaining("a secret was stored after it started") });
    expect(processesWith(profile!)).toEqual([]);
    expect((await env.use("browser_read")).output).toContain("only a browser behind the shield may go on");
  });
});

describe.runIf(jailAvailable())("a browser that can't start behind the shield", { timeout: TIMEOUT_MS }, () => {
  const refusal = "can't start behind the shield on this computer";

  it("says so, and is not started without it", async () => {
    storeWith(true);
    const chrome = join(tmp("chrome"), "chrome");
    writeFileSync(chrome, "#!/bin/sh\nexit 134\n", { mode: 0o755 });
    const env = await world({ "shop.example/": page("<p>Forty engines</p>") }, { chrome });
    expect((await env.use("browser_open", { url: env.at("shop.example/") })).output).toContain(refusal);
    expect(runningUnshielded().map(({ what }) => what)).not.toContain("a job's browser");
    expect(env.outside.asked).toEqual([]);
  });

  it.runIf(Boolean(findChrome()) && !CHROME_STARTS_BEHIND_THE_SHIELD)("is the real Chrome on a Mac and under Ubuntu's rules", async () => {
    storeWith(true);
    const env = await world({ "shop.example/": page("<p>Forty engines</p>") });
    expect((await env.use("browser_open", { url: env.at("shop.example/") })).output).toContain(refusal);
  });
});
