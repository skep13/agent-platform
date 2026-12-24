import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { addAllowedHost, normalizeConfig, withEnvHosts } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const CONFIG = `# my core
server:
  port: 4400
  allowedHosts: [] # names a tunnel or proxy uses
providers:
  - id: home
    baseUrl: http://127.0.0.1:8080/v1
`;

const LOCAL = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
const json = { "content-type": "application/json" };

function setup(opts: { path?: string | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "annex-hosts-"));
  const path = join(dir, "config.yaml");
  writeFileSync(path, CONFIG);
  const config = normalizeConfig({ server: { auth: "token" } });
  const auth = new Auth(join(dir, "data"));
  const owner = readFileSync(auth.ownerTokenPath, "utf8").trim();
  const named = auth.createToken("phone").token;
  const registry = new Registry(config, async () => []);
  const app = createApp(config, registry, new TaskStore(registry, async () => "x", null), auth, undefined, undefined, undefined, undefined, opts.path === undefined ? path : opts.path);
  const add = (host: string, token = owner, env: object = LOCAL, hostHeader = "127.0.0.1:4400", extra: Record<string, string> = {}) =>
    app.request("/api/server/allowed-hosts", { method: "POST", headers: { ...json, ...extra, host: hostHeader, authorization: `Bearer ${token}` }, body: JSON.stringify({ host }) }, env);
  return { app, path, dir, config, owner, named, add };
}

const canBypassFileModes = process.platform === "win32" || process.getuid?.() === 0;

describe("adding a tunnel's host name to server.allowedHosts", () => {
  it.skipIf(canBypassFileModes)("answers 409 with what to do, not 500, when the core may not change its config, as under annex install --system", async () => {
    const { add, path, dir } = setup();
    chmodSync(dir, 0o555);
    try {
      const res = await add("annex.example.com");
      expect(res.status).toBe(409);
      const error = ((await res.json()) as { error: string }).error;
      expect(error).toContain(`cannot change ${path}`);
      expect(error).toContain("annex install --system");
      expect(readFileSync(path, "utf8")).toBe(CONFIG);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it("writes it into the config file, keeps the file's comments, and shows the change", () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-hosts-file-"));
    const path = join(dir, "config.yaml");
    writeFileSync(path, CONFIG);
    expect(addAllowedHost(path, "annex.example.com")).toEqual({ path, before: [], after: ["annex.example.com"], added: true });
    const text = readFileSync(path, "utf8");
    expect(text).toContain("# my core");
    expect(text).toContain("# names a tunnel or proxy uses");
    expect(text).toContain("annex.example.com");
    expect(addAllowedHost(path, "annex.example.com").added).toBe(false);
    expect(() => addAllowedHost(path, "not a host")).toThrow(/host name/);
  });

  it("lets the owner add it from this machine, and the core accepts that host at once", async () => {
    const { app, path, add, owner } = setup();
    const res = await add("annex.example.com");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path, before: [], after: ["annex.example.com"], added: true });
    expect(readFileSync(path, "utf8")).toContain("annex.example.com");
    const through = await app.request("/api/info", { headers: { host: "annex.example.com", authorization: `Bearer ${owner}` } });
    expect(through.status).toBe(200);
  });

  it("refuses a named token, a request through a tunnel or from elsewhere, a bad name, and a core with no config file", async () => {
    const { add, named, path } = setup();
    expect((await add("annex.example.com", named)).status).toBe(403);
    expect((await add("annex.example.com", undefined, { incoming: { socket: { remoteAddress: "203.0.113.5" } } })).status).toBe(403);
    expect((await add("annex.example.com", undefined, LOCAL, "annex.example.com")).status).toBe(403);
    expect((await add("bad host")).status).toBe(400);
    expect(readFileSync(path, "utf8")).toBe(CONFIG);
    const bare = setup({ path: null });
    const res = await bare.add("annex.example.com");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/no config file/);
  });

  it("refuses a request that came through a proxy on this machine", async () => {
    const { add, path } = setup();
    for (const header of ["x-forwarded-for", "forwarded", "via", "cf-connecting-ip", "x-real-ip"]) {
      expect((await add("annex.example.com", undefined, LOCAL, "127.0.0.1:4400", { [header]: "203.0.113.5" })).status, header).toBe(403);
    }
    expect(readFileSync(path, "utf8")).toBe(CONFIG);
  });

  it("refuses a config.yaml that is a symbolic link instead of replacing it", async () => {
    const { add, path, dir } = setup();
    const real = join(dir, "real.yaml");
    writeFileSync(real, CONFIG);
    const { rmSync } = await import("node:fs");
    rmSync(path);
    symlinkSync(real, path);
    const res = await add("annex.example.com");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/symbolic link/);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf8")).toBe(CONFIG);
  });

  it("never writes through a planted temporary file, and leaves no temporary file behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-hosts-tmp-"));
    const path = join(dir, "config.yaml");
    const victim = join(dir, "victim");
    writeFileSync(path, CONFIG);
    writeFileSync(victim, "keep\n");
    symlinkSync(victim, `${path}.tmp`);
    addAllowedHost(path, "annex.example.com");
    expect(readFileSync(victim, "utf8")).toBe("keep\n");
    expect(readFileSync(path, "utf8")).toContain("annex.example.com");
    expect(readdirSync(dir).sort()).toEqual(["config.yaml", "config.yaml.tmp", "victim"]);
  });

  it("answers 400, not 500, for a server key with no value", async () => {
    const { add, path } = setup();
    writeFileSync(path, "server:\nproviders: []\n");
    const res = await add("annex.example.com");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/server/);
    expect(readFileSync(path, "utf8")).toBe("server:\nproviders: []\n");
  });

  it("lets the running core accept a host the file already lists", async () => {
    const { app, add, path, owner, config } = setup();
    writeFileSync(path, CONFIG.replace("allowedHosts: []", "allowedHosts: [annex.example.com]"));
    const res = await add("annex.example.com");
    expect(((await res.json()) as { added: boolean }).added).toBe(false);
    expect(config.server.allowedHosts).toContain("annex.example.com");
    expect((await app.request("/api/info", { headers: { host: "annex.example.com", authorization: `Bearer ${owner}` } })).status).toBe(200);
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });
});

describe("ANNEX_ALLOWED_HOSTS", () => {
  const hosts = (raw: unknown, names?: string) => normalizeConfig(withEnvHosts(raw, names)).server.allowedHosts;

  it("adds its names to the ones in the config", () => {
    const raw = { server: { allowedHosts: ["one.example"] } };
    expect(hosts(raw, "Two.example, three.example one.example")).toEqual(["one.example", "two.example", "three.example"]);
    expect(raw.server.allowedHosts).toEqual(["one.example"]);
  });

  it("works with no config, and changes nothing when it is empty", () => {
    expect(hosts({}, "box.example")).toEqual(["box.example"]);
    expect(hosts(null, "box.example")).toEqual(["box.example"]);
    expect(hosts({ server: { allowedHosts: ["one.example"] } }, " ")).toEqual(["one.example"]);
  });

  it("still refuses a config whose list is not a list, or one with sign-in off", () => {
    expect(() => hosts({ server: { allowedHosts: "one.example" } }, "box.example")).toThrow(/must be a list/);
    expect(() => hosts({ server: { auth: "off" } }, "box.example")).toThrow(/auth is "off"/);
  });
});
