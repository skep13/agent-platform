import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jailAvailable } from "../src/jail.js";
import type { Turn } from "../src/llm.js";

const disk = vi.hoisted(() => ({ isFull: false, ofAnother: "", code: "EPERM", isHeld: false, foldersSynced: [] as string[][] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const fsyncSync = (fd: number): void => {
    if (disk.isFull) throw new Error("no space left on device");
    fs.fsyncSync(fd);
    if (process.platform === "linux" && fs.fstatSync(fd).isDirectory()) disk.foldersSynced.push(fs.readdirSync(`/proc/self/fd/${fd}`));
  };
  const refuseFor = (path: unknown): void => {
    if (disk.ofAnother && path === disk.ofAnother) throw Object.assign(new Error(`${disk.code}: refused, '${disk.ofAnother}'`), { code: disk.code });
  };
  const chmodSync: typeof fs.chmodSync = (path, mode) => (refuseFor(path), fs.chmodSync(path, mode));
  const renameSync: typeof fs.renameSync = (from, to) => {
    if (disk.isHeld) refuseFor(from);
    fs.renameSync(from, to);
  };
  return { ...fs, fsyncSync, chmodSync, renameSync };
});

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
  vi.stubEnv("XDG_CONFIG_HOME", undefined);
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

describe("a list that cannot be read", () => {
  const entry = (): string => join(entries(), readdirSync(entries()).find((name) => name.endsWith(".json"))!);
  const cutOff = (): void => writeFileSync(entry(), readFileSync(entry(), "utf8").slice(0, 20));
  const DAMAGE: [string, () => string][] = [
    ["an entry that is cut off", () => (cutOff(), entry())],
    ["an entry that is empty", () => (writeFileSync(entry(), ""), entry())],
    ["a file in its place", () => (rmSync(entries(), { recursive: true }), put(entries(), "x"), entries())],
    ["a link that leads nowhere in its place", () => (rmSync(entries(), { recursive: true }), symlinkSync(join(home, "gone"), entries()), entries())],
    ...(canLock ? [["an entry nobody may read", () => (chmodSync(entry(), 0), entry())], ["a folder nobody may read", () => (chmodSync(entries(), 0), entries())]] as [string, () => string][] : []),
  ];
  const terminal = async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const program = await freshProgram();
    program.keepStoredSecretsFromCommands();
    return program;
  };
  afterEach(() => {
    if (existsSync(entries()) && statSync(entries()).isDirectory()) chmodSync(entries(), 0o700);
  });

  it.each(DAMAGE)("stops every command of an agent, names the file and says what to do: %s", async (_what, damage) => {
    await storeOne();
    const damaged = damage();
    await terminal();
    const { runProgram, DEFAULT_COMMAND_POLICY } = await import("../src/tools.js");
    for (const [words, jail] of [[["node", "-v"], false], [["node", "-v"], true], [["git", "status"], false]] as const) {
      const { ran, output } = await runProgram([...words], { ...COMMAND, policy: DEFAULT_COMMAND_POLICY, root: project, jail });
      expect(ran, words.join(" ")).toBe(false);
      expect(output).toContain(damaged);
      expect(output).toContain("annex secret repair");
    }
  });

  it("stops every other way an agent starts a program", async () => {
    await storeOne();
    cutOff();
    const { shield, jail: startInJail } = await terminal();
    const [{ runDelegate }, { McpClient }, { RunStore }, { Alerts }, { SubscriptionWorkers }, { normalizeConfig }, { refuseHiddenFoldersIn }] = await Promise.all([import("../src/delegates.js"), import("../src/mcp.js"), import("../src/runs.js"), import("../src/alerts.js"), import("../src/subscriptions.js"), import("../src/config.js"), import("../src/jail.js")]);
    const node = process.execPath;
    const reason = "annex secret repair";
    await expect(runDelegate({ name: "fake", command: node, args: ["-v"], description: "" }, "x", project)).rejects.toThrow(jailAvailable() ? reason : "no sandbox");
    await expect(new McpClient({ name: "notes", command: node, args: ["-v"] }).start()).rejects.toThrow(jailAvailable() ? reason : "no sandbox");
    const runs = new RunStore({ dataDir: join(home, "runs"), resolveRepo: () => project, trackers: () => ({}), alerts: new Alerts(() => []) });
    expect(JSON.stringify(runs.get(runs.start({ name: "long", command: [node, "-v"] }).id))).toContain(jailAvailable() ? reason : "no sandbox");
    const settings = normalizeConfig({ dataDir: join(home, "subs"), subscriptions: { opencode: { enabled: true, command: node, args: ["-v", "--", "{task}"], allowUnsandboxed: true } } });
    expect(new SubscriptionWorkers(settings.subscriptions, settings.dataDir).status("opencode")).toMatchObject({ available: false, reason: expect.stringContaining(reason) });
    expect(() => refuseHiddenFoldersIn(project)).toThrow(reason);
    if (!jailAvailable()) return;
    expect(() => shield("/bin/true", [], project)).toThrow(reason);
    expect(() => startInJail("/bin/true", [], project)).toThrow(reason);
  });

  it.runIf(jailAvailable())("still hides the stores it can name, and every usual place, from what the core runs itself", async () => {
    await storeOne();
    cutOff();
    const secondStore = join(home, "second");
    (await freshProgram()).openStore(secondStore).set("shop-api", BODY);
    const serviceData = join(home, "of-the-service");
    put(join(home, "service", "config.yaml"), `dataDir: ${serviceData}\n`);
    put(join(home, ".config", "systemd", "user", "annex.service"), `[Service]\nEnvironment="AGENT_PLATFORM_CONFIG=${join(home, "service", "config.yaml")}"\n`);
    const namedData = join(home, "named-data");
    put(join(home, "named", "config.yaml"), `dataDir: ${namedData}\n`);
    vi.stubEnv("AGENT_PLATFORM_CONFIG", join(home, "named", "config.yaml"));
    const wanted = [secondStore, serviceData, namedData, join(home, ".annex", "data")].map((folder) => join(folder, "owner-token"));
    wanted.forEach((path) => put(path, "owner"));
    vi.stubEnv("PATH", [join(home, ".annex", "data"), process.env.PATH].join(delimiter));
    const { shield } = await terminal();
    const started = shield("/bin/cat", [...wanted, join(home, "service", "config.yaml"), join(project, "seen")], project, { isHelper: true });
    put(join(project, "seen"), "seen");
    const { stdout } = spawnSync(started.file, started.args, { encoding: "utf8" });
    started.done();
    expect(stdout).toBe("seen");
  });

  it.each(DAMAGE)("is rebuilt by the owner, and commands run again: %s", async (what, damage) => {
    await storeOne();
    damage();
    const core = await terminal();
    const store = core.openStore(join(server, "kept"), config);
    damage();
    expect(core.commandsNeedShield()).toBe(true);
    expect(store.listProblem).toContain("annex secret repair");
    expect(store.repairList()).toEqual({ stores: [join(server, "kept")], stillDamaged: [], setAside: what.includes("in its place") ? [expect.stringContaining(".damaged")] : [] });
    expect(store.listProblem).toBeNull();
    const other = await terminal();
    expect(other.isKeptFromCommands(join(server, "kept", "secrets", "key"))).toBe(true);
  });

  it.runIf(canLock)("is rebuilt with another core's store on it, when only the right to read that entry was missing", async () => {
    await storeOne();
    chmodSync(entry(), 0);
    const core = await terminal();
    expect(core.openStore(join(home, "third")).repairList()).toEqual({ stores: [join(server, "kept")], setAside: [], stillDamaged: [] });
    expect(core.storeListProblem()).toBeNull();
  });

  it("says which entry could not be rebuilt, keeps its text, and puts back the stores in the usual places", async () => {
    await storeOne();
    cutOff();
    (await freshProgram()).openStore(join(home, ".annex", "data")).set("shop-api", BODY);
    rmSync(join(entries(), readdirSync(entries()).find((name) => readFileSync(join(entries(), name), "utf8").includes(".annex"))!));
    const core = await terminal();
    const { stores, setAside } = core.openStore(join(home, "third")).repairList();
    expect(stores).toEqual([join(home, ".annex", "data")]);
    expect(setAside).toHaveLength(1);
    expect(readFileSync(setAside[0]!, "utf8")).toHaveLength(20);
    expect(core.storeListProblem()).toBeNull();
  });

  const listTwo = async (): Promise<string> => {
    await storeOne();
    const first = entry();
    (await freshProgram()).openStore(join(home, "second")).set("shop-api", BODY);
    return first;
  };

  it("keeps the stores that can still be read when the list is a link with a damaged entry", async () => {
    const damaged = basename(await listTwo());
    renameSync(entries(), join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), entries());
    writeFileSync(join(home, "elsewhere", damaged), "{");
    const core = await terminal();
    const { stores, setAside, stillDamaged } = core.openStore(join(home, "third")).repairList();
    expect(stores).toEqual([join(home, "second")]);
    expect(setAside).toEqual([expect.stringMatching(/secret-stores\.[^/]+\.damaged$/), join(setAside[0]!, damaged)]);
    expect(readFileSync(setAside[1]!, "utf8")).toBe("{");
    expect(stillDamaged).toEqual([]);
    expect(lstatSync(entries()).isDirectory()).toBe(true);
    expect(core.storeListProblem()).toBeNull();
    expect(core.isKeptFromCommands(join(home, "second", "secrets", "key"))).toBe(true);
  });

  it.each([false, true])("names an entry of another account and goes on with the rest (it cannot be moved either: %s)", async (isHeld) => {
    const ofAnother = await listTwo();
    writeFileSync(ofAnother, "{");
    const cut = join(entries(), `${"a".repeat(64)}.json`);
    put(cut, "{");
    const core = await terminal();
    Object.assign(disk, { ofAnother, isHeld });
    try {
      const { stores, setAside, stillDamaged } = core.openStore(join(home, "third")).repairList();
      expect(stores).toEqual([join(home, "second")]);
      expect(setAside.map((path) => path.split(".json")[0]).sort()).toEqual([cut, ...(isHeld ? [] : [ofAnother])].map((path) => path.split(".json")[0]).sort());
      expect(stillDamaged).toEqual(isHeld ? [expect.stringMatching(/\.json \(EPERM/)] : []);
      if (isHeld) expect(stillDamaged[0]).toContain(ofAnother);
      expect(core.storeListProblem() === null).toBe(!isHeld);
    } finally {
      Object.assign(disk, { ofAnother: "", isHeld: false });
    }
  });

  it.each(["EROFS", "EACCES", "ENOENT"])("goes on with the rest when an entry cannot be made readable for another reason (%s)", async (code) => {
    const ofAnother = await listTwo();
    writeFileSync(ofAnother, "{");
    const core = await terminal();
    Object.assign(disk, { ofAnother, code, isHeld: true });
    try {
      const { stores, stillDamaged } = core.openStore(join(home, "third")).repairList();
      expect(stores).toEqual([join(home, "second")]);
      expect(stillDamaged).toEqual([expect.stringContaining(`${ofAnother} (${code}`)]);
      expect(core.storeListProblem()).not.toBeNull();
    } finally {
      Object.assign(disk, { ofAnother: "", code: "EPERM", isHeld: false });
    }
  });

  it("names the list itself when what is in its place cannot be moved, and makes no other", async () => {
    await storeOne();
    rmSync(entries(), { recursive: true });
    writeFileSync(entries(), "x");
    const core = await terminal();
    Object.assign(disk, { ofAnother: entries(), isHeld: true });
    try {
      expect(core.openStore(join(home, "third")).repairList()).toEqual({ stores: [], setAside: [], stillDamaged: [expect.stringContaining(`${entries()} (EPERM`)] });
      expect(core.storeListProblem()).not.toBeNull();
    } finally {
      Object.assign(disk, { ofAnother: "", isHeld: false });
    }
    expect(readFileSync(entries(), "utf8")).toBe("x");
  });

  it("puts no data folder on the list that holds no secret", async () => {
    put(join(home, ".annex", "data", "owner-token"), "owner");
    put(entries(), "x");
    const core = await terminal();
    expect(core.openStore(join(home, "third")).repairList().stores).toEqual([]);
  });

  it.runIf(process.platform === "linux")("is safe from a power cut once a secret is stored: the folder is synced with the entry in it", async () => {
    disk.foldersSynced.length = 0;
    await storeOne();
    expect(disk.foldersSynced).toContainEqual([basename(entry())]);
  });

  it.runIf(jailAvailable())("stops the check of a skill, and says so in its result", async () => {
    await storeOne();
    cutOff();
    await terminal();
    const { runStoreCheck } = await import("../src/skill-store.js");
    const skills = join(home, "skills-to-check");
    put(join(skills, "look", "SKILL.md"), "---\nname: look\ndescription: Looks at a file.\n---\n\nLook.\n");
    put(join(skills, "look", "check.sh"), "exit 0\n");
    const [temporary, temporaryBefore] = [join(home, "tmp"), process.env.TMPDIR];
    mkdirSync(temporary);
    vi.stubEnv("TMPDIR", temporary);
    expect(await runStoreCheck(skills, join(home, "skills-home"), "look")).toMatchObject({ status: "error", exitCode: null, output: expect.stringContaining("annex secret repair") });
    expect(readdirSync(temporary)).toEqual([]);
    vi.stubEnv("TMPDIR", temporaryBefore);
  });

  it("is rebuilt by nobody but the owner", async () => {
    await storeOne();
    cutOff();
    const core = await terminal();
    const [{ Hono }, { secretRoutes }] = [await import("hono"), await import("../src/secret-routes.js")];
    const ask = async (kind: string, isOwnerKnown: boolean, method = "POST", path = "/api/secret-stores/repair") => {
      const app = new Hono<{ Variables: { principal: unknown } }>();
      app.use(async (c, next) => (c.set("principal", { kind, name: "x" }), next()));
      secretRoutes(core.openStore(join(home, "third")), isOwnerKnown)(app as never);
      const answer = await app.request(path, { method });
      return { status: answer.status, body: (await answer.json()) as { problem?: string } };
    };
    expect((await ask("named", true)).status).toBe(403);
    expect((await ask("owner", false)).status).toBe(409);
    expect((await ask("owner", true, "GET", "/api/secrets")).body.problem).toContain("annex secret repair");
    expect((await ask("owner", true)).status).toBe(200);
    expect(core.storeListProblem()).toBeNull();
  });

  it("is never half written: a full disk leaves the old entry whole, and nothing beside it", async () => {
    await storeOne();
    const before = readFileSync(entry(), "utf8");
    disk.isFull = true;
    try {
      const store = (await terminal()).openStore(join(server, "kept"), join(home, "moved.yaml"));
      expect(() => store.set("other", BODY)).toThrow("No secret was stored");
    } finally {
      disk.isFull = false;
    }
    expect(readFileSync(entry(), "utf8")).toBe(before);
    expect(readdirSync(entries())).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")("is for its own account only, and no link to another folder", async () => {
    mkdirSync(entries(), { recursive: true });
    chmodSync(entries(), 0o755);
    await storeOne();
    expect(statSync(entries()).mode & 0o777).toBe(0o700);
    rmSync(entries(), { recursive: true });
    mkdirSync(join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), entries());
    const store = (await terminal()).openStore(join(home, "second"));
    expect(() => store.set("shop-api", BODY)).toThrow("is not a plain folder");
    expect(readdirSync(join(home, "elsewhere"))).toEqual([]);
  });
});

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
