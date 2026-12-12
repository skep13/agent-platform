import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";
import { runCommand, type ServiceHost } from "../src/install.js";

const FAKE_CLOUDFLARED = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(join(__dirname, "calls.jsonl"), JSON.stringify(args) + "\\n");
if (args[0] === "--version") { console.log("cloudflared version 2026.1.1 (fake)"); process.exit(0); }
console.error("unexpected " + args.join(" "));
process.exit(3);
`;

function fakeBin(withCloudflared: boolean) {
  const bin = mkdtempSync(join(tmpdir(), "annex-setup-bin-"));
  if (withCloudflared) {
    writeFileSync(join(bin, "cloudflared"), FAKE_CLOUDFLARED);
    chmodSync(join(bin, "cloudflared"), 0o755);
  }
  const log = join(bin, "calls.jsonl");
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : []) };
}

function fakeServer(opts: { auth?: "token" | "off"; tokensStatus?: number; listed?: string[] } = {}) {
  const seen: string[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    seen.push(path);
    if (path === "/api/server/allowed-hosts" && init?.method === "POST") {
      const host = (JSON.parse(String(init.body)) as { host: string }).host;
      const before = opts.listed ?? [];
      const added = !before.includes(host);
      return Response.json({ path: "/srv/annex/config.yaml", before, after: added ? [...before, host] : before, added });
    }
    if (path === "/api/info") return Response.json({ name: "Annex", version: "0", auth: opts.auth ?? "token", providers: [], slots: {} });
    if (path === "/api/tokens") return Response.json(opts.tokensStatus === 403 ? { error: "only the owner" } : { tokens: [] }, { status: opts.tokensStatus ?? 200 });
    return Response.json({ error: "not found" }, { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

function fakeHost(bin: string) {
  const home = mkdtempSync(join(tmpdir(), "annex-setup-home-"));
  const services: string[][] = [];
  const env = { PATH: bin, XDG_CONFIG_HOME: join(home, ".config"), ANNEX_TOKEN: "owner-t0k3n" };
  const host: ServiceHost = {
    platform: "linux",
    home,
    env,
    nodePath: process.execPath,
    corePath: "/nowhere/dist/main.js",
    uid: 1000,
    cwd: home,
    run: async (command, args) => (command.endsWith("cloudflared") ? runCommand(command, args) : (services.push([command, ...args]), { status: 0, output: "" })),
    sleep: async () => undefined,
  };
  return { host, env, home, services };
}

async function setup(argv: string[], opts: { cloudflared?: boolean; auth?: "token" | "off"; tokensStatus?: number; server?: string; listed?: string[]; answer?: string } = {}) {
  const fake = fakeBin(opts.cloudflared ?? true);
  const { host, env, home, services } = fakeHost(fake.bin);
  const server = fakeServer(opts);
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const ask = opts.answer === undefined ? undefined : async (q: string) => (asked.push(q), opts.answer!);
  const code = await run(["setup", ...argv, ...(opts.server ? ["--server", opts.server] : [])], { env, out: (t) => out.push(t), err: (t) => err.push(t), fetch: server.fetch, cwd: home, serviceHost: host, ask });
  return { code, out: out.join("\n"), err: err.join("\n"), calls: fake.calls(), services, home, seen: server.seen, asked };
}

const isWindows = process.platform === "win32";

describe("annex setup arguments", () => {
  it("takes the tunnel options only on setup, and checks them", () => {
    expect(parseInvocation(["setup", "--tunnel", "home", "--hostname", "Annex.Example.com"], {}).command).toEqual({ name: "setup", service: false, print: false, tunnel: "home", hostname: "annex.example.com" });
    expect(parseInvocation(["setup", "--tunnel", "home"], {}).command).toEqual({ name: "setup", service: false, print: false, tunnel: "home" });
    expect(() => parseInvocation(["setup", "--quick"], {})).toThrow();
    expect(() => parseInvocation(["setup", "--tunnel", "x", "--hostname", "nohost"], {})).toThrow(/full host name/);
    expect(() => parseInvocation(["setup", "--tunnel", "bad name", "--hostname", "a.example.com"], {})).toThrow(/--tunnel must be/);
    expect(() => parseInvocation(["setup", "--hostname", "a.example.com"], {})).toThrow(/go with --tunnel/);
    expect(() => parseInvocation(["list", "--tunnel", "x"], {})).toThrow(/--tunnel does not apply to annex list/);
  });
});

describe.skipIf(isWindows)("annex setup", () => {
  it("refuses when server.auth is off, and says why", async () => {
    const r = await setup([], { auth: "off" });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('server.auth is "off"');
    expect(r.err).toContain("forwarded request");
    expect(r.calls).toEqual([]);
  });

  it("refuses without the owner token", async () => {
    const r = await setup([], { tokensStatus: 403 });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("needs the owner token");
    expect(r.calls).toEqual([]);
  });

  it("refuses a core on another machine", async () => {
    const r = await setup([], { server: "http://203.0.113.5:4400" });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("Run it on the machine the core runs on");
    expect(r.seen).toEqual([]);
  });

  it("prints Cloudflare's install steps when cloudflared is missing, and downloads nothing", async () => {
    const r = await setup([], { cloudflared: false });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("cloudflared is not installed");
    expect(r.err).toContain("https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/");
    expect(r.seen).toEqual(["/api/info", "/api/tokens"]);
  });

  it("shows the named tunnel, and no try-out address, when no mode is given", async () => {
    const r = await setup([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("annex setup --tunnel <name> --hostname");
    expect(r.out).not.toContain("--quick");
    expect(r.out).not.toContain("trycloudflare");
    expect(r.calls).toEqual([["--version"]]);
  });

  it("writes a named tunnel's ingress config, adds its host name to server.allowedHosts showing the change, and prints, never runs, the account steps", async () => {
    const r = await setup(["--tunnel", "home", "--hostname", "annex.example.com"], { listed: ["proxy.example.com"] });
    expect(r.code).toBe(0);
    expect(r.seen).toContain("/api/server/allowed-hosts");
    expect(r.out).toContain("server.allowedHosts in /srv/annex/config.yaml: [proxy.example.com] -> [proxy.example.com, annex.example.com]");
    const file = join(r.home, ".config", "annex", "cloudflared.yml");
    expect(readFileSync(file, "utf8")).toBe("tunnel: home\ningress:\n  - hostname: annex.example.com\n    service: http://127.0.0.1:4400\n  - service: http_status:404\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const step of ["cloudflared tunnel login", "cloudflared tunnel create home", "cloudflared tunnel route dns home annex.example.com", `cloudflared tunnel --config ${file} run home`]) expect(r.out).toContain(step);
    expect(r.calls).toEqual([["--version"]]);
    expect(r.services).toEqual([]);
  });

  it("says when server.allowedHosts already lists the name", async () => {
    const r = await setup(["--tunnel", "home", "--hostname", "annex.example.com"], { listed: ["annex.example.com"] });
    expect(r.code).toBe(0);
    expect(r.out).toContain("server.allowedHosts in /srv/annex/config.yaml already lists annex.example.com");
  });

  it("asks for the host name when it is not given, and needs it when nobody can be asked", async () => {
    const asked = await setup(["--tunnel", "home"], { answer: " Annex.Example.com " });
    expect(asked.code).toBe(0);
    expect(asked.asked).toEqual(["Host name for the tunnel, on a domain in your Cloudflare account (such as annex.example.com): "]);
    expect(asked.out).toContain("[] -> [annex.example.com]");
    const bad = await setup(["--tunnel", "home"], { answer: "nohost" });
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain("full host name");
    const nobody = await setup(["--tunnel", "home"]);
    expect(nobody.code).not.toBe(0);
    expect(nobody.err).toContain("--tunnel needs --hostname");
  });

  it("prints only, with --print, and changes no config", async () => {
    const r = await setup(["--tunnel", "home", "--hostname", "annex.example.com", "--print"]);
    expect(r.out).toContain("tunnel: home");
    expect(r.out).toContain("sudo");
    expect(r.out).toContain("would add annex.example.com to server.allowedHosts");
    expect(r.seen).not.toContain("/api/server/allowed-hosts");
    expect(existsSync(join(r.home, ".config", "annex", "cloudflared.yml"))).toBe(false);
  });

  it("installs the tunnel as a user service through the install path, only with a credentials file", async () => {
    const without = await setup(["--tunnel", "home", "--hostname", "annex.example.com", "--service"]);
    expect(without.code).not.toBe(0);
    expect(without.err).toContain("--service needs --credentials");
    expect(without.services).toEqual([]);

    const credentials = join(mkdtempSync(join(tmpdir(), "annex-setup-cred-")), "abc.json");
    writeFileSync(credentials, "{}");
    const r = await setup(["--tunnel", "home", "--hostname", "annex.example.com", "--credentials", credentials, "--service"]);
    expect(r.code).toBe(0);
    const unit = readFileSync(join(r.home, ".config", "systemd", "user", "annex-tunnel.service"), "utf8");
    expect(unit).toContain(`"tunnel" "--config" "${join(r.home, ".config", "annex", "cloudflared.yml")}" "run" "home"`);
    expect(readFileSync(join(r.home, ".config", "annex", "cloudflared.yml"), "utf8")).toContain(`credentials-file: ${JSON.stringify(credentials)}`);
    expect(r.services).toEqual([
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "annex-tunnel.service"],
      ["systemctl", "--user", "restart", "annex-tunnel.service"],
    ]);
  });
});
