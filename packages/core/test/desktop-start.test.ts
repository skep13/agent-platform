import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { get } from "node:http";
import { connect, createServer, type AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";

const START_MS = 60_000;
const coreDir = resolve(import.meta.dirname, "..");
const tempDir = () => mkdtempSync(join(tmpdir(), "annex-desktop-"));
const ownerToken = (auth: Auth) => readFileSync(auth.ownerTokenPath, "utf8").trim();
const seal = (token: string, label: string, nonce: string, port: number, address = "127.0.0.1") => createHmac("sha256", createHash("sha256").update(token).digest()).update(`${label}\n${nonce}\n${address}\n${port}`).digest("hex");
const newNonce = () => randomBytes(32).toString("hex");

/** Starts the core the way the desktop app does and waits for its ready line. */
async function startAsTheAppDoes(host = "127.0.0.1"): Promise<{ child: ChildProcessWithoutNullStreams; url: string; token: string; exit: Promise<number | null> }> {
  const home = tempDir();
  writeFileSync(join(home, "config.yaml"), `server:\n  host: "${host}"\n  port: 0\n  auth: token\ndataDir: ./data\n`);
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1" },
  });
  const exit = new Promise<number | null>((done) => child.on("close", done));
  const url = await new Promise<string>((found, failed) => {
    let output = "";
    child.stderr.on("data", (d: Buffer) => (output += d.toString("utf8")));
    child.stdout.on("data", (d: Buffer) => {
      output += d.toString("utf8");
      const ready = /^annex-ready (\S+)$/m.exec(output);
      if (ready) found(ready[1]!);
    });
    child.on("close", () => failed(new Error(`the core stopped before it was ready: ${output}`)));
  });
  return { child, url, token: readFileSync(join(home, "data", "owner-token"), "utf8").trim(), exit };
}

/** The status and body of a question asked over a connection to `address`, under any Host name. */
function ask(address: string, port: number, nonce: string, claim: string, host = `127.0.0.1:${port}`): Promise<{ status: number; body: string }> {
  return new Promise((done, failed) => {
    get({ host: address, port, path: `/api/core-proof?nonce=${nonce}&claim=${claim}`, headers: { host }, agent: false }, (res) => {
      let body = "";
      res.on("data", (d: Buffer) => (body += d.toString("utf8")));
      res.on("end", () => done({ status: res.statusCode!, body }));
    }).on("error", failed);
  });
}

const canListenOn = (address: string) =>
  new Promise<boolean>((done) => {
    const server = createServer().once("error", () => done(false));
    server.listen(0, address, () => server.close(() => done(true)));
  });
const hasIpv6 = await canListenOn("::1");

describe("the core the desktop app starts", () => {
  it("proves it knows the token, for its own address and port only, and stops when its stdin closes", async () => {
    const { child, url, token, exit } = await startAsTheAppDoes();
    try {
      const port = Number(new URL(url).port);
      const nonce = newNonce();
      const good = await ask("127.0.0.1", port, nonce, seal(token, "claim", nonce, port));
      expect(good.status).toBe(200);
      expect(JSON.parse(good.body)).toEqual({ proof: seal(token, "core", nonce, port) });
      const otherPort = port === 4400 ? 4401 : 4400;
      for (const host of [`127.0.0.1:${port}`, `127.0.0.1:${otherPort}`]) expect((await ask("127.0.0.1", port, nonce, seal(token, "claim", nonce, otherPort), host)).status, host).toBe(404);
      for (const host of [`127.0.0.1:${port}`, `[::1]:${port}`]) expect((await ask("127.0.0.1", port, nonce, seal(token, "claim", nonce, port, "::1"), host)).status, host).toBe(404);
      expect((await ask("127.0.0.1", port, nonce, seal("another token", "claim", nonce, port))).status).toBe(404);
      expect((await ask("127.0.0.1", port, "short", seal(token, "claim", "short", port))).status).toBe(400);
    } finally {
      child.stdin.end();
    }
    expect(await exit).toBe(0);
  }, START_MS);

  it.runIf(hasIpv6)("does not vouch for a program that passes the question on from another address with the same port", async () => {
    const { child, url, token, exit } = await startAsTheAppDoes("::1");
    const port = Number(new URL(url).port);
    const relay = createServer((from) => {
      const to = connect(port, "::1");
      from.pipe(to).pipe(from);
      for (const socket of [from, to]) socket.on("error", () => undefined);
    });
    try {
      await new Promise<void>((done) => relay.listen(port, "127.0.0.1", done));
      expect((relay.address() as AddressInfo).port).toBe(port);
      const nonce = newNonce();
      expect((await ask("127.0.0.1", port, nonce, seal(token, "claim", nonce, port))).status).toBe(404);
      expect((await ask("::1", port, nonce, seal(token, "claim", nonce, port, "::1"))).status).toBe(200);
    } finally {
      relay.close();
      child.stdin.end();
    }
    expect(await exit).toBe(0);
  }, START_MS);

  it.runIf(hasIpv6)("names an IPv4 address the same way when it listens on IPv6 as well", async () => {
    const { child, url, token, exit } = await startAsTheAppDoes("::");
    const port = Number(new URL(url).port);
    const nonce = newNonce();
    expect((await ask("127.0.0.1", port, nonce, seal(token, "claim", nonce, port))).status).toBe(200);
    child.stdin.end();
    expect(await exit).toBe(0);
  }, START_MS);
});

describe("an address the app cannot open", () => {
  it("stops the core at once and says what to set, instead of a ready line nobody can use", async () => {
    await expect(startAsTheAppDoes("fe80::1%eth0")).rejects.toThrow(/no page can be opened at server\.host fe80::1%eth0.*127\.0\.0\.1/);
  }, START_MS);

  it.runIf(hasIpv6)("listens on an IPv6 address that is written with brackets", async () => {
    const { child, url, exit } = await startAsTheAppDoes("[::1]");
    expect(url).toMatch(/^http:\/\/\[::1\]:\d+$/);
    child.stdin.end();
    expect(await exit).toBe(0);
  }, START_MS);
});

describe("proving a token", () => {
  it("answers for the owner token and for named ones, until they are revoked", () => {
    const auth = new Auth(tempDir());
    const { token } = auth.createToken("laptop");
    const nonce = newNonce();
    expect(auth.prove(nonce, seal(ownerToken(auth), "claim", nonce, 4400), "127.0.0.1", 4400)).toBe(seal(ownerToken(auth), "core", nonce, 4400));
    expect(auth.prove(nonce, seal(token, "claim", nonce, 4400), "127.0.0.1", 4400)).toBe(seal(token, "core", nonce, 4400));
    auth.revokeToken("laptop");
    expect(auth.prove(nonce, seal(token, "claim", nonce, 4400), "127.0.0.1", 4400)).toBeNull();
  });
});
