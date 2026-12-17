import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SSEStreamingApi } from "hono/streaming";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Auth, MAX_SESSIONS_PER_TOKEN, OWNER_TOKEN_FILE, SESSION_SECONDS, TOKENS_FILE } from "../src/auth.js";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { TaskStore } from "../src/tasks.js";

const posix = process.platform !== "win32";
const SESSION_CAP = 1000;
const tempDir = () => mkdtempSync(join(tmpdir(), "annex-hard-"));
const ownerToken = (auth: Auth) => readFileSync(auth.ownerTokenPath, "utf8").trim();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const json = { "content-type": "application/json" };
const oneLine = (message: string) => !message.includes("\n");

function build(config = normalizeConfig({}), auth?: Auth) {
  const registry = new Registry(config, async () => []);
  return createApp(config, registry, new TaskStore(registry, async () => "x", null), auth);
}

async function loginCookie(app: ReturnType<typeof build>, token: string): Promise<string> {
  const res = await app.request("/api/login", { method: "POST", headers: json, body: JSON.stringify({ token }) });
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

const settlesAs = (reader: ReadableStreamDefaultReader<Uint8Array>, waitMs: number) =>
  Promise.race([reader.read().then((r) => (r.done ? "closed" : "data")), new Promise<string>((r) => setTimeout(() => r("open"), waitMs))]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("auth off and a public name (M1)", () => {
  it("refuses auth off while allowedHosts is not empty, naming both settings", () => {
    const attempt = () => normalizeConfig({ server: { auth: "off", allowedHosts: ["annex.example.com"] } });
    expect(attempt).toThrow(/server\.auth is "off"/);
    expect(attempt).toThrow(/server\.allowedHosts/);
  });

  it("still allows auth off with an empty allowedHosts, and token mode with names", () => {
    expect(normalizeConfig({ server: { auth: "off", allowedHosts: [] } }).server.auth).toBe("off");
    expect(normalizeConfig({ server: { auth: "token", allowedHosts: ["annex.example.com"] } }).server.allowedHosts).toEqual(["annex.example.com"]);
  });

  const offConfig = () => {
    const base = normalizeConfig({ server: { auth: "off" } });
    return { ...base, server: { ...base.server, allowedHosts: ["annex.example.com", "192.168.1.20:4400"] } };
  };

  it("answers 403 to every Host that is not loopback, even one listed in allowedHosts", async () => {
    const app = build(offConfig());
    for (const host of ["annex.example.com", "192.168.1.20:4400", "192.168.1.20", "evil.test", "127.0.0.1.nip.io", "localhost.evil.com", "10.0.0.5:4400"]) {
      const res = await app.request("/api/tasks", { headers: { host } });
      expect(res.status, host).toBe(403);
    }
  });

  it("refuses a state-changing request from a tunnel name too", async () => {
    const app = build(offConfig());
    const res = await app.request("/api/tasks", { method: "POST", headers: { ...json, host: "annex.example.com" }, body: JSON.stringify({ prompt: "x" }) });
    expect(res.status).toBe(403);
  });

  it("accepts the loopback Host values, with or without a port", async () => {
    const app = build(offConfig());
    for (const host of ["127.0.0.1", "127.0.0.1:4400", "localhost", "localhost:4400", "LOCALHOST:80", "[::1]", "[::1]:4400"]) {
      const res = await app.request("/api/tasks", { headers: { host } });
      expect(res.status, host).toBe(200);
    }
  });

  it("keeps honouring allowedHosts in token mode", async () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const base = normalizeConfig({});
    const app = build({ ...base, server: { ...base.server, allowedHosts: ["annex.example.com"] } }, auth);
    const res = await app.request("/api/tasks", { headers: { ...bearer(ownerToken(auth)), host: "annex.example.com" } });
    expect(res.status).toBe(200);
  });
});

describe("logout closes the streams of that session (L1)", () => {
  it("ends an event stream opened with the session cookie, and leaves other sessions alone", async () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const app = build(normalizeConfig({}), auth);
    const owner = ownerToken(auth);
    const first = await loginCookie(app, owner);
    const second = await loginCookie(app, owner);
    const firstStream = (await app.request("/api/events", { headers: { cookie: first } })).body!.getReader();
    const secondStream = (await app.request("/api/events", { headers: { cookie: second } })).body!.getReader();
    const bearerStream = (await app.request("/api/events", { headers: bearer(owner) })).body!.getReader();
    await firstStream.read();
    await secondStream.read();
    await bearerStream.read();

    const out = await app.request("/api/logout", { method: "POST", headers: { cookie: first } });
    expect(out.status).toBe(200);

    expect(await settlesAs(firstStream, 2000)).toBe("closed");
    expect(await settlesAs(secondStream, 300)).toBe("open");
    expect(await settlesAs(bearerStream, 300)).toBe("open");
    await secondStream.cancel();
    await bearerStream.cancel();
  });
});

