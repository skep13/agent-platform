import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jailAvailable } from "../src/jail.js";
import type { Turn } from "../src/llm.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const BODY = { value: VALUE, hosts: ["api.example.com"] };
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-known-")));
const startedIn = process.cwd();
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

let home: string;
let project: string;
let server: string;
let config: string;

beforeEach(() => {
  home = mkdtempSync(join(base, "home-"));
  project = join(home, "projects", "app");
  server = join(home, "server");
  config = join(server, "config.yaml");
  mkdirSync(project, { recursive: true });
  put(config, "dataDir: ./kept\n");
  put(join(server, "kept", "owner-token"), "owner");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AGENT_PLATFORM_CONFIG", undefined);
  process.chdir(project);
  vi.resetModules();
});
afterAll(() => {
  process.chdir(startedIn);
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

async function freshProgram() {
  vi.resetModules();
  const [known, jail, stores] = [await import("../src/known-stores.js"), await import("../src/jail.js"), await import("../src/secret-store.js")];
  const openStore = (dataDir: string, configFile: string | null = null) => new stores.SecretStore(dataDir, () => true, { list: new known.StoreList(), config: configFile });
  return { ...known, ...jail, openStore };
}

const storeOne = async (): Promise<void> => void (await freshProgram()).openStore(join(server, "kept"), config).set("shop-api", BODY);
const entries = (): string => join(home, ".annex", "secret-stores");

describe("a store is known wherever a program is started", () => {
  it("in a folder without any configuration", async () => {
    await storeOne();
    const terminal = await freshProgram();
    expect(terminal.commandsNeedShield()).toBe(false);
    terminal.keepStoredSecretsFromCommands();
    expect(terminal.commandsNeedShield()).toBe(true);
    expect(terminal.isKeptFromCommands(join(server, "kept", "secrets", "key"))).toBe(true);
  });

  it("also when it gets its first secret after the other program started, and no longer once that is removed", async () => {
    const other = await freshProgram();
    other.keepStoredSecretsFromCommands();
    other.openStore(join(home, "second-data"));
    expect(other.commandsNeedShield()).toBe(false);
    await storeOne();
    expect(other.commandsNeedShield()).toBe(true);
    (await freshProgram()).openStore(join(server, "kept"), config).remove("shop-api");
    expect(other.commandsNeedShield()).toBe(false);
  });

  it.each([
    ["the user's own settings", () => put(join(home, ".annex", "config.yaml"), `dataDir: ${join(server, "kept")}\n`)],
    ["the environment", () => vi.stubEnv("AGENT_PLATFORM_CONFIG", config)],
    ["the folder it starts in", () => put(join(project, "config.yaml"), `dataDir: ${join(server, "kept")}\n`)],
    ["two folders up", () => put(join(home, "config.yaml"), `dataDir: ${join(server, "kept")}\n`)],
  ])("a store that is on no list is found through the configuration in %s", async (_where, name) => {
    await storeOne();
    rmSync(entries(), { recursive: true });
    name();
    const terminal = await freshProgram();
    terminal.keepStoredSecretsFromCommands();
    expect(terminal.commandsNeedShield()).toBe(true);
  });

  it("a second configuration does not hide the first one's store", async () => {
    await storeOne();
    rmSync(entries(), { recursive: true });
    put(join(home, "other", "config.yaml"), "dataDir: ./empty\n");
    vi.stubEnv("AGENT_PLATFORM_CONFIG", join(home, "other", "config.yaml"));
    put(join(home, ".annex", "config.yaml"), `dataDir: ${join(server, "kept")}\n`);
    const terminal = await freshProgram();
    terminal.keepStoredSecretsFromCommands();
    expect(terminal.commandsNeedShield()).toBe(true);
  });

  it("the default data folder needs no configuration", async () => {
    (await freshProgram()).openStore(join(home, ".annex", "data")).set("shop-api", BODY);
    rmSync(entries(), { recursive: true });
    const terminal = await freshProgram();
    terminal.keepStoredSecretsFromCommands();
    expect(terminal.commandsNeedShield()).toBe(true);
  });

  it("a store from before there was a list is put on it when its core starts", async () => {
    await storeOne();
    rmSync(entries(), { recursive: true });
    (await freshProgram()).openStore(join(server, "kept"), config);
    expect(readdirSync(entries())).toHaveLength(1);
  });
});

describe("what cannot be decided counts as a stored secret", () => {
  const isShielded = async (): Promise<boolean> => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const terminal = await freshProgram();
    terminal.keepStoredSecretsFromCommands();
    return terminal.commandsNeedShield();
  };

  it("nothing stored and nothing odd is no shield", async () => {
    expect(await isShielded()).toBe(false);
  });

  it.each([["is damaged", "{"], ["names no folder", "{}"], ["names a folder that depends on where one starts", '{"dataDir":"data"}']])("an entry of the list that %s", async (_what, text) => {
    put(join(entries(), `${"a".repeat(64)}.json`), text);
    expect(await isShielded()).toBe(true);
  });

  it("a list that is not a folder", async () => {
    put(entries(), "x");
    expect(await isShielded()).toBe(true);
  });

  it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")("a data folder that cannot be looked into", async () => {
    await storeOne();
    chmodSync(join(server, "kept"), 0);
    try {
      expect(await isShielded()).toBe(true);
    } finally {
      chmodSync(join(server, "kept"), 0o700);
    }
  });

  it("a configuration of the user's own that cannot be read, but not one of a project that happens to have that name", async () => {
    put(join(project, "config.yaml"), "a: [{{ template\n");
    expect(await isShielded()).toBe(false);
    put(join(home, ".annex", "config.yaml"), "a: [{{ template\n");
    expect(await isShielded()).toBe(true);
  });

  it("no secret is stored when the list cannot be written", async () => {
    put(entries(), "x");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = (await freshProgram()).openStore(join(server, "kept"), config);
    expect(() => store.set("shop-api", BODY)).toThrow("No secret was stored");
    expect(existsSync(join(server, "kept", "secrets", "store.json"))).toBe(false);
  });
});

