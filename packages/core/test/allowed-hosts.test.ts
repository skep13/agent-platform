import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { addAllowedHost, normalizeConfig } from "../src/config.js";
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
  const add = (host: string, token = owner, env: object = LOCAL, hostHeader = "127.0.0.1:4400") =>
    app.request("/api/server/allowed-hosts", { method: "POST", headers: { ...json, host: hostHeader, authorization: `Bearer ${token}` }, body: JSON.stringify({ host }) }, env);
  return { app, path, config, owner, named, add };
}

describe("adding a tunnel's host name to server.allowedHosts", () => {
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
});