describe("saving before changing memory (L2)", () => {
  const breakSaving = (dir: string) => mkdirSync(join(dir, `${TOKENS_FILE}.tmp`));

  it("leaves a token usable, its sessions valid and its streams open when the revoke cannot be saved", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const { token } = auth.createToken("laptop");
    const session = auth.createSession({ kind: "named", name: "laptop" });
    const revoked = vi.fn();
    auth.onRevoked(revoked);
    breakSaving(dir);

    expect(() => auth.revokeToken("laptop")).toThrow(/Could not save .*nothing was changed/s);

    expect(auth.authenticate(token)).toEqual({ kind: "named", name: "laptop" });
    expect(auth.sessionPrincipal(session)).toEqual({ kind: "named", name: "laptop" });
    expect(auth.listTokens().map((t) => t.name)).toEqual(["laptop"]);
    expect(revoked).not.toHaveBeenCalled();
    expect(new Auth(dir).authenticate(token)).toEqual({ kind: "named", name: "laptop" });
  });

  it("does not add a token that cannot be saved", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    breakSaving(dir);
    expect(() => auth.createToken("phone")).toThrow(/Could not save .*nothing was changed/s);
    expect(auth.listTokens()).toEqual([]);
    expect(new Auth(dir).listTokens()).toEqual([]);
  });

  it("answers a failed revoke and a failed create with a JSON error and status 500", async () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    const app = build(normalizeConfig({}), auth);
    const owner = ownerToken(auth);
    auth.createToken("laptop");
    breakSaving(dir);

    const revoke = await app.request("/api/tokens/laptop", { method: "DELETE", headers: bearer(owner) });
    expect(revoke.status).toBe(500);
    expect(((await revoke.json()) as { error: string }).error).toMatch(/Could not save/);
    const create = await app.request("/api/tokens", { method: "POST", headers: { ...bearer(owner), ...json }, body: JSON.stringify({ name: "phone" }) });
    expect(create.status).toBe(500);
    expect(((await create.json()) as { error: string }).error).toMatch(/Could not save/);
    expect(auth.listTokens().map((t) => t.name)).toEqual(["laptop"]);
  });
});

describe("session limits (L3)", () => {
  it("keeps at most 1000 sessions in all and drops named sessions first", () => {
    const auth = new Auth(tempDir());
    const ownerId = auth.createSession({ kind: "owner" });
    const names = Array.from({ length: SESSION_CAP / MAX_SESSIONS_PER_TOKEN + 5 }, (_, i) => `token-${i}`);
    const ids = names.flatMap((name) => Array.from({ length: MAX_SESSIONS_PER_TOKEN }, () => auth.createSession({ kind: "named", name })));
    expect(auth.sessionCount()).toBe(SESSION_CAP);
    expect(auth.sessionPrincipal(ownerId)).toEqual({ kind: "owner" });
    expect(auth.sessionPrincipal(ids[0])).toBeNull();
    expect(auth.sessionPrincipal(ids.at(-1))).toEqual({ kind: "named", name: names.at(-1) });
  });

  it("prunes expired sessions when someone logs in", () => {
    const auth = new Auth(tempDir());
    const start = Date.now();
    auth.createSession({ kind: "owner" });
    auth.createSession({ kind: "owner" });
    expect(auth.sessionCount()).toBe(2);
    vi.spyOn(Date, "now").mockReturnValue(start + SESSION_SECONDS * 1000 + 1);
    auth.createSession({ kind: "owner" });
    expect(auth.sessionCount()).toBe(1);
  });
});

