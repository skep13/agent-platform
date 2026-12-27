import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { findChrome } from "../src/browser.js";
import { clearProfiles } from "../src/job-browser.js";
import { closeWorlds, drive, newProfilesWithFonts, page, processesWith, profilesIn, removeProfiles, TIMEOUT_MS, until, world, type DriveOptions, type Pages } from "./job-browser-world.js";

afterEach(closeWorlds);
afterAll(removeProfiles);

const isListening = (browser: unknown): boolean => (browser as { gate: { server: { listening: boolean } } }).gate.server.listening;

describe.runIf(Boolean(findChrome()))("the life of a job's browser, with real Chrome", { timeout: TIMEOUT_MS, concurrent: false }, () => {
  it("scrolls, saves the page as new files in the job's folder, and takes a picture only for a model that sees", async () => {
    const pages = { "shop.example/": page(`<p>Top</p><div style="height:4000px"></div><a href="/end">The end</a>`) };
    const w = await world(pages, { seesPictures: true });
    const top = await w.use("browser_open", { url: w.at("shop.example/") });
    expect(top.output).not.toContain('link "The end"');
    for (let i = 0; i < 3; i++) await w.use("browser_scroll", { direction: "down" });
    expect((await w.use("browser_read")).output).toContain('link "The end"');
    const png = "89504e470d0a1a0a";
    expect((await w.use("browser_save", { as: "picture", path: "shots/end.png" })).ok).toBe(true);
    expect(readFileSync(join(w.root, "shots/end.png")).subarray(0, 8).toString("hex")).toBe(png);
    expect((await w.use("browser_save", { as: "text", path: "shop.txt" })).ok).toBe(true);
    expect(readFileSync(join(w.root, "shop.txt"), "utf8")).toContain("Top");
    expect((await w.use("browser_save", { as: "html", path: "shop.html" })).ok).toBe(true);
    expect((await w.use("browser_save", { as: "text", path: "shop.txt" })).output).toContain("already a file");
    for (const path of ["../out.txt", "AGENTS.md", ".git/x.txt"]) await expect(w.use("browser_save", { as: "text", path }).then((r) => (r.ok ? "saved" : Promise.reject(new Error(r.output)))), path).rejects.toThrow();
    const [picture] = (await w.use("browser_picture")).images!;
    expect(picture!.mediaType).toBe("image/jpeg");
    expect(Buffer.from(picture!.base64, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
    const blind = drive({});
    await expect(async () => blind.use("browser_picture")).rejects.toThrow();
  });

  it("uses a fresh profile with nothing of the owner's, and leaves no process and no file behind", async () => {
    const cookie = `<script>document.cookie = "seen=1"; document.title = document.cookie + "|" + (localStorage.x || "") ; localStorage.x = "kept"</script>`;
    const pages = { "shop.example/": page(cookie) };
    const first = await world(pages);
    await first.use("browser_open", { url: first.at("shop.example/") });
    const [profile] = profilesIn(first.profiles);
    const args = process.platform === "linux" ? readFileSync(`/proc/${first.browser.pid}/environ`, "utf8") : `HOME=${join(first.profiles, profile!)}`;
    expect(args).toContain(`HOME=${join(first.profiles, profile!)}`);
    if (process.platform === "linux") expect(processesWith(profile!).length).toBeGreaterThan(1);
    await first.browser.close();
    await until(() => processesWith(profile!).length === 0, "Chrome's crash handler to follow it", 2_000);
    expect(profilesIn(first.profiles)).toEqual([]);
    expect((await first.use("browser_read")).output).toContain("The browser was closed");
    const second = await world(pages);
    await second.use("browser_open", { url: second.at("shop.example/") });
    expect(second.news[0]).toMatchObject({ title: "seen=1|" });
  });

  it("starts from a data folder with a long path, and keeps its other files in a short one that goes too", async () => {
    const profiles = newProfilesWithFonts(join(mkdtempSync(join(tmpdir(), "annex-job-long-")), "a-long-folder-name".repeat(6)));
    const w = await world({ "shop.example/": page("<p>Hello</p>") }, { profiles });
    expect((await w.use("browser_open", { url: w.at("shop.example/") })).output).toContain("Hello");
    if (process.platform === "win32") return;
    const [profile] = profilesIn(profiles);
    const short = realpathSync(join(profiles, profile!, "tmp"));
    expect(short.startsWith(profiles)).toBe(false);
    await w.browser.close();
    expect(existsSync(short)).toBe(false);
  });

  it.runIf(process.platform !== "win32")("removes what a killed core left behind, and nothing a link leads to elsewhere", () => {
    const [profiles, elsewhere] = [mkdtempSync(join(tmpdir(), "annex-job-left-")), mkdtempSync(join(tmpdir(), "annex-job-elsewhere-"))];
    const left = mkdtempSync(join(tmpdir(), "ab-"));
    for (const [name, to] of [["profile-one", left], ["profile-two", elsewhere]] as const) {
      mkdirSync(join(profiles, name));
      symlinkSync(to, join(profiles, name, "tmp"));
    }
    clearProfiles(profiles);
    clearProfiles(profiles);
    expect([profiles, left, elsewhere].map((dir) => existsSync(dir))).toEqual([false, false, true]);
  });

  it.runIf(process.platform !== "win32")("ends a Chrome that no longer answers", async () => {
    const w = await world({ "shop.example/": page("x") });
    await w.use("browser_open", { url: w.at("shop.example/") });
    const pid = w.browser.pid!;
    process.kill(pid, "SIGSTOP");
    await w.browser.close();
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
    expect(profilesIn(w.profiles)).toEqual([]);
  });

  it.runIf(process.platform !== "win32")("waits for a Chrome that is slow to start as long as it is at work, and not for one that does nothing", async () => {
    const bin = mkdtempSync(join(tmpdir(), "annex-job-slow-"));
    const chromeThat = (does: string, runs: string) => {
      const file = join(bin, runs.replace(/\W/g, "").slice(0, 20));
      writeFileSync(file, `#!/bin/sh\n${does}\nexec ${runs}\n`, { mode: 0o755 });
      return file;
    };
    const opened = async (chrome: string) => {
      const w = await world({ "shop.example/": page("Hello") }, { chrome });
      const inside = w.browser as unknown as { times: { callMs: number }; gate: { open: () => void } };
      const { times, gate } = inside;
      const open = gate.open.bind(gate);
      gate.open = () => ((inside.times = times), open());
      inside.times = { ...times, callMs: 1_500 };
      return (await w.use("browser_open", { url: w.at("shop.example/") })).output;
    };
    expect(await opened(chromeThat("end=$(($(date +%s) + 5)); while [ $(date +%s) -lt $end ]; do :; done", `"${findChrome()}" "$@"`))).toContain("Hello");
    expect(await opened(chromeThat("", "sleep 60"))).toContain("Chrome did not answer");
  });

  it("gives a first page that is slow to be set up its time for each step", async () => {
    const w = await world({ "shop.example/": page("Hello") });
    const inside = w.browser as unknown as { times: { callMs: number }; firstTab: () => Promise<void>; send: (...call: unknown[]) => Promise<unknown> };
    const [firstTab, send, usual] = [inside.firstTab.bind(w.browser), inside.send.bind(w.browser), inside.times];
    let isSetUp = false;
    inside.firstTab = async () => {
      inside.times = { ...usual, callMs: 1_000 };
      const opened = firstTab();
      inside.times = usual;
      await opened.finally(() => (isSetUp = true));
    };
    inside.send = async (...call) => {
      if (!isSetUp && call[2]) await new Promise((done) => setTimeout(done, 400));
      return send(...call);
    };
    expect((await w.use("browser_open", { url: w.at("shop.example/") })).output).toContain("Hello");
  });

  it("can be closed while it is still starting", async () => {
    const w = await world({ "shop.example/": page("x") });
    const opening = w.use("browser_open", { url: w.at("shop.example/") });
    await w.browser.close();
    expect((await opening).output).toContain("The browser was closed");
    expect(profilesIn(w.profiles)).toEqual([]);
    expect(processesWith(w.profiles)).toEqual([]);
  });

  it.runIf(process.platform !== "win32")("closes for good, its gate too, when Chrome does not start", async () => {
    const bin = mkdtempSync(join(tmpdir(), "annex-job-broken-"));
    for (const [name, chrome] of [["missing", join(bin, "missing")], ["broken", join(bin, "broken")]] as const) {
      if (name === "broken") writeFileSync(chrome, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
      const w = await world({ "shop.example/": page("x") }, { chrome });
      expect((await w.use("browser_open", { url: w.at("shop.example/") })).ok, name).toBe(false);
      expect((await w.use("browser_open", { url: w.at("shop.example/") })).output, name).toContain("The browser was closed: Chrome");
      expect(isListening(w.browser), name).toBe(false);
      await until(() => profilesIn(w.profiles).length === 0, "the profile to go");
    }
    const w = await world({ "shop.example/": page("x") }, { profiles: join(bin, "broken", "profiles") });
    await expect(async () => w.use("browser_open", { url: w.at("shop.example/") })).rejects.toThrow();
    expect(isListening(w.browser)).toBe(false);
  });

  it.runIf(process.platform !== "win32")("closes its gate before it ends Chrome and takes back its questions", async () => {
    const w = await world({ "shop.example/": page("<button>Go</button>") }, { answer: () => new Promise(() => undefined) });
    await w.use("browser_open", { url: w.at("shop.example/") });
    const wasListening: [string, boolean][] = [];
    void w.browser.whileOwnerDecides(async (until) => until.addEventListener("abort", () => wasListening.push(["question", isListening(w.browser)])));
    const killForReal = process.kill.bind(process);
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (signal === "SIGKILL") wasListening.push(["Chrome", isListening(w.browser)]);
      return killForReal(pid, signal);
    });
    try {
      expect(isListening(w.browser)).toBe(true);
      await w.browser.close();
    } finally {
      kill.mockRestore();
    }
    expect(wasListening).toEqual([["Chrome", false], ["question", false]]);
  });

  it("asks nothing more once it is closed", async () => {
    const w = await world({ "other.example/": page("x") });
    await w.browser.close();
    expect((await w.use("browser_open", { url: w.at("other.example/") })).output).toContain("The browser was closed");
    expect(w.asked).toEqual([]);
  });

  it("is off as soon as the job may not use it", async () => {
    let mayUse = true;
    const w = await world({ "shop.example/": page("x") }, { mayUse: () => mayUse });
    expect((await w.use("browser_open", { url: w.at("shop.example/") })).ok).toBe(true);
    mayUse = false;
    expect((await w.use("browser_read")).output).toContain("The browser is off for this job now");
  });

  it("says nothing of a page after it said it closed", async () => {
    const w = await world({ "shop.example/": page("small") }, { limits: { pages: 1 } });
    const inner = w.browser as unknown as { readAgain(script: string): Promise<unknown>; end(reason: string): void };
    const read = inner.readAgain.bind(inner);
    inner.readAgain = async (script) => {
      const said = await read(script);
      inner.end("it was over its limit");
      return said;
    };
    await w.use("browser_open", { url: w.at("shop.example/") });
    expect(w.news.map((n) => n.phase)).toEqual(["closed"]);
  });

  it("closes for good at its limit of pages, bytes, time or memory, and says which", async () => {
    const isMemoryLimited = process.platform !== "win32";
    const pages: Pages = { "shop.example/": page("small"), "shop.example/big": page("x".repeat(1_500_000)), "shop.example/hungry": page(`<script>window.held = []; setInterval(() => held.push(new Uint8Array(40_000_000).fill(1)), 50)</script>`) };
    const reasonOf = async (limits: DriveOptions["limits"], work: (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>) => {
      const w = await world(pages, { limits });
      await work(w);
      await until(() => w.news.at(-1)?.phase === "closed", "the browser to close", 30_000);
      expect((await w.use("browser_open", { url: w.at("shop.example/") })).ok).toBe(false);
      await until(() => processesWith(w.profiles).length === 0, "Chrome to be gone");
      const last = w.news.at(-1)!;
      return last.phase === "closed" ? last.reason : "";
    };
    const openIt = (path: string, times = 1) => async (w: Awaited<ReturnType<typeof world>>) => {
      for (let i = 0; i < times; i++) await w.use("browser_open", { url: w.at(`shop.example/${path}`) });
    };
    const [byPages, byBytes, byTime, byMemory] = [
      await reasonOf({ pages: 2 }, openIt("", 3)),
      await reasonOf({ megabytes: 1 }, openIt("big")),
      await reasonOf({ minutes: 0.05 }, openIt("")),
      isMemoryLimited ? await reasonOf({ memoryMB: 600 }, openIt("hungry")) : "",
    ];
    expect(byPages).toContain("more than 2 pages");
    expect(byBytes).toContain("more than 1 MB");
    expect(byTime).toContain("minutes, the limit");
    if (isMemoryLimited) expect(byMemory).toContain("600 MB of memory");
  });

  it.runIf(process.platform === "linux")("goes away with a core that is killed", async () => {
    const profiles = mkdtempSync(join(tmpdir(), "annex-job-orphan-"));
    const script = `import { JobBrowser } from ${JSON.stringify(new URL("../src/job-browser.ts", import.meta.url).href)};
      const b = new JobBrowser({ chrome: ${JSON.stringify(findChrome())}, profiles: ${JSON.stringify(profiles)}, access: { sites: ["a.example"], local: [] }, limits: { pages: 5, minutes: 5, memoryMB: 2000, megabytes: 5 } });
      await b.open("http://a.example/").catch(() => 0); console.log("up"); setInterval(() => 0, 1000);`;
    const core = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((done) => core.stdout.once("data", done));
    expect(processesWith(profiles).length).toBeGreaterThan(1);
    core.kill("SIGKILL");
    await until(() => processesWith(profiles).filter((pid) => pid !== core.pid).length === 0, "Chrome to be gone");
    expect(existsSync(profiles)).toBe(true);
  });
});
