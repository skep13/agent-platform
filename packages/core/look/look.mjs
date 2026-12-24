import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
const chrome = process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "/usr/bin/google-chrome";
const source = readFileSync(new URL("../src/job-browser.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const features = /QUIET_FEATURES = "([^"]+)"/.exec(source)[1];
const block = /const chromeArgs = .*=> \[\n([\s\S]*?)\n\];/.exec(source)[1];
const settings = { policy: { url_blocklist: ["*"], url_allowlist: ["http://*", "https://*", "about:*", "data:*", "blob:*"] }, safebrowsing: { enabled: false, enhanced: false }, alternate_error_pages: { enabled: false } };
const allArgs = (profile, port) => block.split("\n").map((line) => line.trim().replace(/,$/, "")).filter(Boolean).map((line) =>
  line === "BLANK" ? "about:blank" : line.slice(1, -1).replace("${profile}", profile).replace("${gatePort}", port).replace("${gatePin}", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=").replace("${QUIET_FEATURES}", features).replaceAll("${NOWHERE}", "http://127.0.0.1:9").replace("${BROWSER_VIEW.width}", "1280").replace("${BROWSER_VIEW.height}", "800"));
const fewArgs = (profile) => ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"];
const PASSED = ["PATH", "LANG", "SystemRoot", "SystemDrive", "ProgramFiles", "ProgramData", "windir"];
const clean = (profile) => ({ ...Object.fromEntries(PASSED.flatMap((k) => process.env[k] === undefined ? [] : [[k, process.env[k]]])), HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, TMPDIR: profile, TEMP: profile, TMP: profile });
const server = createServer((s) => s.destroy()).listen(0, "127.0.0.1");
await new Promise((done) => server.once("listening", done));
const port = server.address().port;
async function attempt(title, { args = allArgs, env = clean, cwd = true, hide = true, prefs = true, call = "Target.setAutoAttach" }) {
  const profile = mkdtempSync(join(tmpdir(), "look-"));
  if (prefs) { mkdirSync(join(profile, "Default")); writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(settings)); }
  const began = Date.now();
  const proc = spawn(chrome, args(profile, port), { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env: env(profile), ...(cwd ? { cwd: profile } : {}), windowsHide: hide });
  let err = "", out = "";
  proc.stderr.on("data", (d) => (err += d));
  proc.stdio[3].on("error", () => 0);
  proc.stdio[4].on("error", () => 0);
  const result = await new Promise((done) => {
    proc.once("exit", (code) => done(`exit ${code}`));
    proc.once("error", (e) => done(e.message));
    proc.stdio[4].on("data", (d) => { out += d; if (out.includes('"id":1')) done("ANSWERED"); });
    setTimeout(() => done("nothing"), 15000);
    const params = call === "Target.setAutoAttach" ? { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { exclude: true }] } : {};
    proc.stdio[3].write(`${JSON.stringify({ id: 1, method: call, params })}\0`);
  });
  console.log(`== ${title}: ${result} after ${Date.now() - began} ms\n${result === "ANSWERED" ? "" : err.slice(0, 900)}`);
  if (process.platform !== "win32") proc.kill("SIGKILL");
  else try { execFileSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { }
}
const without = (drop) => (profile, p) => allArgs(profile, p).filter((arg) => !drop.some((d) => arg.startsWith(d)));
const more = (...keys) => (profile) => ({ ...clean(profile), ...Object.fromEntries(keys.map((k) => [k, process.env[k]])) });
const full = () => process.env;
await attempt("warm up, few args, full env", { args: fewArgs, env: full, cwd: false, hide: false, prefs: false });
await attempt("as the product", {});
await attempt("full env", { env: full });
await attempt("few args", { args: fewArgs });
await attempt("getVersion", { call: "Browser.getVersion" });
await attempt("no cwd", { cwd: false });
await attempt("no hide", { hide: false });
await attempt("no prefs", { prefs: false });
for (const keys of [["LOCALAPPDATA"], ["APPDATA"], ["USERPROFILE"], ["TEMP", "TMP"], ["USERNAME", "USERDOMAIN", "COMPUTERNAME"], ["ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles"]]) await attempt(`own ${keys}`, { env: more(...keys) });
for (const drop of [["--proxy", "--host-resolver"], ["--disable-features"], ["--gaia", "--google"], ["--disable-extensions", "--disable-component-extensions"], ["--deny-permission"]]) await attempt(`without ${drop}`, { args: without(drop) });
process.exit(0);
