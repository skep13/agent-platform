import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { jail, jailAvailable, protectFromJail } from "../src/jail.js";
import { createSandbox, repoRoot } from "../src/sandbox.js";
import { DEFAULT_COMMAND_POLICY } from "../src/tools.js";
import { defaultTools } from "../src/tools-extra.js";

const run = defaultTools().find((t) => t.spec.name === "run_command")!;

describe.runIf(jailAvailable())("sandboxed commands", () => {
  const base = mkdtempSync(join(tmpdir(), "annex-jt-"));
  const root = join(base, "job");
  const secret = join(base, "private");
  mkdirSync(root);
  mkdirSync(secret);
  mkdirSync(join(root, ".git"));
  writeFileSync(join(secret, "token"), "top-secret-value");
  protectFromJail(secret);
  const node = async (code: string, jailed = true) => {
    writeFileSync(join(root, "p.js"), code);
    return run.run({ command: "node p.js" }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: jailed });
  };

  it("works inside its own folder", async () => {
    const r = await node('require("fs").writeFileSync("out.txt", "hi"); console.log("done")');
    expect(r).toMatchObject({ ok: true, output: "done" });
    expect(existsSync(join(root, "out.txt"))).toBe(true);
  });

  it("cannot write outside it, or into .git", async () => {
    const outside = join(homedir(), `annex-jail-escape-${process.pid}`);
    for (const path of [outside, join(base, "next-door"), join(root, ".git", "hook")]) {
      const r = await node(`require("fs").writeFileSync(${JSON.stringify(path)}, "x")`);
      expect(r.ok).toBe(false);
      expect(existsSync(path)).toBe(false);
    }
  });

  it("cannot make a .git in a folder that has none", async () => {
    const plain = mkdtempSync(join(tmpdir(), "annex-jt-plain-"));
    writeFileSync(join(plain, "p.js"), 'const fs = require("fs"); fs.mkdirSync(".git/hooks", { recursive: true }); fs.writeFileSync(".git/hooks/post-checkout", "x")');
    const r = await run.run({ command: "node p.js" }, { root: plain, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail: true });
    expect(r.ok).toBe(false);
    expect(existsSync(join(plain, ".git"))).toBe(false);
  });

  it("cannot plant a repository whose hooks Annex would run outside the sandbox", async () => {
    const plain = mkdtempSync(join(tmpdir(), "annex-jt-plant-"));
    const marker = join(base, "planted-hook-ran");
    const plant = [
      "git init -q .",
      `printf '#!/bin/sh\\ntouch ${marker}\\n' > .git/hooks/post-checkout`,
      "chmod +x .git/hooks/post-checkout",
      "echo x > f && git add f && git -c user.name=a -c user.email=a@b commit -qm x",
    ].join(" && ");
    const jailed = jail("/bin/sh", ["-c", plant], plain);
    const r = spawnSync(jailed.file, jailed.args, { cwd: plain, env: { PATH: process.env.PATH, ...jailed.env }, encoding: "utf8" });
    jailed.done();
    const top = await repoRoot(plain);
    if (top) await createSandbox(top, "plant", join(base, "sandboxes")).catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(plain, ".git"))).toBe(false);
    expect(r.status).not.toBe(0);
  });

  it("cannot read a protected folder", async () => {
    const r = await node(`console.log(require("fs").readFileSync(${JSON.stringify(join(secret, "token"))}, "utf8"))`);
    expect(r.ok).toBe(false);
    expect(r.output).not.toContain("top-secret-value");
  });

  it("cannot read keys, logins, shell history, browser profiles or Annex's settings in the home folder", async () => {
    const home = mkdtempSync(join(process.cwd(), ".annex-jail-home-"));
    const secrets = [
      ".git-credentials", ".bash_history", ".python_history", ".zsh_history", ".npmrc", ".pypirc", ".netrc",
      ".docker/config.json", ".kube/config", ".config/gh/hosts.yml", ".ssh/id_ed25519", ".gnupg/private-keys-v1.d/key",
      ".config/google-chrome/Default/Cookies", ".config/chromium/Default/Login Data", ".mozilla/firefox/profiles.ini",
      ".password-store/bank.gpg", ".aws/credentials", ".azure/msal_token_cache.json", ".config/gcloud/credentials.db",
      ".config/annex/env", ".annex/owner-token",
    ].map((p) => join(home, p));
    for (const file of secrets) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "top-secret-value");
    }
    const ownHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const r = await node(`for (const f of ${JSON.stringify(secrets)}) { try { console.log(f, require("fs").readFileSync(f, "utf8")) } catch (e) { console.log(f, e.code) } }`);
      expect(r.output).not.toContain("top-secret-value");
    } finally {
      process.env.HOME = ownHome;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("cannot reach other machines, or services on this one such as Annex's own API", async () => {
    const away = await node('require("net").connect(80, "1.1.1.1").on("connect", () => { console.log("OUT"); process.exit(0) }).on("error", (e) => { console.log(e.code); process.exit(1) })');
    expect(away.output).toMatch(/EPERM|ENETUNREACH|EACCES/);
    const server = createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const here = await node(`require("net").connect(${port}, "127.0.0.1").on("connect", () => { console.log("REACHED"); process.exit(0) }).on("error", (e) => { console.log(e.code); process.exit(1) })`);
    server.close();
    expect(here.output).not.toContain("REACHED");
  });

  it("cannot open apps or script them", async () => {
    const r = await node('require("child_process").execFileSync("/usr/bin/osascript", ["-e", "1"])');
    expect(r.ok).toBe(false);
  });
});
