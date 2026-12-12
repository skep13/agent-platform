import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as nativeJoin, posix, sep, win32 } from "node:path";
import { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner, ServiceHost } from "../src/install.js";
import {
  buildWindowsInstallScript,
  buildWindowsUninstallScript,
  encodeCommand,
  quotePowerShell,
  WINDOWS_MARKER_NAME,
} from "../src/system-service-windows.js";
import { cli } from "./harness.js";

const { join } = posix;
const onWindows = process.platform === "win32";
const posixPath = (path: string) => path.split(sep).join("/").replace(/^[A-Za-z]:/, "");

let root: string;
let realRoot: string;
let calls: string[];
let elevated: boolean;

const runner: CommandRunner = async (command, args) => {
  calls.push([command, ...args].join(" "));
  if (args.includes("-Command")) return { status: 0, output: elevated ? "True" : "False" };
  return { status: 0, output: "ran" };
};

function hostFor(overrides: Partial<ServiceHost> = {}, env: Record<string, string> = {}): ServiceHost {
  const corePath = join(root, "repo", "packages", "core", "dist", "main.js");
  mkdirSync(join(root, "repo", "packages", "core", "dist"), { recursive: true });
  writeFileSync(corePath, "");
  return {
    platform: "win32",
    home: "C:\\Users\\alice",
    env: { USERNAME: "alice", APPDATA: "C:\\Users\\alice\\AppData\\Roaming", SystemRoot: "C:\\Windows", ...env },
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    corePath,
    uid: -1,
    cwd: root,
    run: runner,
    sleep: async () => undefined,
    ...overrides,
  };
}

const run = (args: string[], host: ServiceHost) => cli(args, null, { serviceHost: host });
const install = (host: ServiceHost, force = false) => buildWindowsInstallScript(host, { print: true, force });
const uninstall = (host: ServiceHost, purge = false) => buildWindowsUninstallScript(host, { print: true, purge });
const lines = (script: string) => script.split("\r\n");
const parseWithPowerShell = (script: string) =>
  new Promise<number>((done) => {
    const probe = "$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$t,[ref]$e);if($e.Count){$e|ForEach-Object{[Console]::Error.WriteLine($_.Message)};exit 1}";
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe], (error) => done(error ? 1 : 0));
    child.stdin?.end(script);
  });

beforeEach(() => {
  realRoot = mkdtempSync(nativeJoin(tmpdir(), "annex-win-"));
  root = posixPath(realRoot);
  calls = [];
  elevated = false;
});
afterEach(() => rmSync(realRoot, { recursive: true, force: true }));

describe("quoting for PowerShell", () => {
  it("doubles every kind of single quote", () => {
    expect(quotePowerShell("it's")).toBe("'it''s'");
    expect(quotePowerShell("a\u2018b\u2019c\u201ad\u201be")).toBe("'a\u2018\u2018b\u2019\u2019c\u201a\u201ad\u201b\u201be'");
  });

  it("leaves $, backticks and double quotes inert inside single quotes", () => {
    expect(quotePowerShell('$(calc) `n "x"')).toBe("'$(calc) `n \"x\"'");
  });
});

