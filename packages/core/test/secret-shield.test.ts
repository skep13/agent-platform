import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
    const settings = normalizeConfig({ dataDir: join(base, "subs"), subscriptions: { "codex-cli": { enabled: true, command: process.execPath, args: ["-v", "--", "{task}"], allowUnsandboxed: true } } });
    const workers = new SubscriptionWorkers(settings.subscriptions, settings.dataDir, undefined, () => false);
    expect(workers.status("codex-cli")).toMatchObject({ available: false, reason: NO_SHIELD });
    store.remove("shop-api");
    expect(workers.status("codex-cli")).toMatchObject({ available: true });
    store.set("shop-api", { value: "tok_4Zt9QmX27vLpRb81", hosts: ["api.example.com"] });
  });

  it("refuses that subscription also when the sandbox went away after it was found available", async () => {
    const settings = normalizeConfig({ dataDir: join(base, "gone"), subscriptions: { "codex-cli": { enabled: true, command: process.execPath, args: ["-e", "0", "--", "{task}"], allowUnsandboxed: true } } });
    const workers = new SubscriptionWorkers(settings.subscriptions, settings.dataDir, undefined, () => true);
    expect(workers.status("codex-cli")).toMatchObject({ available: true });
    const started: string[] = [];
    const run = workers.run("codex-cli", "go", { root: job, signal: new AbortController().signal, jailAvailable: () => false, onStarted: (_usage, isolation) => started.push(isolation) });
    await expect(run).rejects.toThrow(NO_SHIELD);
    expect(started).toEqual([]);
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

describe.skipIf(ownPlatform === "win32")("what the macOS rules decide while a secret is stored", () => {
  type Rule = { allows: boolean; operations: string[]; paths: { isWhole: boolean; path: string }[]; isForAll: boolean };
  const PLACE = /\((subpath|literal) "((?:[^"\\]|\\.)*)"\)/g;
  const readRule = (line: string): Rule[] => {
    const head = /^\((allow|deny) ((?:file-[a-z*-]+ ?)+)/.exec(line);
    if (!head) return [];
    const paths = [...line.matchAll(PLACE)].map(([, kind, path]) => ({ isWhole: kind === "subpath", path: path! }));
    return [{ allows: head[1] === "allow", operations: head[2]!.trim().split(" "), paths, isForAll: !/[(]/.test(line.slice(1)) }];
  };
  const decide = (profile: string, operation: string, path: string): boolean => {
    const covers = (rule: Rule): boolean => rule.operations.some((each) => each === operation || (each.endsWith("*") && operation.startsWith(each.slice(0, -1)))) && (rule.isForAll || rule.paths.some((at) => path === at.path || (at.isWhole && path.startsWith(`${at.path}/`))));
    return profile.split("\n").flatMap(readRule).findLast(covers)?.allows ?? true;
  };

  const home = join(base, "home");
  const project = join(home, "projects", "app");
  const put = (path: string): string => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x");
    return path;
  };
  const shown = ["notes.txt", ".cargo/bin/cargo", ".dotnet/sdk/x", ".rustup/toolchains/x", "Library/Android/sdk/x", "Library/Developer/Toolchains/x", ".local/share/uv/python/x", "projects/other/a.txt", "projects/app/a.txt", "projects/app/.git/config"].map((name) => join(home, name));
  const hidden = [".ssh/id", ".cargo/credentials.toml", ".stack/config.yaml", ".cabal/config", ".local/share/uv/credentials/x", ".config/gh/hosts.yml", "Library/Keychains/x", ".dotnet/corefx/cryptography/x509stores/my/x", "Library/Caches/Google/x", "Library/Caches/ms-playwright/mcp-chrome/Cookies", "Library/Developer/Xcode/UserData/x", "snap/x/token"].map((name) => join(home, name));
  const starts = { "a chat's command": shield, "an unattended command": jail } as const;

  beforeAll(() => {
    [...shown, ...hidden].forEach(put);
    mkdirSync(join(project, "nested", ".git"), { recursive: true });
    writeFileSync(join(project, "nested", ".git", "HEAD"), "x");
  });

  it.each(Object.entries(starts))("%s reads the listed parts of the home folder only, and never the store", (_who, start) => {
    vi.stubEnv("HOME", home);
    setPlatform("darwin");
    const { args, done } = start("/bin/true", [], project);
    done();
    for (const path of shown) expect(decide(args[1]!, "file-read-data", path), path).toBe(true);
    for (const path of [...hidden, join(home, ".made-later", "token"), join(home, ".cargo", "made-later"), store.folder, join(store.folder, "key")]) expect(decide(args[1]!, "file-read-data", path), path).toBe(false);
    for (const path of [home, join(home, ".cargo"), join(home, ".local", "share")]) expect(decide(args[1]!, "file-read-metadata", path), path).toBe(true);
  });

  it.each(Object.entries(starts))("%s writes in its folder, but in no git folder there", (_who, start) => {
    vi.stubEnv("HOME", home);
    setPlatform("darwin");
    const { args, done } = start("/bin/true", [], project);
    done();
    expect(decide(args[1]!, "file-write-data", join(project, "a.txt"))).toBe(true);
    for (const path of [join(project, ".git", "hooks", "post-commit"), join(project, "nested", ".git", "config"), join(home, "notes.txt"), join(home, ".cargo", "bin", "cargo"), join(store.folder, "key")]) expect(decide(args[1]!, "file-write-data", path), path).toBe(false);
  });

  it.each(Object.entries(starts))("%s makes no git folder where there is none", (_who, start) => {
    vi.stubEnv("HOME", home);
    setPlatform("darwin");
    const { args, done } = start("/bin/true", [], join(home, "projects", "other"));
    done();
    expect(decide(args[1]!, "file-write-data", join(home, "projects", "other", "a.txt"))).toBe(true);
    expect(decide(args[1]!, "file-write-data", join(home, "projects", "other", ".git", "config"))).toBe(false);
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

  it("Windows' short names for a folder on the way are seen through, also for a file that isn't there yet", () => {
    setPlatform("win32");
    symlinkSync(join(base, "data"), join(base, "SHORT~1"), "junction");
    expect(isKeptFromCommands(join(base, "SHORT~1", "secrets", "not-there-yet"))).toBe(true);
    expect(isKeptFromCommands(join(base, "SHORT~1", "not-there-yet"))).toBe(false);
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
