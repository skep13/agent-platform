import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";

const START_MS = 60_000;
const coreDir = resolve(import.meta.dirname, "..");
const tempDir = () => mkdtempSync(join(tmpdir(), "annex-desktop-"));
const ownerToken = (auth: Auth) => readFileSync(auth.ownerTokenPath, "utf8").trim();
const seal = (token: string, label: string, nonce: string, port: number) => createHmac("sha256", createHash("sha256").update(token).digest()).update(`${label}\n${nonce}\n${port}`).digest("hex");
const newNonce = () => randomBytes(32).toString("hex");

/** Starts the core the way the desktop app does and waits for its ready line. */
async function startAsTheAppDoes(): Promise<{ child: ChildProcessWithoutNullStreams; url: string; token: string; exit: Promise<number | null> }> {
  const home = tempDir();
  writeFileSync(join(home, "config.yaml"), "server:\n  port: 0\n  auth: token\ndataDir: ./data\n");
  const child = spawn(process.execPath, ["--import", "tsx", join(coreDir, "src/main.ts")], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_PLATFORM_CONFIG: join(home, "config.yaml"), ANNEX_EXIT_WITH_PARENT: "1" },
  });
  const exit = new Promise<number | null>((done) => child.on("close", done));
  const url = await new Promise<string>((found, failed) => {
    let output = "";
    child.stdout.on("data", (d: Buffer) => {
      output += d.toString("utf8");
      const ready = /^annex-ready (\S+)$/m.exec(output);
      if (ready) found(ready[1]!);
    });
    child.on("close", () => failed(new Error(`the core stopped before it was ready: ${output}`)));
  });
  return { child, url, token: readFileSync(join(home, "data", "owner-token"), "utf8").trim(), exit };
}

describe("the core the desktop app starts", () => {
  it("proves it knows the token, for its own port only, and stops when its stdin closes", async () => {
    const { child, url, token, exit } = await startAsTheAppDoes();
    try {
      const port = Number(new URL(url).port);
      const ask = (nonce: string, claim: string) => fetch(`${url}/api/core-proof?nonce=${nonce}&claim=${claim}`);
      const nonce = newNonce();
      const good = await ask(nonce, seal(token, "claim", nonce, port));
      expect(good.status).toBe(200);
      expect(await good.json()).toEqual({ proof: seal(token, "core", nonce, port) });
      expect((await ask(nonce, seal(token, "claim", nonce, port + 1))).status).toBe(404);
      expect((await ask(nonce, seal("another token", "claim", nonce, port))).status).toBe(404);
      expect((await ask("short", seal(token, "claim", "short", port))).status).toBe(400);
    } finally {
      child.stdin.end();
    }
    expect(await exit).toBe(0);
  }, START_MS);
});

describe("proving a token", () => {
  it("answers for the owner token and for named ones, until they are revoked", () => {
    const auth = new Auth(tempDir());
    const { token } = auth.createToken("laptop");
    const nonce = newNonce();
    expect(auth.prove(nonce, seal(ownerToken(auth), "claim", nonce, 4400), 4400)).toBe(seal(ownerToken(auth), "core", nonce, 4400));
    expect(auth.prove(nonce, seal(token, "claim", nonce, 4400), 4400)).toBe(seal(token, "core", nonce, 4400));
    auth.revokeToken("laptop");
    expect(auth.prove(nonce, seal(token, "claim", nonce, 4400), 4400)).toBeNull();
  });
});
