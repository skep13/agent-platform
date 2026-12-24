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
  console.log(`== ${title}: ${status} ${signal} ${error?.message ?? ""}\n${(stdout ?? "").slice(0, 700)}\n--\n${(stderr ?? "").slice(0, 1800)}`);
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
  const clean = (profile: string) => ({ PATH: process.env.PATH, LANG: "C.UTF-8", HOME: profile, TMPDIR: profile, TMP: profile, TEMP: profile });
  const tried = (title: string, change: (args: string[]) => string[], extra: string[] = []) => {
    const profile = at(title.replace(/\W+/g, "-"));
    const started = shield(chrome, [...extra, ...chromeArgs(profile)], null, { writes: [profile] });
    run(title, started.file, change(started.args), { ...clean(profile), ...started.env, HOME: profile });
    started.done();
  };
  const same = (args: string[]) => args;
  tried("shield", same);
  tried("shield without own sandbox", same, ["--no-sandbox"]);
  if (process.platform === "darwin") {
    const more = (rules: string) => (args: string[]) => args.map((arg, i) => (i === 1 ? `${arg}\n${rules}` : arg));
    const singleton = '(allow file-write* network-bind network-outbound (regex #"^/private/var/folders/[^/]+/[^/]+/T/(com\\.google\\.Chrome|org\\.chromium\\.Chromium)\\.[^/]+(/|$)"))';
    tried("socket folder", more(singleton));
    tried("socket folder without own sandbox", more(singleton), ["--no-sandbox"]);
    tried("socket folder and all of the temporary folder", more('(allow file-write* (subpath "/private/var/folders"))'));
  }
  const spy = join(at("system"), "docker");
  writeFileSync(spy, '#!/bin/sh\necho "from $0"\n');
  chmodSync(spy, 0o755);
  const helper = shield(spy, [], null, { isHelper: true });
  run("helper", helper.file, helper.args, { ...process.env, ...helper.env });
  helper.done();
});
