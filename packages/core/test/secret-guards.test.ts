import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startRuntime } from "../src/containers.js";
import { runHardenedGit } from "../src/git-hardening.js";
import { DEFAULT_GITHUB, pushBranch, readToken } from "../src/github.js";
import { jailAvailable, protectFromJail } from "../src/jail.js";
import { listProgram, whatChanged } from "../src/listed-program.js";
import type { Sandbox } from "../src/sandbox.js";
import { SecretStore } from "../src/secret-store.js";
import { SecretDesk } from "../src/secret-tools.js";
import { DEFAULT_COMMAND_POLICY, runProgram, type ToolContext } from "../src/tools.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-guards-")));
const home = join(base, "home");
const project = join(home, "projects", "app");
const dataDir = join(home, "core-data");
const system = join(base, "system");
const PATH = process.env.PATH!;
const put = (path: string, text: string, mode = 0o755): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
};
const context = (changed: Partial<ToolContext> = {}): ToolContext => ({ root: project, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, ...changed });
const pathOf = (...folders: string[]): void => void vi.stubEnv("PATH", [...folders, PATH].join(delimiter));
let store: SecretStore;

beforeAll(() => {
  mkdirSync(project, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: project });
});
beforeEach(() => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  store = new SecretStore(dataDir, () => true);
  store.set("shop-api", { value: VALUE, hosts: ["api.example.com"] });
  protectFromJail(dataDir);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(system, { recursive: true, force: true });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe.runIf(jailAvailable())("folders no command may write in, unattended too", () => {
  it.each([false, true])("the whole home folder is no project (unattended: %s)", async (jail) => {
    expect(await runProgram(["sh", "-c", "echo ran"], context({ root: home, jail }))).toMatchObject({ ok: false, ran: false, output: expect.stringContaining("holds your whole home folder") });
  });

  it("the core's own code is only to read for an unattended command", async () => {
    const own = resolve(import.meta.dirname, "..", "..", "..");
    const left = join(own, "packages", "core", "annex-left-by-a-guard-test");
    try {
      expect((await runProgram(["sh", "-c", `(echo x > ${left} && echo wrote) 2>/dev/null; echo end`], context({ root: own, jail: true }))).output).toBe("end");
      expect(existsSync(left)).toBe(false);
    } finally {
      rmSync(left, { force: true });
    }
  }, 60_000);
});

describe.runIf(jailAvailable())("programs that lie in a hidden folder", () => {
  it("run when their folder is on the PATH, and only that folder is shown", async () => {
    put(join(home, ".odd-tool", "bin", "odd"), '#!/bin/sh\ncat "$(dirname "$0")/../token" 2>/dev/null; echo odd\n');
    put(join(home, ".odd-tool", "token"), "sign-in-5521");
    pathOf(join(home, ".odd-tool", "bin"));
    expect((await runProgram(["odd"], context())).output).toBe("odd");
  });

  it("run when they are named by their full path", async () => {
    const odd = put(join(home, ".odd-tool", "bin", "odd"), "#!/bin/sh\necho odd\n");
    expect((await runProgram([odd], context())).output).toBe("odd");
  });

  it("a folder on the PATH that holds a sign-in stays hidden", async () => {
    put(join(home, ".docker", "config.json"), "sign-in-5521", 0o600);
    pathOf(join(home, ".docker"));
    expect((await runProgram(["sh", "-c", `cat ${home}/.docker/config.json 2>/dev/null; echo end`], context())).output).toBe("end");
  });

  it("the PATH opens neither the core's own folders nor one that holds something hidden", async () => {
    put(join(dataDir, "owner-token"), "sign-in-5521", 0o600);
    put(join(home, ".holds", "inner", "token"), "sign-in-5521", 0o600);
    protectFromJail(join(home, ".holds", "inner"));
    pathOf(dataDir, store.folder, join(home, ".holds"));
    expect((await runProgram(["sh", "-c", `cat ${dataDir}/owner-token ${store.folder}/key ${home}/.holds/inner/token 2>/dev/null; echo end`], context())).output).toBe("end");
  });
});

describe.runIf(jailAvailable() && process.platform === "linux")("what the core's own programs may reach", () => {
  const ourNetwork = process.platform === "linux" ? readlinkSync("/proc/self/ns/net") : "";
  const sandbox = { repo: project, path: project, branch: "main" } as Sandbox;
  const heard = (): string => readFileSync(join(project, "heard"), "utf8");
  const spyGit = (): void => {
    put(join(system, "git"), `#!/bin/sh\ncase "$*" in *--show-origin*) exit 0;; esac\n{ echo "args $*"; echo "network $(/usr/bin/readlink /proc/self/ns/net)"; /usr/bin/env; } > ${project}/heard\n`);
    pathOf(system);
  };
  afterEach(() => rmSync(join(project, "heard"), { force: true }));

  it("gh has no network to hand its token out over", async () => {
    put(join(system, "gh"), "#!/bin/sh\nreadlink /proc/self/ns/net\n");
    pathOf(system);
    vi.stubEnv("GITHUB_TOKEN", "");
    const network = await readToken({ ...DEFAULT_GITHUB, tokenEnv: "NONE_SUCH" });
    expect(network).toMatch(/^net:/);
    expect(network).not.toBe(ourNetwork);
  });

  it("git has the network only to push and fetch, and is told to leave the system's settings alone", async () => {
    spyGit();
    await runHardenedGit(project, ["status"]);
    expect(heard()).toMatch(/network net:/);
    expect(heard()).toContain("GIT_CONFIG_NOSYSTEM=1");
    expect(heard()).not.toContain(ourNetwork);
    await runHardenedGit(project, ["fetch", "origin"]);
    expect(heard()).toContain(`network ${ourNetwork}`);
  });

  it("git gets the token for an https push, for that host only, and nothing of the environment", async () => {
    spyGit();
    vi.stubEnv("SHOP_PASSWORD", "from-the-environment");
    await pushBranch(sandbox, DEFAULT_GITHUB, "https://github.com/shop/app.git", "tok-of-gh");
    const env = Object.fromEntries(heard().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    const at = Object.keys(env).find((key) => env[key] === "http.https://github.com/.extraheader")!;
    expect(at).toMatch(/^GIT_CONFIG_KEY_\d+$/);
    expect(env[at.replace("KEY", "VALUE")]).toBe(`AUTHORIZATION: basic ${Buffer.from("x-access-token:tok-of-gh").toString("base64")}`);
    expect(heard()).toContain("push");
    expect(heard()).not.toContain("from-the-environment");
  });

  it("git reads neither the home folder's settings nor the system's", async () => {
    put(join(home, ".gitconfig"), "[user]\n\tname = planted\n", 0o600);
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, ".gitconfig"));
    vi.stubEnv("GIT_CONFIG_SYSTEM", join(home, ".gitconfig"));
    expect(await runHardenedGit(project, ["config", "--list", "--show-scope"])).not.toMatch(/^(global|system)|planted/m);
  });
});

