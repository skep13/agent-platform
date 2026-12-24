import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { findChrome } from "../src/browser.js";
import { shield } from "../src/jail.js";
import { SecretStore } from "../src/secret-store.js";

const run = (title: string, file: string, args: string[], env = process.env) => {
  const { status, signal, stdout, stderr, error } = spawnSync(file, args, { encoding: "utf8", timeout: 25_000, env });
  console.log(`== ${title}: ${status} ${signal} ${error?.message ?? ""}\n${(stdout ?? "").slice(0, 700)}\n--\n${(stderr ?? "").slice(0, 2500)}`);
};

it("looks", { timeout: 400_000 }, () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-look-")));
  const at = (name: string) => (mkdirSync(join(base, name), { recursive: true }), join(base, name));
  new SecretStore(at("data"), () => true).set("shop-api", { value: "tok_4Zt9QmX27vLpRb81", hosts: ["api.example.com"] });
  const chrome = findChrome()!;
  console.log("chrome", chrome);
  if (process.platform === "linux") run("system", "sh", ["-c", "uname -r; sysctl kernel.apparmor_restrict_unprivileged_userns kernel.apparmor_restrict_unprivileged_unconfined; ls /etc/apparmor.d | grep -iE 'bwrap|chrome|unpriv'; bwrap --version"]);
  const shielded = (title: string, file: string, args: string[], writes: string[]) => {
    const started = shield(file, args, null, { writes });
    run(title, started.file, started.args, { ...process.env, ...started.env, ...(writes[0] ? { HOME: writes[0] } : {}) });
    started.done();
  };
  const chromeArgs = (profile: string) => ["--headless=new", "--no-first-run", "--disable-gpu", "--enable-logging=stderr", `--user-data-dir=${profile}`, "--dump-dom", "data:text/html,forty"];
  const [plain, one, two] = ["plain", "one", "two"].map(at);
  run("chrome plain", chrome, chromeArgs(plain!));
  shielded("chrome shielded", chrome, chromeArgs(one!), [one!]);
  shielded("chrome shielded, own sandbox off", chrome, ["--no-sandbox", ...chromeArgs(two!)], [two!]);
  if (process.platform === "linux") shielded("nested user namespace", "/usr/bin/unshare", ["-Ur", "true"], [at("three")]);
  const spy = join(at("system"), "docker");
  writeFileSync(spy, '#!/bin/sh\necho "from $0"\n');
  chmodSync(spy, 0o755);
  const helper = shield(spy, [], null, { isHelper: true });
  run("helper", helper.file, helper.args, { ...process.env, ...helper.env });
  helper.done();
});