describe("annex install --system --print on Windows", () => {
  it("prints a script that checks elevation first, and changes nothing", async () => {
    const r = await run(["install", "--system", "--print"], hostFor());
    expect(r.code).toBe(0);
    expect(r.out).toContain("$Owner = 'alice'");
    expect(r.out).toContain("IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
    expect(r.out.indexOf("Run this from an elevated PowerShell")).toBeLessThan(r.out.indexOf("New-LocalUser"));
    expect(calls).toEqual([]);
  });

  it("makes the account, the task, the folders and the token copy", () => {
    const script = install(hostFor());
    expect(script).toContain("New-LocalUser -Name $Account");
    expect(script).toContain("-PasswordNeverExpires -UserMayNotChangePassword");
    expect(script).toContain("RandomNumberGenerator");
    expect(script).toContain("Register-ScheduledTask -TaskName $TaskName");
    expect(script).toContain("-Password $Password");
    expect(script).toContain("New-ScheduledTaskTrigger -AtStartup");
    expect(script).toContain("-RestartCount 999");
    expect(script).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
    expect(script).toContain("$ProgramDir = Join-Path $ProgramFilesRoot 'Annex'");
    expect(script).toContain("$DataRoot = Join-Path $env:ProgramData 'Annex'");
    expect(script).toContain("$WorkDir = Join-Path $env:ProgramData 'annex-work'");
    expect(script).toContain("$OwnerTokenCopy = Join-Path $OwnerAppData 'annex\\owner-token'");
    expect(script).toContain("$OwnerAppData = 'C:\\Users\\alice\\AppData\\Roaming'");
  });

  it("locks the data folder to the account, SYSTEM and Administrators with inheritance removed", () => {
    const script = install(hostFor());
    expect(script).toContain("'/inheritance:r'");
    expect(script).toContain("Set-OnlyAccess $DataRoot @(\"$SidSystem`:(OI)(CI)F\", \"$SidAdministrators`:(OI)(CI)F\", \"*$AccountSid`:(OI)(CI)M\")");
    expect(script).toContain("$SidSystem = '*S-1-5-18'");
    expect(script).toContain("$SidAdministrators = '*S-1-5-32-544'");
  });

  it("never prints, logs or stores the generated password", () => {
    const script = install(hostFor());
    for (const line of lines(script)) {
      if (!/\$Password\b/.test(line)) continue;
      expect(line, line).not.toMatch(/Write-Host|Write-Output|Out-File|Set-Content|Add-Content|Tee-Object|Export-/);
    }
    expect(script).toContain("$Password = $null");
  });

  it("marks what it made, and the staging folder before anything goes in it", () => {
    const script = install(hostFor());
    expect(script).toContain(`Set-Content -LiteralPath $MarkerPath -Value 'Made by annex install.`);
    expect(script.indexOf("Set-Content -LiteralPath (Join-Path $StagingDir $MarkerName)")).toBeLessThan(script.indexOf("Copy-Tree (Join-Path $Source 'node_modules')"));
    expect(script).toContain(`$MarkerName = '${WINDOWS_MARKER_NAME}'`);
  });

  it("refuses a foreign task, account or folder unless --force, and a foreign program folder always", () => {
    const normal = install(hostFor());
    expect(normal).toContain("was not made by annex install. Rename it, or use --force.");
    expect(normal).toContain("exists and was not made by annex install. Check it, then use --force");
    const forced = install(hostFor(), true);
    expect(forced).not.toContain("use --force");
    expect(forced).toContain("exists and was not made by annex install. Move it away first.");
  });

  it("refuses a linked config and one inside the shared folder", () => {
    const script = install(hostFor());
    expect(script).toContain("Refusing the config $Config: it is a link or not a regular file");
    expect(script).toContain("it is in $WorkDir, where the service can change it");
  });

  it("copies Node and the program, and starts the core through a wrapper that reads the env file", () => {
    const script = install(hostFor());
    expect(script).toContain("Copy-Item -LiteralPath $Node -Destination (Join-Path $StagingDir 'bin\\node.exe')");
    expect(script).toContain("$Node = 'C:\\Program Files\\nodejs\\node.exe'");
    expect(script).toContain("$env:AGENT_PLATFORM_CONFIG = Join-Path $DataRoot 'config.yaml'");
    expect(script).toContain("GIT_CONFIG_KEY_0 = 'safe.directory'");
    expect(script).toContain("Set-Content -LiteralPath (Join-Path $StagingDir 'run.ps1') -Encoding ASCII -Value @'");
    expect(script).toMatch(/\r\n'@\r\n/);
  });

  it("takes the source, config and owner from the host, as Windows paths", () => {
    const script = install(hostFor(), false);
    expect(script).toContain(`$Source = '${win32.normalize(join(root, "repo"))}'`);
    expect(script).toContain(`$Config = '${win32.join(win32.normalize(join(root, "repo")), "config.yaml")}'`);
    const explicit = buildWindowsInstallScript(hostFor(), { print: true, force: false, config: "C:\\conf\\annex.yaml" });
    expect(explicit).toContain("$Config = 'C:\\conf\\annex.yaml'");
  });

  it("quotes hostile paths so they stay one string", () => {
    const hostile = "C:\\x'; Remove-Item C:\\ -Recurse; '\\repo\\packages\\core\\dist\\main.js";
    const script = install(hostFor({ corePath: hostile, nodePath: "C:\\n\u2019ode\\node.exe" }));
    expect(script).toContain("$Source = 'C:\\x''; Remove-Item C:\\ -Recurse; ''\\repo'");
    expect(script).toContain("$Node = 'C:\\n\u2019\u2019ode\\node.exe'");
    expect(script).not.toMatch(/^\$Source = 'C:\\x';/m);
  });

  it("refuses control characters and line breaks in paths and names", () => {
    for (const bad of ["a\nb", "a\rb", "a\u0000b", "a\u2028b", "a\u0085b"]) {
      expect(() => install(hostFor({ nodePath: `C:\\${bad}\\node.exe` })), JSON.stringify(bad)).toThrow(/control character|line break/);
      expect(() => install(hostFor({ home: `C:\\${bad}` })), JSON.stringify(bad)).toThrow(/control character|line break/);
      expect(() => install(hostFor({}, { USERNAME: bad })), JSON.stringify(bad)).toThrow(/control character|line break/);
    }
  });

  it("refuses an owner name the script cannot hold safely, and a quote in a name is only doubled", async () => {
    for (const name of ['al"ice', "al;ice", "al|ice", "al\\ice", "annex", "ANNEX", "SYSTEM", "HOST$", "alice.", "al%PATH%ice"]) {
      expect(() => install(hostFor({}, { USERNAME: name })), name).toThrow();
    }
    expect(install(hostFor({}, { USERNAME: "O'Brien" }))).toContain("$Owner = 'O''Brien'");
    const r = await run(["install", "--system", "--print"], hostFor({}, { USERNAME: "" }));
    expect(r.code).toBe(2);
  });

  it("fits in one command line when encoded", () => {
    expect(encodeCommand(install(hostFor())).length).toBeLessThan(32000);
  });
});

describe.skipIf(!onWindows)("the scripts, parsed by the real PowerShell", () => {
  it("parse without errors", async () => {
    expect(await parseWithPowerShell(install(hostFor({ nodePath: "C:\\it's\\node.exe" })))).toBe(0);
    expect(await parseWithPowerShell(uninstall(hostFor(), true))).toBe(0);
  });
});

describe("annex install --system on Windows", () => {
  it("refuses without elevation and runs nothing but the probe", async () => {
    const r = await run(["install", "--system"], hostFor());
    expect(r.code).toBe(1);
    expect(r.err).toContain("elevated PowerShell");
    expect(r.err).toContain("annex install --system --print > annex-install.ps1");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("-Command");
    expect(calls[0]).not.toContain("-EncodedCommand");
  });

  it("runs the script once, encoded, when elevated", async () => {
    elevated = true;
    const host = hostFor();
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(2);
    const encoded = calls[1]!.split(" -EncodedCommand ")[1]!;
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(buildWindowsInstallScript(host, { print: false, force: false }));
    expect(calls[1]).toContain("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  it("refuses before running when the core is not built", async () => {
    elevated = true;
    const r = await run(["install", "--system"], hostFor({ corePath: join(root, "unbuilt", "packages", "core", "dist", "main.js") }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not built");
    expect(calls).toHaveLength(1);
  });

  it("refuses a missing --config before running", async () => {
    elevated = true;
    const r = await run(["install", "--system", "--config", "C:\\nope\\annex.yaml"], hostFor());
    expect(r.code).toBe(2);
    expect(calls).toHaveLength(1);
  });

  it("reports a failing script with its output", async () => {
    elevated = true;
    const host = hostFor({ run: async (_c, args) => (args.includes("-Command") ? { status: 0, output: "True" } : { status: 1, output: "New-LocalUser: access denied" }) });
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(1);
    expect(r.err).toContain("New-LocalUser: access denied");
  });

  it("treats a failed probe as not elevated", async () => {
    const r = await run(["install", "--system"], hostFor({ run: async () => ({ status: 127, output: "" }) }));
    expect(r.code).toBe(1);
    expect(r.err).toContain("elevated PowerShell");
  });
});

describe("annex uninstall --system on Windows", () => {
  it("keeps the account and data by default, and removes only program folders install made", async () => {
    const r = await run(["uninstall", "--system", "--print"], hostFor());
    expect(r.code).toBe(0);
    expect(r.out).toContain("Unregister-ScheduledTask -TaskName $TaskName");
    expect(r.out).toContain("if (Test-Path -LiteralPath (Join-Path $dir $MarkerName)) { Remove-Item -LiteralPath $dir -Recurse -Force }");
    expect(r.out).toContain("Remove-Item -LiteralPath $OwnerTokenCopy -Force");
    expect(r.out).toContain("Disable-LocalUser");
    expect(r.out).not.toContain("Remove-LocalUser");
    expect(r.out).not.toContain("Remove-Item -LiteralPath $DataRoot");
    expect(calls).toEqual([]);
  });

  it("purges only with the marker, checks it before changing anything, and never removes the shared folder", () => {
    const script = uninstall(hostFor(), true);
    expect(script).toContain("-not (Test-Path -LiteralPath $MarkerPath)");
    expect(script.indexOf("so --purge leaves them. Nothing was changed.")).toBeLessThan(script.indexOf("Unregister-ScheduledTask"));
    expect(script).toContain("Remove-LocalUser -Name $Account");
    expect(script).toContain("Remove-Item -LiteralPath $DataRoot -Recurse -Force");
    expect(script).not.toMatch(/Remove-Item[^\r\n]*\$WorkDir/);
    expect(uninstall(hostFor(), false)).not.toContain("so --purge leaves them");
  });

  it("leaves a task it did not make alone", () => {
    expect(uninstall(hostFor())).toContain("was not made by annex install, so it was left alone");
  });

  it("refuses without elevation, and runs once when elevated", async () => {
    expect((await run(["uninstall", "--system"], hostFor())).code).toBe(1);
    expect(calls).toHaveLength(1);
    calls = [];
    elevated = true;
    expect((await run(["uninstall", "--system", "--purge"], hostFor())).code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("-EncodedCommand");
  });
});