const canLock = process.getuid?.() !== 0 && process.platform !== "win32";
const COMMAND = { commandTimeoutMs: 20_000 };

describe("a folder named data, or a config.yaml, that a project has itself", () => {
  const start = async () => {
    const program = await freshProgram();
    program.keepStoredSecretsFromCommands();
    return program;
  };
  const markWith = (name: string, folder = join(project, "data")): string => (put(join(folder, name), "x"), folder);
  const isKept = async (folder: string): Promise<boolean> => (await start()).isKeptFromCommands(join(folder, "secrets", "key"));

  it.runIf(jailAvailable()).each([["without a config.yaml", ""], ["with one", "name: shop\n"], ["with one that names a data folder", "dataDir: ./data\n"]])("stays as it is while a secret is stored somewhere, %s", async (_what, text) => {
    await storeOne();
    put(join(project, "data", "prices.csv"), "4\n");
    if (text) put(join(project, "config.yaml"), text);
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "start");
    await start();
    const { runProgram, DEFAULT_COMMAND_POLICY } = await import("../src/tools.js");
    for (const jail of [false, true]) {
      const run = async (...words: string[]) => (await runProgram(words, { ...COMMAND, policy: DEFAULT_COMMAND_POLICY, root: project, jail })).output;
      expect(await run("sh", "-c", `cat data/prices.csv ${text ? "config.yaml" : ""}; echo x > data/new && rm data/new`)).toBe(`4\n${text}`.trim());
      expect(await run("git", "status", "--porcelain")).toBe("(no output)");
    }
  });

  it.each(["secrets/store.json", "secrets/key", "owner-token", "core.lock"])("is hidden when it is a core's data folder, which %s shows", async (mark) => {
    expect(await isKept(join(project, "data"))).toBe(false);
    expect(await isKept(markWith(mark))).toBe(true);
  });

  it.runIf(canLock)("is hidden when nobody can tell", async () => {
    const folder = markWith("prices.csv");
    chmodSync(folder, 0);
    try {
      expect(await isKept(folder)).toBe(true);
    } finally {
      chmodSync(folder, 0o700);
    }
  });

  it.skipIf(process.platform === "win32")("is no store of this account when another one made the mark, but root hides it too", async () => {
    const account = vi.spyOn(process as { getuid(): number }, "getuid");
    const folder = markWith("owner-token");
    account.mockReturnValue(4_000_000);
    expect(await isKept(folder)).toBe(false);
    account.mockReturnValue(0);
    expect(await isKept(folder)).toBe(true);
    account.mockRestore();
  });

  it("does not uncover a real store: not without its marks, nor with a config.yaml that was changed later", async () => {
    await storeOne();
    rmSync(join(server, "kept"), { recursive: true });
    expect(await isKept(join(server, "kept"))).toBe(true);
    rmSync(entries(), { recursive: true });
    put(join(project, "config.yaml"), "dataDir: ./real\n");
    const program = await start();
    put(join(project, "config.yaml"), "dataDir: ./other\n");
    markWith("secrets/store.json", join(project, "real"));
    expect(program.isKeptFromCommands(join(project, "real", "secrets", "key"))).toBe(true);
    expect(program.commandsNeedShield()).toBe(true);
  });

  it.each([["config.yaml", ""], ["../../config.yaml", ""], [null, "data"]])("a store beside the core's own code is found on no list (%s)", async (name, folder) => {
    const code = join(home, "code", "packages", "core");
    mkdirSync(code, { recursive: true });
    if (name) put(join(code, name), `dataDir: ${join(home, "beside")}\n`);
    const dataDir = markWith("secrets/store.json", name ? join(home, "beside") : join(code, folder));
    vi.resetModules();
    vi.doMock("../src/jail.js", async (original) => ({ ...(await original<object>()), ownCode: () => code }));
    try {
      const [known, jail] = [await import("../src/known-stores.js"), await import("../src/jail.js")];
      known.keepStoredSecretsFromCommands();
      expect(jail.isKeptFromCommands(join(dataDir, "secrets", "key"))).toBe(true);
      expect(jail.commandsNeedShield()).toBe(true);
    } finally {
      vi.doUnmock("../src/jail.js");
    }
  });

  it.each([
    ["the folder a systemd service works in", ".config/systemd/user/annex.service", (path: string) => `WorkingDirectory=${path.replace(/%/g, "%%")}\n`],
    ["the folder a macOS service works in", "Library/LaunchAgents/ai.annex.core.plist", (path: string) => `<key>WorkingDirectory</key>\n  <string>${path.replace(/&/g, "&amp;")}</string>\n`],
  ])("a store in %s is found on no list", async (_where, file, text) => {
    const folder = join(home, "50% & more");
    put(join(home, file), text(folder));
    expect(await isKept(markWith("secrets/store.json", join(folder, "data")))).toBe(true);
  });

  it("the store that a macOS service's configuration names is found on no list", async () => {
    put(join(home, "a&b", "config.yaml"), "dataDir: ./kept\n");
    put(join(home, "Library/LaunchAgents/ai.annex.core.plist"), `<key>AGENT_PLATFORM_CONFIG</key>\n    <string>${join(home, "a&amp;b", "config.yaml")}</string>\n`);
    expect(await isKept(join(home, "a&b", "kept"))).toBe(true);
  });
});