describe("Podman, which can't start behind the shield", () => {
  it.skipIf(process.platform === "win32")("is taken from outside the home folder, with an environment of its own and none of the owner's settings", () => {
    put(join(system, "podman"), "#!/bin/sh\n");
    put(join(home, "bin", "podman"), "#!/bin/sh\n");
    pathOf(join(home, "bin"), system);
    vi.stubEnv("NODE_OPTIONS", "--require ./evil.js");
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    vi.stubEnv("CONTAINER_HOST", "unix:///run/shop.sock");
    const start = startRuntime("podman", ["ps"], process.env, { SHOP_TOKEN: "given" });
    const settings = start.env.XDG_CONFIG_HOME!;
    expect(start).toMatchObject({ file: join(system, "podman"), args: ["ps"] });
    expect(Object.keys(start.env).sort()).toEqual(expect.arrayContaining(["CONTAINER_HOST", "HOME", "LANG", "PATH", "SHOP_TOKEN", "XDG_CONFIG_HOME"]));
    expect(start.env).not.toHaveProperty("NODE_OPTIONS");
    expect(start.env.PATH!.split(delimiter)).not.toContain(join(home, "bin"));
    expect(settings.startsWith(home)).toBe(false);
    expect(readdirSync(settings)).toEqual([]);
    start.done();
    expect(existsSync(settings)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("a listed program", () => {
  const listed = () => {
    put(join(system, "shopcli"), "#!/bin/sh\necho \"PATH=$PATH\"\n");
    pathOf(system);
    return listProgram("shopcli");
  };

  it("that belongs to another account is refused, when it is listed and later", () => {
    const program = listed();
    expect(whatChanged(program)).toBeNull();
    vi.spyOn(process as { getuid(): number }, "getuid").mockReturnValue(4_000_000);
    expect(whatChanged(program)).toContain("belongs to another account");
    expect(() => listProgram("shopcli")).toThrow("belongs to another account");
  });

  it("that can no longer be run counts as changed", () => {
    const program = listed();
    chmodSync(join(system, "shopcli"), 0o644);
    expect(whatChanged(program)).toBe("it can no longer be run");
  });

  it.runIf(jailAvailable())("finds no program of its own in the job's folder", async () => {
    listed();
    mkdirSync(join(project, "bin"), { recursive: true });
    vi.stubEnv("PATH", [join(project, "bin"), "bin", system, PATH].join(delimiter));
    store.set("cli-key", { value: "zz_9911_other_value", programs: ["shopcli"], env: "SHOP_TOKEN", projects: ["shop"], trustPrograms: true });
    const run = new SecretDesk(store).tools(() => ({ ids: [], project: "shop", hasProject: true, byToken: false }), () => undefined).find((tool) => tool.spec.name === "run_with_secret")!;
    const { output } = await run.run({ secret: "cli-key", command: "shopcli" }, context({ jail: true, approve: async () => true }));
    const folders = /PATH=(.*)/.exec(output)![1]!.split(delimiter);
    expect(folders).toContain(system);
    expect(folders).not.toContain(join(project, "bin"));
    expect(folders).not.toContain("bin");
  });
});
