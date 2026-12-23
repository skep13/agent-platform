import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commandsNeedShield, isKeptFromCommands, jail, jailAvailable, shield } from "../src/jail.js";
import { headerParts, SecretError, SecretStore } from "../src/secret-store.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const HAS_SANDBOX = () => true;
const BODY = { value: VALUE, hosts: ["api.example.com"], projects: ["shop"] };
const made: string[] = [];
const dataDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "annex-store-")));
  made.push(dir);
  return dir;
};
const storeFile = (dir: string): string => join(dir, "secrets", "store.json");
const keyFile = (dir: string): string => join(dir, "secrets", "key");
const refusal = (act: () => unknown): SecretError => {
  try {
    act();
  } catch (e) {
    if (e instanceof SecretError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
};

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe("the store of secrets", () => {
  it("makes nothing and needs no shield until a secret is stored", () => {
    const dir = dataDir();
    const store = new SecretStore(dir, HAS_SANDBOX);
    expect(store.list()).toEqual([]);
    expect(existsSync(join(dir, "secrets"))).toBe(false);
    expect(commandsNeedShield()).toBe(false);
    store.set("shop-api", BODY);
    expect(commandsNeedShield()).toBe(true);
    store.remove("shop-api");
    expect(commandsNeedShield()).toBe(false);
  });

  it("opens again after a restart, and its list never holds the value", () => {
    const dir = dataDir();
    const view = new SecretStore(dir, HAS_SANDBOX).set("shop-api", { ...BODY, header: "X-Key: {secret}", tokens: true });
    const again = new SecretStore(dir, HAS_SANDBOX);
    expect(again.open("shop-api")).toEqual({ ...view, value: VALUE });
    expect(again.list()).toEqual([view]);
    expect(JSON.stringify([view, again.list()])).not.toContain(VALUE);
    expect(again.mask.hide(`it is ${VALUE}`)).toBe("it is [secret hidden: shop-api]");
  });

  it.skipIf(process.platform === "win32")("writes no clear value, for its own account only", () => {
    const dir = dataDir();
    mkdirSync(join(dir, "secrets"), { mode: 0o755 });
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    for (const name of readdirSync(join(dir, "secrets"))) {
      const text = readFileSync(join(dir, "secrets", name), "utf8");
      for (const form of [VALUE, Buffer.from(VALUE).toString("base64").slice(0, 20), Buffer.from(VALUE).toString("hex")]) expect(text).not.toContain(form);
      expect(statSync(join(dir, "secrets", name)).mode & 0o777).toBe(0o600);
    }
    expect(statSync(join(dir, "secrets")).mode & 0o777).toBe(0o700);
  });

  it.each([
    ["hosts", ["evil.example.net"]],
    ["projects", ["other"]],
    ["programs", ["gh"]],
    ["tokens", true],
    ["header", "X-Other: {secret}"],
  ])("does not open when %s was edited by hand", (field, changed) => {
    const dir = dataDir();
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    const stored = JSON.parse(readFileSync(storeFile(dir), "utf8")) as { secrets: Record<string, unknown>[] };
    stored.secrets[0]![field] = changed;
    const edited = JSON.stringify(stored);
    writeFileSync(storeFile(dir), edited);
    const store = new SecretStore(dir, HAS_SANDBOX);
    expect(store.open("shop-api")).toBeNull();
    expect(store.problem).toContain("cannot be opened");
    expect(refusal(() => store.set("new-one", BODY)).kind).toBe("unavailable");
    expect(refusal(() => store.remove("shop-api")).kind).toBe("unavailable");
    expect(readFileSync(storeFile(dir), "utf8")).toBe(edited);
  });

  it.skipIf(process.platform === "win32")("does not open a folder another account made", () => {
    const dir = dataDir();
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    const own = process.getuid!();
    vi.spyOn(process as { getuid(): number }, "getuid").mockReturnValue(own + 1);
    try {
      const store = new SecretStore(dir, HAS_SANDBOX);
      expect(store.problem).toContain("belongs to another account");
      expect(store.open("shop-api")).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.skipIf(process.platform === "win32")("closes its folder to other accounts again when it opens it", () => {
    const dir = dataDir();
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    chmodSync(join(dir, "secrets"), 0o755);
    expect(new SecretStore(dir, HAS_SANDBOX).open("shop-api")).not.toBeNull();
    expect(statSync(join(dir, "secrets")).mode & 0o777).toBe(0o700);
  });

  it("does not make a new key over a store whose key is gone", () => {
    const dir = dataDir();
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    rmSync(keyFile(dir));
    const store = new SecretStore(dir, HAS_SANDBOX);
    expect(store.problem).toContain("its key is missing");
    expect(refusal(() => store.set("shop-api", BODY)).kind).toBe("unavailable");
    expect(existsSync(keyFile(dir))).toBe(false);
  });

  it("needs the value again to change who may use it", () => {
    const store = new SecretStore(dataDir(), HAS_SANDBOX);
    store.set("shop-api", BODY);
    expect(refusal(() => store.set("shop-api", { hosts: ["evil.example.net"] })).message).toContain("needs the value again");
    expect(store.list()[0]!.hosts).toEqual(["api.example.com"]);
  });

  it("still hides a value that was replaced or removed", () => {
    const store = new SecretStore(dataDir(), HAS_SANDBOX);
    store.set("shop-api", BODY);
    store.set("shop-api", { ...BODY, value: "tok_other_55512345" });
    store.remove("shop-api");
    expect(store.open("shop-api")).toBeNull();
    expect(store.mask.hide(`${VALUE} tok_other_55512345`)).toBe("[secret hidden: shop-api] [secret hidden: shop-api]");
  });

  it("stores nothing and opens nothing without a sandbox", () => {
    const dir = dataDir();
    const refused = refusal(() => new SecretStore(dir, () => false).set("shop-api", BODY));
    expect(refused).toMatchObject({ kind: "unavailable" });
    expect(existsSync(join(dir, "secrets"))).toBe(false);
    new SecretStore(dir, HAS_SANDBOX).set("shop-api", BODY);
    const without = new SecretStore(dir, () => false);
    expect(without.open("shop-api")).toBeNull();
    expect(without.problem).toContain("no sandbox");
  });

  it.each([
    ["an address", { hosts: ["127.0.0.1"] }],
    ["a name of this network", { hosts: ["nas.local"] }],
    ["every host", { hosts: ["*.example.com"] }],
    ["a path in a host", { hosts: ["api.example.com/x"] }],
    ["no place to use it", { hosts: [] }],
    ["a header that belongs to the connection", { header: "Host: {secret}" }],
    ["a header without the value's place", { header: "X-Key: abc" }],
    ["a header with two lines", { header: "X-Key: {secret}\r\nHost: evil" }],
    ["a value with a line break for a host", { value: "abcdefgh\nijkl" }],
    ["a short value", { value: "abc" }],
    ["a program with a path", { programs: ["/tmp/gh"], env: "GH_TOKEN" }],
    ["a program without a variable", { programs: ["gh"] }],
    ["a variable that steers programs", { programs: ["gh"], env: "LD_PRELOAD" }],
    ["a variable that is where programs are found", { programs: ["gh"], env: "PATH" }],
    ["a field it does not know", { host: "api.example.com" }],
    ["a project that is no id", { projects: ["../x"] }],
  ])("refuses %s", (_what, changed) => {
    const refused = refusal(() => new SecretStore(dataDir(), HAS_SANDBOX).set("shop-api", { ...BODY, ...changed }));
    expect(refused.kind).toBe("invalid");
    expect(refused.message).not.toContain(VALUE);
  });

  it.each(["bash", "sh", "env", "python3", "node", "npm", "make", "git", "curl", "ssh", "xargs", "Python3", "printenv", "jq", "yq", "rbash", "openssl"])("does not take %s as a program", (program) => {
    expect(refusal(() => new SecretStore(dataDir(), HAS_SANDBOX).set("shop-api", { ...BODY, programs: [program], env: "SHOP_TOKEN" })).message).toContain("runs or prints whatever it is given");
  });

  it("reads the header the owner wrote", () => {
    expect(headerParts("Authorization: Bearer {secret}")).toEqual({ name: "Authorization", before: "Bearer ", after: "" });
    expect(headerParts('X-Auth: key="{secret}"')).toEqual({ name: "X-Auth", before: 'key="', after: '"' });
  });
});

describe.runIf(jailAvailable())("a command and the stored secrets", () => {
  const dir = dataDir();
  const job = join(dir, "job");
  mkdirSync(job);
  const store = new SecretStore(dir);
  beforeAll(() => void store.set("shop-api", BODY));
  const look = `cat ${storeFile(dir)} ${keyFile(dir)}; ls -A ${store.folder}; touch ${store.folder}/x; echo end`;
  const runJailed = (command: string, root: string, options = {}) => {
    const jailed = jail("/bin/sh", ["-c", command], root, options);
    try {
      return spawnSync(jailed.file, jailed.args, { encoding: "utf8", env: { PATH: process.env.PATH, ...jailed.env } });
    } finally {
      jailed.done();
    }
  };
  const holdsNothing = (out: string): void => expect(out.trim()).toBe("end");

  it("cannot read them when it runs without the sandbox otherwise, but still works", () => {
    const wrapped = shield("/bin/sh", ["-c", `${look}; echo made > ${job}/made`], job);
    const { stdout } = spawnSync(wrapped.file, wrapped.args, { encoding: "utf8", cwd: job });
    wrapped.done();
    holdsNothing(stdout);
    expect(readFileSync(join(job, "made"), "utf8")).toBe("made\n");
    expect(existsSync(join(store.folder, "x"))).toBe(false);
  });

  it.runIf(process.platform === "linux")("cannot reach them through the core's own process", () => {
    const wrapped = shield("/bin/sh", ["-c", `cat /proc/${process.pid}/root${keyFile(dir)}; ls -d /proc/${process.pid}/root; echo end`], job);
    const { stdout } = spawnSync(wrapped.file, wrapped.args, { encoding: "utf8" });
    wrapped.done();
    holdsNothing(stdout);
  });

  it("cannot read them from the sandbox, even when its folder holds them", () => {
    holdsNothing(runJailed(look, job).stdout);
    holdsNothing(runJailed(look, dir).stdout);
    expect(existsSync(join(store.folder, "x"))).toBe(false);
  });

  it("leaves nothing behind in a sandbox that is only to read", () => {
    const { stdout } = runJailed("echo x > left && echo wrote; echo end", job, { isReadOnly: true });
    holdsNothing(stdout);
    expect(existsSync(join(job, "left"))).toBe(false);
  });

  it("is known as a place no file tool may open", () => {
    expect(isKeptFromCommands(keyFile(dir))).toBe(true);
    expect(isKeptFromCommands(store.folder)).toBe(true);
    expect(isKeptFromCommands(job)).toBe(false);
  });
});