describe.runIf(posix)("symbolic links in the data directory (L4)", () => {
  const link = (dir: string, name: string, target: string) => symlinkSync(target, join(dir, name));

  it("gives a one-line error for a dangling owner-token link, not a stack overflow", () => {
    const dir = tempDir();
    link(dir, OWNER_TOKEN_FILE, join(dir, "nowhere"));
    let message = "";
    try {
      new Auth(dir);
    } catch (e) {
      message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    expect(message).toMatch(/symbolic link/);
    expect(message).not.toMatch(/RangeError/);
    expect(oneLine(message)).toBe(true);
    expect(existsSync(join(dir, "nowhere"))).toBe(false);
  });

  it("refuses an owner-token link to a real file and leaves that file's mode alone", () => {
    const dir = tempDir();
    const target = join(tempDir(), "elsewhere");
    writeFileSync(target, `${"a".repeat(43)}\n`, { mode: 0o644 });
    chmodSync(target, 0o644);
    link(dir, OWNER_TOKEN_FILE, target);
    expect(() => new Auth(dir)).toThrow(/symbolic link/);
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });

  it("refuses a tokens.json that is a link", () => {
    const dir = tempDir();
    const target = join(tempDir(), "list.json");
    writeFileSync(target, "[]");
    link(dir, TOKENS_FILE, target);
    expect(() => new Auth(dir)).toThrow(/symbolic link/);
  });

  it("refuses a dangling tokens.json link with one line", () => {
    const dir = tempDir();
    link(dir, TOKENS_FILE, join(dir, "nowhere"));
    expect(() => new Auth(dir)).toThrow(/symbolic link/);
  });

  it("refuses a tokens.json.tmp link, writes nothing through it and keeps tokens.json a regular file", () => {
    const dir = tempDir();
    const auth = new Auth(dir);
    auth.createToken("first");
    const victim = join(tempDir(), "victim.txt");
    writeFileSync(victim, "untouched");
    link(dir, `${TOKENS_FILE}.tmp`, victim);

    expect(() => auth.createToken("second")).toThrow(/symbolic link/);

    expect(readFileSync(victim, "utf8")).toBe("untouched");
    expect(lstatSync(join(dir, TOKENS_FILE)).isFile()).toBe(true);
    expect(auth.listTokens().map((t) => t.name)).toEqual(["first"]);
  });
});

describe.runIf(posix)("the data directory mode (L5)", () => {
  it("tightens an existing directory that others can read", () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    new Auth(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("leaves a private directory private", () => {
    const dir = tempDir();
    chmodSync(dir, 0o700);
    new Auth(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});

describe("start-up errors from the token files (L9)", () => {
  const coreDir = resolve(import.meta.dirname, "..");

  function startCore(dataDir: string): Promise<{ code: number | null; stderr: string; stdout: string }> {
    const work = tempDir();
    writeFileSync(join(work, "config.yaml"), `server:\n  port: 0\ndataDir: ${JSON.stringify(dataDir)}\n`);
    return new Promise((resolveRun) => {
      const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
        cwd: coreDir,
        env: { ...process.env, AGENT_PLATFORM_CONFIG: join(work, "config.yaml") },
      });
      let stderr = "";
      let stdout = "";
      const timer = setTimeout(() => child.kill(), 30_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolveRun({ code: null, stderr: `spawn failed: ${e.message}`, stdout });
      });
      child.stderr.on("data", (d) => (stderr += d));
      child.stdout.on("data", (d) => (stdout += d));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolveRun({ code, stderr, stdout });
      });
    });
  }

  it("prints one line and exits 1 for a corrupt tokens.json", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, TOKENS_FILE), "{not json");
    const { code, stderr } = await startCore(dir);
    expect(code).toBe(1);
    expect(stderr.trim()).toMatch(/^auth error: .*tokens\.json.*not a valid token list/);
    expect(oneLine(stderr.trim())).toBe(true);
  }, 40_000);

  it("prints one line and exits 1 for an owner-token that holds no token", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, OWNER_TOKEN_FILE), "short");
    const { code, stderr } = await startCore(dir);
    expect(code).toBe(1);
    expect(stderr.trim()).toMatch(/^auth error: .*valid owner token/);
    expect(oneLine(stderr.trim())).toBe(true);
  }, 40_000);

  it.runIf(posix)("prints one line and exits 1 for a dangling owner-token link", async () => {
    const dir = tempDir();
    symlinkSync(join(dir, "nowhere"), join(dir, OWNER_TOKEN_FILE));
    const { code, stderr } = await startCore(dir);
    expect(code).toBe(1);
    expect(stderr.trim()).toMatch(/^auth error: .*symbolic link/);
    expect(oneLine(stderr.trim())).toBe(true);
  }, 40_000);
});

describe("a closed task event stream lets go (L13)", () => {
  it("drops its listener and stops pinging once its token is revoked or its session ends", async () => {
    const auth = new Auth(tempDir());
    const config = normalizeConfig({});
    const registry = new Registry(config, async () => []);
    const tasks = new TaskStore(registry, async () => "x", null);
    const app = createApp(config, registry, tasks, auth);
    const owner = ownerToken(auth);
    const listening = tasks.listenerCount("event");
    vi.spyOn(SSEStreamingApi.prototype, "sleep").mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 1)));
    const writes = vi.spyOn(SSEStreamingApi.prototype, "writeSSE");
    const laptop = auth.createToken("laptop").token;
    const cookie = await loginCookie(app, owner);
    const tokenStream = (await app.request("/api/events", { headers: bearer(laptop) })).body!.getReader();
    const sessionStream = (await app.request("/api/events", { headers: { cookie } })).body!.getReader();
    await tokenStream.read();
    await sessionStream.read();
    expect(tasks.listenerCount("event")).toBe(listening + 2);
    expect((await app.request("/api/tokens/laptop", { method: "DELETE", headers: bearer(owner) })).status).toBe(200);
    expect((await app.request("/api/logout", { method: "POST", headers: { cookie } })).status).toBe(200);
    while (!(await tokenStream.read()).done);
    while (!(await sessionStream.read()).done);
    const writesAtClose = writes.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes.mock.calls.length).toBe(writesAtClose);
    expect(tasks.listenerCount("event")).toBe(listening);
  });
});
