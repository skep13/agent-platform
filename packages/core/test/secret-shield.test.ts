import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { runDelegate } from "../src/delegates.js";
import { isKeptFromCommands, jail, NO_SHIELD, shield } from "../src/jail.js";
import { PreviewStore } from "../src/previews.js";
import { keepStoredSecretsFromCommands } from "../src/known-stores.js";
import { SecretStore } from "../src/secret-store.js";
import { SubscriptionWorkers } from "../src/subscriptions.js";
import { DEFAULT_COMMAND_POLICY, runProgram } from "../src/tools.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: string) => path === "/usr/bin/sandbox-exec" || fs.existsSync(path) };
});

const ownPlatform = process.platform;
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { value, configurable: true });
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-shield-")));
const job = join(base, "job");
const store = new SecretStore(join(base, "data"), () => true);

beforeAll(() => {
  mkdirSync(job);
  store.set("shop-api", { value: "tok_4Zt9QmX27vLpRb81", hosts: ["api.example.com"] });
});
afterEach(() => {
  setPlatform(ownPlatform);
  vi.unstubAllEnvs();
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("where there is no sandbox while a secret is stored", () => {
  it("refuses every command that would run without it", async () => {
    const context = { root: job, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 5_000 };
    setPlatform("win32");
    expect(await runProgram(["node", "-v"], context)).toEqual({ ok: false, output: NO_SHIELD, ran: false });
    expect(await runProgram(["git", "status"], context)).toEqual({ ok: false, output: NO_SHIELD, ran: false });
    await expect(runDelegate({ name: "fake", command: process.execPath, args: ["-v"], description: "" }, "x", job)).rejects.toThrow(NO_SHIELD);
  });

  it("refuses a subscription that was allowed to run without one", async () => {
    const settings = normalizeConfig({ dataDir: join(base, "subs"), subscriptions: { opencode: { enabled: true, command: process.execPath, args: ["-v", "--", "{task}"], allowUnsandboxed: true } } });
    const workers = new SubscriptionWorkers(settings.subscriptions, settings.dataDir, undefined, () => false);
    expect(workers.status("opencode")).toMatchObject({ available: false, reason: NO_SHIELD });
    store.remove("shop-api");
    expect(workers.status("opencode")).toMatchObject({ available: true });
    store.set("shop-api", { value: "tok_4Zt9QmX27vLpRb81", hosts: ["api.example.com"] });
  });
});

describe.skipIf(ownPlatform === "win32")("the macOS rules while a secret is stored", () => {
  const rulesOf = (args: string[]): string[] => args[1]!.split("\n");

  it("deny the folder last, keep the folders above it in place, and leave out the program that shows environments", () => {
    setPlatform("darwin");
    const jailed = jail("/bin/true", [], base);
    jailed.done();
    const rules = rulesOf(jailed.args);
    const denied = rules.findIndex((rule) => rule === `(deny file-read* file-write* (subpath "${store.folder}"))`);
    expect(denied).toBeGreaterThan(rules.indexOf(`(allow file-read* (subpath "${base}"))`));
    expect(rules[denied + 1]).toContain(`(deny file-write-unlink (literal "${join(base, "data")}") (literal "${base}")`);
    expect(rules.join("\n")).not.toContain("/bin/ps");
  });

  it("let a chat's command write only its folder and a private one, and reach the network but no socket of another program", () => {
    setPlatform("darwin");
    const shielded = shield("/bin/true", [], job);
    shielded.done();
    const rules = rulesOf(shielded.args);
    expect(rules).toContain("(allow default)");
    expect(rules).toContain("(deny file-write*)");
    expect(rules.find((rule) => rule.startsWith(`(allow file-write* (subpath "${job}")`))).toBeDefined();
    expect(rules.join("\n")).toContain(`(subpath "${store.folder}")`);
    expect(rules).toContain('(deny network-outbound (subpath "/"))');
    expect(rules).not.toContain("(deny network*)");
  });
});

describe("other ways to the folder", () => {
  it("a preview neither shows it nor copies it along with a site", () => {
    const previews = new PreviewStore(join(base, "previews"));
    writeFileSync(join(store.folder, "page.html"), "x");
    writeFileSync(join(base, "data", "index.html"), "<p>hi</p>");
    expect(() => previews.add("chat", join(base, "data"), { kind: "site", title: "t", path: "secrets/page.html" })).toThrow("off limits");
    const shown = previews.add("chat", join(base, "data"), { kind: "site", title: "t", path: "index.html" });
    expect(readdirSync(join(previews.dir, shown.id, "files"))).toEqual(["index.html"]);
  });

  it("the terminal programs that run without the server keep it too", () => {
    const own = join(base, "own");
    mkdirSync(own);
    writeFileSync(join(own, "config.yaml"), "dataDir: ./kept\n");
    vi.stubEnv("AGENT_PLATFORM_CONFIG", join(own, "config.yaml"));
    expect(isKeptFromCommands(join(own, "kept", "secrets", "key"))).toBe(false);
    keepStoredSecretsFromCommands();
    expect(isKeptFromCommands(join(own, "kept", "secrets", "key"))).toBe(true);
  });
});