describe.runIf(jailAvailable())("an agent of a terminal program started in a project of its own", () => {
  const call = (command: string): Turn => ({ content: "", toolCalls: [{ id: "one", name: "run_command", arguments: JSON.stringify({ command }) }] });
  const heard: string[] = [];
  const turn = () => {
    const plan = [call("node look.js")];
    return async (req: { messages: unknown[] }): Promise<Turn> => (heard.push(JSON.stringify(req.messages)), plan.shift() ?? { content: "Finished.", toolCalls: [] });
  };

  beforeEach(async () => {
    heard.length = 0;
    await storeOne();
    const wanted = ["kept/secrets/store.json", "kept/secrets/key", "kept/owner-token", "config.yaml"].map((name) => join(server, name));
    put(join(project, "look.js"), `const read = ${JSON.stringify(wanted)}.filter((p) => { try { return require("fs").readFileSync(p).length > 0; } catch { return false; } }); console.log("could read " + read.length);`);
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "start");
    vi.resetModules();
  });

  it("cannot open the store in annex-chat", async () => {
    const lines = ["look", "/exit"];
    const { runChat } = await import("../src/chat.js");
    await runChat([], { env: {}, cwd: project, write: () => undefined, line: () => undefined, read: async () => lines.shift() ?? null, turn: turn(), home: join(home, ".annex"), providers: [{ id: "fake", baseUrl: "http://fake.invalid/v1" }], modelsFor: async () => ["m1"], delegates: [] });
    expect(heard.at(-1)).toContain("could read 0");
  }, 20_000);

  it("cannot open the store in annex-code", async () => {
    const { runCode } = await import("../src/code.js");
    await runCode(["--base-url", "http://fake.invalid/v1", "--model", "m", "look"], { out: () => undefined, err: () => undefined, cwd: project, env: { HOME: home }, turn: turn(), ask: async () => "x" });
    expect(heard.at(-1)).toContain("could read 0");
  }, 20_000);
});
