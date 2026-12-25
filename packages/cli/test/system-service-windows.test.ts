import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as nativeJoin, posix, sep, win32 } from "node:path";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner, ServiceHost } from "../src/install.js";
import {
  buildWindowsInstallScript,
  buildWindowsRunScript,
  buildWindowsUninstallScript,
  hereStringBody,
  packForPowerShell,
  quotePowerShell,
  WINDOWS_MARKER_NAME,
} from "../src/system-service-windows.js";
import { cli } from "./harness.js";
import { lintPowerShell } from "./powershell-lint.js";

const { join } = posix;
const onWindows = process.platform === "win32";
const posixPath = (path: string) => path.split(sep).join("/").replace(/^[A-Za-z]:/, "");
const SCOPED_NAME = /\$([A-Za-z_][A-Za-z0-9_]*):/g;
const KNOWN_SCOPES = new Set(["env", "global", "script", "local", "private", "using", "variable"]);

let root: string;
let realRoot: string;
let calls: string[];
let elevated: boolean;

const runner: CommandRunner = async (command, args) => {
  calls.push([command, ...args].join(" "));
  if (args.at(-1)!.includes("IsInRole")) return { status: 0, output: elevated ? "True" : "False" };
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
const found = (index: number, text: string) => {
  if (index < 0) throw new Error(`not in the script: ${text}`);
  return index;
};
const lineAt = (script: string, text: string) => found(lines(script).findIndex((line) => line.includes(text)), text);
const statementAt = (script: string, text: string) => found(lines(script).indexOf(text), text);
const functionBody = (script: string, name: string) => {
  const all = lines(script);
  const start = all.findIndex((line) => line.startsWith(`function ${name}`));
  if (start < 0) throw new Error(`no function ${name}`);
  const end = all.findIndex((line, index) => index >= start && (line === "}" || (index === start && line.endsWith("}"))));
  return all.slice(start, end + 1).join("\n");
};
const unpack = (packed: string) => gunzipSync(Buffer.from(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(packed)![1]!, "base64")).toString("utf8");
const parseWithPowerShell = (script: string) =>
  new Promise<number>((done) => {
    const probe = "$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$t,[ref]$e);if($e.Count){$e|ForEach-Object{[Console]::Error.WriteLine($_.Message)};exit 1}";
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe], (error) => done(error ? 1 : 0));
    child.stdin?.end(script);
  });

function everyScript(): [string, string][] {
  const configured = buildWindowsInstallScript(hostFor(), { print: true, force: false, config: "C:\\conf\\annex.yaml" });
  return [
    ["install", install(hostFor())],
    ["install --force", install(hostFor(), true)],
    ["install --config", configured],
    ["uninstall", uninstall(hostFor())],
    ["uninstall --purge", uninstall(hostFor(), true)],
    ["run.ps1", buildWindowsRunScript()],
    ["bootstrap", packForPowerShell(install(hostFor()))],
  ];
}

beforeEach(() => {
  realRoot = mkdtempSync(nativeJoin(tmpdir(), "annex-win-"));
  root = posixPath(realRoot);
  calls = [];
  elevated = false;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(realRoot, { recursive: true, force: true });
});

describe("quoting for PowerShell", () => {
  it("doubles every kind of single quote", () => {
    expect(quotePowerShell("it's")).toBe("'it''s'");
    expect(quotePowerShell("a\u2018b\u2019c\u201ad\u201be")).toBe("'a\u2018\u2018b\u2019\u2019c\u201a\u201ad\u201b\u201be'");
  });

  it("leaves $, backticks and double quotes inert inside single quotes", () => {
    expect(quotePowerShell('$(calc) `n "x"')).toBe("'$(calc) `n \"x\"'");
  });
});

describe("the generated PowerShell parses (checked on every OS)", () => {
  it("never writes $Name: with a non-name character after the colon, nor a drive-qualified variable", () => {
    for (const [what, script] of everyScript()) {
      for (const match of script.matchAll(SCOPED_NAME)) {
        const after = script[match.index! + match[0].length] ?? "";
        expect(/[A-Za-z0-9_]/.test(after) && KNOWN_SCOPES.has(match[1]!.toLowerCase()), `${what}: ${script.slice(match.index!, match.index! + 40)}`).toBe(true);
      }
    }
  });

  it("passes the lint for common parse and strict-mode traps", () => {
    for (const [what, script] of everyScript()) expect(lintPowerShell(script), what).toEqual([]);
  });

  it("is plain ASCII when the paths and names are", () => {
    for (const [what, script] of everyScript()) expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(script), what).toBe(true);
  });

  it("has a lint that catches the traps it claims to", () => {
    const cases: [string, RegExp][] = [
      ['Write-Host "Refusing $Config: it is a link"', /cannot parse it/],
      ['Write-Host "at $Path:x"', /drive called Path/],
      ["if ($a) { Write-Host 'x'", /unclosed/],
      ["$a = 1\r\nWrite-Host $b", /\$b is read but never set/],
      ["function Do-It([string]$x) { $x }\r\nDo-It('a', 'b')", /calls a PowerShell function like a method/],
      ["$a = 1\r\nif (Test-Path $a -and $a) { }", /operator after a command/],
      ["$a = 1\r\nif ($a && $a) { }", /5\.1 does not have/],
      ["$a = 1 # note", /comment/],
      ["$a = 'it\u2019s'", /never closed/],
      ["$a = @'\r\nx\r\n", /never closed/],
    ];
    for (const [script, problem] of cases) expect(lintPowerShell(script).join("\n"), script).toMatch(problem);
    expect(lintPowerShell('$Config = 1\r\nWrite-Host "${Config}: fine, $($Config + 1) and $env:PATH"')).toEqual([]);
  });
});

describe("annex install --system --print on Windows", () => {
  it("prints a script that checks elevation and the PowerShell edition first, and changes nothing", async () => {
    const r = await run(["install", "--system", "--print"], hostFor());
    expect(r.code).toBe(0);
    expect(r.out).toContain("$Owner = 'alice'");
    expect(r.out).toContain("IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
    expect(r.out.indexOf("Run this from an elevated PowerShell")).toBeLessThan(r.out.indexOf("New-LocalUser"));
    expect(r.out.indexOf("$PSVersionTable.PSEdition -ne 'Desktop'")).toBeLessThan(r.out.indexOf("New-LocalUser"));
    expect(calls).toEqual([]);
  });

  it("makes the account, the task and the folders from known folders, not from environment variables", () => {
    const script = install(hostFor());
    expect(script).toContain("New-LocalUser -Name $Account");
    expect(script).toContain("-PasswordNeverExpires -UserMayNotChangePassword");
    expect(script).toContain("RandomNumberGenerator");
    expect(script).toContain("New-ScheduledTaskTrigger -AtStartup");
    expect(script).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
    expect(script).toContain("$ProgramDir = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Annex'");
    expect(script).toContain("$ProgramData = [Environment]::GetFolderPath('CommonApplicationData')");
    expect(script).toContain("$DataRoot = Join-Path $ProgramData 'Annex'");
    expect(script).toContain("$WorkDir = Join-Path $ProgramData 'annex-work'");
    expect(script).not.toMatch(/\$env:(ProgramData|ProgramFiles|ProgramW6432|SystemRoot|COMPUTERNAME|APPDATA)/i);
  });

  it("never prints, logs or stores the generated password", () => {
    const script = install(hostFor());
    for (const line of lines(script)) {
      if (!/\$Password\b/.test(line)) continue;
      expect(line, line).not.toMatch(/Write-Host|Write-Output|Out-File|Set-Content|Add-Content|Tee-Object|Export-|WriteAll/);
    }
    expect(script).toContain("$Password = $null");
  });

  it("marks the staging folder before anything goes in it", () => {
    const script = install(hostFor());
    expect(script.indexOf("Set-Content -LiteralPath (Join-Path $StagingDir $MarkerName)")).toBeLessThan(script.indexOf("Copy-Tree (Join-Path $Source 'node_modules')"));
    expect(script).toContain(`$MarkerName = '${WINDOWS_MARKER_NAME}'`);
  });

  it("puts the built provider adapters in node_modules itself, since the copy leaves out the links there", () => {
    const script = install(hostFor());
    for (const name of ["provider-anthropic", "provider-google", "provider-bedrock", "provider-foundry"]) {
      expect(lineAt(script, `if (Test-Path -LiteralPath (Join-Path $Source 'packages\\${name}\\dist\\index.js')) {`)).toBeGreaterThan(lineAt(script, "Copy-Tree (Join-Path $Source 'node_modules')"));
      expect(script).toContain(`Copy-Tree (Join-Path $Source 'packages\\${name}\\dist') (Join-Path $StagedAdapter 'dist')`);
      expect(script).toContain(`$StagedAdapter = Join-Path $StagingDir 'node_modules\\@agent-platform\\${name}'`);
    }
  });

  it("refuses a foreign task or account unless --force, and a foreign program folder always", () => {
    const normal = install(hostFor());
    expect(normal).toContain("was not made by annex install. Rename it, or use --force.");
    expect(normal).toContain("exists and was not made by annex install. Check it, then use --force");
    const forced = install(hostFor(), true);
    expect(forced).not.toContain("use --force");
    expect(forced).toContain("exists and was not made by annex install. Move it away first.");
    expect(forced).toContain("Assert-SafeProgramDir $ProgramDir");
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
    expect(lintPowerShell(script)).toEqual([]);
  });

  it("refuses control characters and line breaks in paths and names", () => {
    for (const bad of ["a\nb", "a\rb", "a\u0000b", "a\u2028b", "a\u0085b"]) {
      expect(() => install(hostFor({ nodePath: `C:\\${bad}\\node.exe` })), JSON.stringify(bad)).toThrow(/control character|line break/);
      expect(() => install(hostFor({}, { USERNAME: bad })), JSON.stringify(bad)).toThrow(/control character|line break/);
      expect(() => buildWindowsInstallScript(hostFor(), { print: true, force: false, config: `C:\\${bad}\\c.yaml` }), JSON.stringify(bad)).toThrow(/control character|line break/);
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
});

describe("H2: the data folder cannot be squatted", () => {
  it("makes each folder in one step with owner Administrators and a protected access list, with no icacls", () => {
    const script = install(hostFor());
    const security = functionBody(script, "New-FolderSecurity");
    expect(security).toContain("$security.SetOwner((New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AdministratorsSid))");
    expect(security).toContain("$security.SetAccessRuleProtection($true, $false)");
    const use = functionBody(script, "Use-LockedFolder");
    expect(use).toContain("if ($isNew) { [void][IO.Directory]::CreateDirectory($Path, (New-FolderSecurity $Rules)) }");
    expect(use.indexOf("CreateDirectory")).toBeLessThan(use.indexOf("Assert-AdminOwned $Path"));
    expect(use).toContain("Assert-OnlyWriters $Path $Writers");
    expect(use).toContain("something else put files in it");
    for (const dir of ["$DataRoot", "$DataDir", "$LogDir", "$WorkDir", "$CopiesDir", "$OwnerCopyDir"]) expect(script).toContain(`Use-LockedFolder ${dir} `);
    expect(script).not.toMatch(/icacls|Set-OnlyAccess|New-Item[^\r\n]*\$(DataRoot|DataDir|WorkDir)/i);
  });

  it("checks an existing data folder's owner, writers and links before reading the marker, even with --force", () => {
    for (const script of [install(hostFor()), install(hostFor(), true)]) {
      const check = lineAt(script, "  Assert-SafeDataRoot");
      expect(check).toBeGreaterThan(0);
      expect(check).toBeLessThan(lineAt(script, "$TrustedInstall = Test-Present $MarkerPath"));
      expect(check).toBeLessThan(lineAt(script, "New-LocalUser"));
      expect(script).not.toMatch(/Test-Path -LiteralPath \$MarkerPath/);
    }
    const safe = functionBody(install(hostFor()), "Assert-SafeDataRoot");
    expect(safe).toContain("Assert-AdminOwned $DataRoot");
    expect(safe).toContain("Assert-OnlyWriters $DataRoot @()");
    expect(safe).toContain("Assert-NoLinksUnder $DataRoot @($DataDir, $LogDir) $true");
    expect(safe).toContain("Assert-OnlyWriters $dir @($AccountSid)");
  });

  it("trusts only Administrators and SYSTEM as owners, and refuses links before reading an owner", () => {
    const script = install(hostFor());
    expect(script).toContain("$SystemSid = 'S-1-5-18'");
    expect(script).toContain("$AdministratorsSid = 'S-1-5-32-544'");
    expect(script).toContain("$TrustedOwners = @($SystemSid, $AdministratorsSid)");
    const owned = functionBody(script, "Assert-AdminOwned");
    expect(owned.indexOf("Test-ReparsePoint $item")).toBeLessThan(owned.indexOf("Get-OwnerSidOf $item"));
    expect(owned).toContain("--force does not skip this");
    const writers = functionBody(script, "Assert-OnlyWriters");
    expect(writers).toContain("($rights -band $FolderControlRights) -ne 0");
    expect(writers).toContain("($Writers -notcontains $sid) -and (($rights -band $WriteRights) -ne 0)");
  });

  it("copies the owner token only from a file the annex account owns, read through one handle", () => {
    const read = functionBody(install(hostFor()), "Read-ServiceToken");
    expect(read).toContain("$stream = [IO.File]::Open($TokenPath");
    expect(read).toContain("$fileOwner = $stream.GetAccessControl().GetOwner");
    expect(read).toContain("if ($fileOwner -ne $AccountSid)");
    expect(read).toContain("^[A-Za-z0-9_-]{16,512}$");
  });
});

describe("H3: no elevated step follows a junction in the top folders", () => {
  it("checks the shared folder and the program folders before any change, and never grants DELETE on a top folder", () => {
    const script = install(hostFor(), true);
    const firstChange = lineAt(script, "New-LocalUser");
    for (const check of ["if (Test-Present $WorkDir) { Assert-SafeWorkDir }", "Assert-SafeProgramDir $StagingDir", "Assert-SafeProgramDir $ProgramDir"]) {
      expect(lineAt(script, check), check).toBeGreaterThan(0);
      expect(lineAt(script, check), check).toBeLessThan(firstChange);
    }
    expect(script).toContain("function Get-WriterRules([string]$Sid) { @((New-Rule $Sid 'ReadAndExecute, Write' 'None' 'None'), (New-Rule $Sid 'Modify' 'ContainerInherit, ObjectInherit' 'InheritOnly')) }");
    expect(script).toContain("function Get-ReaderRules([string]$Sid) { @(New-Rule $Sid 'ReadAndExecute' 'ContainerInherit, ObjectInherit' 'None') }");
    expect(script).toContain("Use-LockedFolder $WorkDir (@(Get-AdminRules) + @(Get-WriterRules $AccountSid) + @(Get-WriterRules $OwnerSid)) @($AccountSid, $OwnerSid)");
    const grants = [...script.matchAll(/New-Rule \$(\w+) '([^']+)'/g)].map((match) => `${match[1]} ${match[2]}`);
    expect(grants.filter((grant) => !/^(SystemSid|AdministratorsSid) /.test(grant))).toEqual(["Sid ReadAndExecute", "Sid ReadAndExecute, Write", "Sid Modify", "sid FullControl", "sid ReadAndExecute"]);
    expect(functionBody(script, "New-Sentinel")).toContain("foreach ($sid in @($SystemSid, $AdministratorsSid)) { $security.AddAccessRule((New-Rule $sid 'FullControl' 'None' 'None')) }");
  });

  it("removes trees only after refusing links, with rd, which does not follow junctions", () => {
    const remove = functionBody(install(hostFor()), "Remove-Tree");
    expect(remove.indexOf("Assert-AdminOwned $Path")).toBeLessThan(remove.indexOf("rd /s /q"));
    expect(remove.indexOf("Assert-NoLinksUnder $Path @() $false")).toBeLessThan(remove.indexOf("rd /s /q"));
    expect(remove).toContain("& cmd.exe /d /c rd /s /q $Path");
    expect(remove).toContain("if (Test-Present $Path) { Fail");
  });
});

describe("M3 and M4: the config", () => {
  it("walks every part of the config path, refuses a link anywhere, and compares the resolved path", () => {
    expect(functionBody(install(hostFor()), "Resolve-ConfigSource")).toContain("$found = Resolve-SafePath $Config 'the config'");
    const resolveConfig = functionBody(install(hostFor()), "Resolve-SafePath");
    expect(resolveConfig).toContain("$entries = @($current.GetFileSystemInfos($parts[$index]))");
    expect(resolveConfig).toContain("if (Test-ReparsePoint $found) { Fail");
    expect(resolveConfig).toContain("foreach ($guarded in @($WorkDir, $DataRoot))");
    expect(resolveConfig).toContain("($found.FullName + '\\').StartsWith($guarded.TrimEnd('\\') + '\\', [StringComparison]::OrdinalIgnoreCase)");
    expect(resolveConfig).toContain("'^[A-Za-z]:\\\\[^\\\\]'");
    const copy = functionBody(install(hostFor()), "Copy-ConfigFile");
    expect(copy).toContain("[IO.File]::Open($ConfigSource");
    expect(copy).toContain("(@($OwnerSid) + $TrustedOwners) -notcontains $fileOwner");
    expect(install(hostFor())).not.toMatch(/Copy-Item -LiteralPath \$Config\b|GetFullPath\(\$WorkDir\)/);
  });

  it("keeps config.yaml and env where the annex account can only read", () => {
    const script = install(hostFor());
    expect(script).toContain("$ConfigCopy = Join-Path $DataRoot 'config.yaml'");
    expect(script).toContain("$EnvFile = Join-Path $DataRoot 'env'");
    expect(script).toContain("Use-LockedFolder $DataRoot (@(Get-AdminRules) + @(Get-ReaderRules $AccountSid)) @()");
  });

  it("run.ps1 sets AGENT_PLATFORM_CONFIG after the env file, ignores it there, and drops inherited NODE_OPTIONS", () => {
    const runScript = buildWindowsRunScript();
    expect(lineAt(runScript, "$env:AGENT_PLATFORM_CONFIG = ")).toBeGreaterThan(lineAt(runScript, "Set-Item -LiteralPath ('Env:' + $name) -Value $value"));
    expect(runScript).toContain("if ($name -eq 'AGENT_PLATFORM_CONFIG') {");
    expect(runScript).toContain("$OwnedNames = '^(AGENT_PLATFORM_CONFIG|NODE_OPTIONS|GIT_CONFIG_.*)$'");
    expect(lineAt(runScript, "Remove-Item -LiteralPath ('Env:' + $variable.Name)")).toBeLessThan(lineAt(runScript, "Get-Content -LiteralPath $EnvFile"));
    expect(runScript).not.toMatch(/\$env:ProgramData/i);
  });

  it("run.ps1 adds safe.directory after any git settings from the env file", () => {
    const runScript = buildWindowsRunScript();
    expect(runScript).toContain("Set-Item -LiteralPath ('Env:GIT_CONFIG_KEY_' + $gitCount) -Value 'safe.directory'");
    expect(runScript).toContain("$env:GIT_CONFIG_COUNT = [string]($gitCount + 1)");
    expect(runScript).not.toContain("GIT_CONFIG_KEY_0");
  });
});

describe("M2: the owner token copy", () => {
  it("goes in an admin-made folder under ProgramData that only the owner can read, never in APPDATA", () => {
    const script = install(hostFor());
    expect(script).toContain("$CopiesDir = Join-Path $DataRoot 'owner'");
    expect(script).toContain("$OwnerCopyDir = Join-Path $CopiesDir $Owner");
    expect(script).toContain("$OwnerTokenCopy = Join-Path $OwnerCopyDir 'owner-token'");
    expect(script).toContain("Use-LockedFolder $OwnerCopyDir (@(Get-AdminRules) + @(Get-ReaderRules $OwnerSid)) @()");
    expect(lineAt(script, "Use-LockedFolder $OwnerCopyDir")).toBeLessThan(lineAt(script, "[IO.File]::WriteAllText($OwnerTokenCopy, $Token)"));
    const withoutHostPaths = lines(script).filter((line) => !/^\$(Source|Config|Node) = /.test(line));
    expect(withoutHostPaths.join("\n")).not.toMatch(/AppData|OwnerAppData/i);
    expect(uninstall(hostFor())).toContain("if (Test-Present $OwnerCopyDir) { Remove-Tree $OwnerCopyDir }");
  });
});

describe("M6: the service restarts itself and stops cleanly", () => {
  it("run.ps1 restarts node with backoff, and stops when node exits 0", () => {
    const runScript = buildWindowsRunScript();
    expect(runScript).toContain("while ($true) {");
    expect(runScript).toContain("$process.WaitForExit()");
    expect(runScript).toContain("$handle = $process.Handle");
    expect(runScript).toContain("if ($code -eq 0) { Write-RunLog 'node exited with 0, so run.ps1 stops'; exit 0 }");
    expect(runScript).toContain("$delay = [Math]::Min($delay * 2, 60)");
    expect(runScript).not.toContain("-Wait ");
  });

  it("stops the task and every process under the program folder, by full path, before replacing or removing it", () => {
    const script = install(hostFor());
    expect(statementAt(script, "Stop-AnnexService")).toBeLessThan(lineAt(script, "if (Test-Present $ProgramDir) { Remove-Tree $ProgramDir }"));
    const test = functionBody(script, "Test-ServiceProcess");
    expect(test).toContain("$Process.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)");
    expect(test).toContain("$prefix = $dir.TrimEnd('\\') + '\\'");
    expect(script).not.toMatch(/Get-Process -Name|Stop-Process -Name/);
    const removal = uninstall(hostFor());
    expect(statementAt(removal, "Stop-AnnexService")).toBeLessThan(lineAt(removal, "Remove-Tree $dir"));
  });
});

describe("the LOW findings", () => {
  it("L1: refuses an annex account that is an administrator", () => {
    const script = install(hostFor(), true);
    expect(functionBody(script, "Assert-NotAdministrator")).toContain("Get-LocalGroupMember -SID $AdministratorsSid");
    expect(lineAt(script, "if ($null -ne $AccountSid) { Assert-NotAdministrator }")).toBeLessThan(lineAt(script, "New-LocalUser"));
  });

  it("L2: sets the new password right before registering the task with it", () => {
    const all = lines(install(hostFor()));
    const reset = all.findIndex((line) => line.startsWith("Set-LocalUser -Name $Account -Password"));
    expect(all[reset + 1]).toBe("Enable-LocalUser -Name $Account");
    expect(all[reset + 2]).toMatch(/^Register-ScheduledTask .*-Password \$Password /);
  });

  it("L5: names the task folder in every task cmdlet", () => {
    for (const script of [install(hostFor()), uninstall(hostFor(), true)]) {
      for (const match of script.matchAll(/(Get|Stop|Start|Register|Unregister)-ScheduledTask(Info)? -TaskName \$TaskName[^\r\n]*/g)) {
        expect(match[0], match[0]).toContain("-TaskPath $TaskPath");
      }
    }
    expect(install(hostFor())).toContain("$TaskPath = '\\'");
  });

  it("L6: fails when no owner token appears", () => {
    const script = install(hostFor());
    expect(script).not.toMatch(/^\s*exit 0/m);
    expect(script).toContain("Fail \"There is no owner token at $TokenPath after 30 seconds");
  });

  it("keeps other hidden accounts when it adds annex to the hidden list", () => {
    expect(install(hostFor())).toContain("if (-not (Test-Path -LiteralPath $HiddenList)) { New-Item -Path $HiddenList -Force | Out-Null }");
  });
});

describe("second review: MEDIUM 1, nobody else can change the config or the source before install reads them", () => {
  const trusted = "$PathTrusted = @($OwnerSid, $TrustedInstallerSid) + $TrustedOwners";

  it("trusts only the owner, Administrators, SYSTEM and TrustedInstaller on the path", () => {
    const script = install(hostFor());
    expect(script).toContain("$TrustedInstallerSid = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'");
    expect(script).toContain("$TrustedOwners = @($SystemSid, $AdministratorsSid)");
    expect(statementAt(script, trusted)).toBe(statementAt(script, "$OwnerSid = Get-OwnerSid") + 1);
    expect(functionBody(script, "Get-OtherHolder")).toContain("($rule.AccessControlType -eq $Allow) -and (Test-AppliesToFolder $rule) -and ($PathTrusted -notcontains $rule.IdentityReference.Value) -and (([int]$rule.FileSystemRights -band $Rights) -ne 0)");
  });

  it("checks Delete, WriteDAC and WriteOwner on every part, DeleteSubdirectoriesAndFiles on its parent, and WriteData or AppendData on the file", () => {
    const script = install(hostFor());
    expect(script).toContain("$PathControlRights = 0x10000000 -bor [int][Security.AccessControl.FileSystemRights]'Delete, ChangePermissions, TakeOwnership'");
    expect(script).toContain("$DeleteChildRights = 0x10000000 -bor [int][Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles'");
    expect(script).toContain("$FileWriteRights = 0x50000000 -bor [int][Security.AccessControl.FileSystemRights]'WriteData, AppendData'");
    const walk = functionBody(script, "Resolve-SafePath");
    const loopStart = walk.indexOf("for ($index = 0;");
    expect(walk.indexOf("$deleter = Get-OtherHolder $current $DeleteChildRights")).toBeGreaterThan(loopStart);
    expect(walk.indexOf("$controller = Get-OtherHolder $found $PathControlRights")).toBeGreaterThan(loopStart);
    expect(walk.indexOf("if ($PathTrusted -notcontains $partOwner) { Fail")).toBeGreaterThan(walk.indexOf("$partOwner = Get-OwnerSidOf $found"));
    expect(walk.indexOf("$partOwner = Get-OwnerSidOf $found")).toBeGreaterThan(loopStart);
    expect(walk.indexOf("$current = $found")).toBeGreaterThan(walk.indexOf("$controller = Get-OtherHolder $found $PathControlRights"));
    expect(walk).toContain("if ($null -ne $deleter) { Fail");
    expect(walk).toContain("if ($null -ne $controller) { Fail");
    const config = functionBody(script, "Resolve-ConfigSource");
    expect(config.indexOf("$writer = Get-OtherHolder $found $FileWriteRights")).toBeGreaterThan(config.indexOf("-is [IO.FileInfo]"));
    expect(config).toContain("if ($null -ne $writer) { Fail");
  });

  it("resolves the config again on the line right before it is copied", () => {
    const all = lines(install(hostFor()));
    const copy = all.indexOf("  Copy-ConfigFile");
    expect(all.slice(copy - 2, copy)).toEqual(["$ConfigSource = Resolve-ConfigSource", "if ($null -ne $ConfigSource) {"]);
    expect(all.filter((line) => line === "$ConfigSource = Resolve-ConfigSource")).toHaveLength(2);
    expect(all.indexOf("$ConfigSource = Resolve-ConfigSource")).toBeLessThan(all.findIndex((line) => line.includes("New-LocalUser")));
  });

  it("checks the source folder the same way, before any change", () => {
    const script = install(hostFor());
    expect(functionBody(script, "Assert-SafeSource")).toContain("$found = Resolve-SafePath $Source 'the source'");
    expect(statementAt(script, "Assert-SafeSource")).toBeGreaterThan(statementAt(script, trusted));
    expect(statementAt(script, "Assert-SafeSource")).toBeLessThan(lineAt(script, "New-LocalUser"));
    expect(statementAt(script, "Assert-SafeSource")).toBeLessThan(lineAt(script, "Copy-Tree (Join-Path $Source"));
  });
});

describe("second review: MEDIUM 2, stopping the service", () => {
  it("matches processes by the annex account's SID or a program under the program folder, never by command line", () => {
    for (const script of [install(hostFor()), uninstall(hostFor(), true)]) {
      const test = functionBody(script, "Test-ServiceProcess");
      expect(test).not.toContain("CommandLine");
      expect(test).toContain("$owner = Invoke-CimMethod -InputObject $Process -MethodName GetOwnerSid -ErrorAction SilentlyContinue");
      expect(test).toContain("return ($null -ne $owner) -and ($owner.ReturnValue -eq 0) -and ($owner.Sid -eq $AccountSid)");
      expect(test).toContain("if ($null -eq $AccountSid) { return $false }");
      const stop = functionBody(script, "Stop-AnnexService");
      expect(stop).toContain("$left = @(Get-ServiceProcessIds)");
      expect(stop).toContain("foreach ($id in $left) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }");
      expect(stop).toContain("Start-Sleep -Seconds 1");
      expect(stop).toMatch(/Fail "Processes of the \$Account account or under \$ProgramDir are still running after 30 seconds/);
      expect(statementAt(script, "$AccountSid = Get-AccountSidOrNull")).toBeLessThan(statementAt(script, "Stop-AnnexService"));
    }
  });
});

describe("second review: the LOW findings", () => {
  it("takes the owner SID from the token running the script and refuses a USERNAME that names someone else", () => {
    const owner = functionBody(install(hostFor()), "Get-OwnerSid {");
    expect(owner).toContain("$identity = [Security.Principal.WindowsIdentity]::GetCurrent()");
    expect(owner).toContain("return $identity.User.Value");
  });

  it("run.ps1 logs any error starting node and backs off instead of ending", () => {
    const all = lines(buildWindowsRunScript());
    const loop = all.indexOf("while ($true) {");
    const tryAt = all.indexOf("  try {", loop);
    const catchAt = all.indexOf("  } catch {", loop);
    expect(tryAt).toBeGreaterThan(loop);
    expect(all.findIndex((line) => line.includes("$process = Start-Process"))).toBeGreaterThan(tryAt);
    expect(all.findIndex((line) => line.includes("$process = Start-Process"))).toBeLessThan(catchAt);
    expect(all[catchAt + 1]).toBe("    Write-RunLog ('could not run node, ' + $_.Exception.Message)");
    expect(all.indexOf("  Start-Sleep -Seconds $delay")).toBeGreaterThan(catchAt);
    expect(functionBody(buildWindowsRunScript(), "Write-RunLog")).toContain("catch { [Console]::Error.WriteLine($Text) }");
  });

  it("run.ps1 keeps the last error log as annex-error.log.1 before each start", () => {
    const runScript = buildWindowsRunScript();
    const rotate = "    if (Test-Path -LiteralPath $ErrorLog) { Move-Item -LiteralPath $ErrorLog -Destination ($ErrorLog + '.1') -Force }";
    expect(runScript).toContain("$ErrorLog = Join-Path $LogDir 'annex-error.log'");
    expect(lineAt(runScript, rotate)).toBe(lineAt(runScript, "$process = Start-Process") - 1);
    expect(runScript).toContain("-RedirectStandardError $ErrorLog");
  });

  it("puts an admin-owned file annex can only read in data, logs and annex-work, so it cannot empty them into mount points", () => {
    const script = install(hostFor());
    const sentinel = functionBody(script, "New-Sentinel");
    expect(script).toContain("$SentinelName = '.annex-keep'");
    expect(sentinel).toContain("$security.SetOwner((New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AdministratorsSid))");
    expect(sentinel).toContain("$security.SetAccessRuleProtection($true, $false)");
    expect(sentinel).toContain("foreach ($sid in $Readers) { $security.AddAccessRule((New-Rule $sid 'ReadAndExecute' 'None' 'None')) }");
    expect(sentinel).toContain("if (Test-Present $path) { Assert-Sentinel $path; return }");
    expect(sentinel.trimEnd().split("\n").slice(-3, -1)).toEqual(["  Assert-Sentinel $path", "  Assert-AdminOwned $Folder"]);
    for (const [folder, readers] of [["DataDir", "@($AccountSid)"], ["LogDir", "@($AccountSid)"], ["WorkDir", "@($AccountSid, $OwnerSid)"]]) {
      const made = lineAt(script, `Use-LockedFolder $${folder} `);
      expect(statementAt(script, `New-Sentinel $${folder} ${readers}`), folder).toBeGreaterThan(made);
    }
  });

  it("purges the data folder before the account, so a failed purge can run again", () => {
    const script = uninstall(hostFor(), true);
    expect(statementAt(script, "if (Test-Present $DataRoot) { Remove-Tree $DataRoot }")).toBeLessThan(lineAt(script, "Remove-LocalUser -Name $Account"));
    expect(functionBody(script, "Get-AccountDescription")).toContain("(Get-LocalUser -SID $AccountSid).Description");
    expect(script).toContain("$ForeignAccount = ($null -ne $AccountSid) -and -not $HasMarker -and -not $OurAccount");
    expect(install(hostFor())).toContain("-AccountNeverExpires -Description $AccountDescription");
  });
});

describe("second review: the nits", () => {
  it("refuses a run script that would end the here-string install writes it with", () => {
    expect(() => hereStringBody(["a", "'@ b"])).toThrow(/here-string/);
    expect(hereStringBody(["a", " '@"])).toEqual(["a", " '@"]);
    const all = lines(install(hostFor()));
    const open = all.findIndex((line) => line.endsWith("-Encoding ASCII -Value @'"));
    expect(all.indexOf("'@", open)).toBe(open + lines(buildWindowsRunScript()).length);
  });

  it("the lint accepts what PowerShell 5.1 accepts", () => {
    const fine = [
      "$a, $b = 1, 2\r\nWrite-Host $b",
      "$block = { param($x) $x }",
      "Get-Item -LiteralPath 'x' -OutVariable got | Out-Null\r\nWrite-Host $got",
      "Write-Host $MyInvocation.MyCommand $PID",
      "Get-ChildItem | Where-Object Name -match 'x'",
    ];
    for (const script of fine) expect(lintPowerShell(script), script).toEqual([]);
  });

  it("the lint catches else if, the ternary, a capitalised operator after a command, and calls to functions nobody defined", () => {
    const cases: [string, RegExp][] = [
      ["$a = 1\r\nif ($a) { } else if ($a) { }", /else if/],
      ["$a = 1\r\n$b = $a ? 1 : 2", /5\.1 does not have/],
      ["$a = 1\r\nif (Test-Path $a -And $a) { }", /operator after a command/],
      ["Assert-Missing 'x'", /Assert-Missing is not a function/],
      ["$a = Get-Missing", /Get-Missing is not a function/],
      ["if (Test-Typo $x) { }", /Test-Typo is not a function/],
    ];
    for (const [script, problem] of cases) expect(lintPowerShell(script).join("\n"), script).toMatch(problem);
    expect(lintPowerShell("function Assert-Here { }\r\nAssert-Here\r\n$a = @{ Name = 1 }")).toEqual([]);
  });
});

const randomPath = (ending: string) => {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = randomBytes(300);
  let path = "C:\\";
  for (let index = 0; path.length < 260 - ending.length; index++) path += path.length % 40 === 39 ? "\\" : alphabet[bytes[index]! % alphabet.length];
  return path + ending;
};

describe("third review", () => {
  it("leaves at least 2000 characters under the command line limit with three random 260 character paths", () => {
    const paths = [randomPath("\\node.exe"), randomPath("\\packages\\core\\dist\\main.js"), randomPath("\\annex.yaml")];
    for (const path of paths) expect(path).toHaveLength(260);
    const host = hostFor({ nodePath: paths[0]!, corePath: paths[1]! });
    const loader = packForPowerShell(buildWindowsInstallScript(host, { print: true, force: false, config: paths[2]! }));
    expect(loader.length).toBeLessThanOrEqual(32000 - 2000);
  });

  it("passes the loader as one line with no double quote or backslash, so Windows quoting keeps it one argument", () => {
    const loader = packForPowerShell(install(hostFor()));
    expect(loader).not.toMatch(/["\\\r\n]/);
    expect(unpack(loader)).toBe(install(hostFor()));
  });

  it("stages the sentinel in the admin-only data folder and renames it into place, never opening the final name", () => {
    const sentinel = functionBody(install(hostFor()), "New-Sentinel");
    expect(sentinel).toContain("$staged = Join-Path $DataRoot ($SentinelName + '-' + [Guid]::NewGuid().ToString('N'))");
    expect(sentinel).toContain("$stream = [IO.File]::Create($staged, 1, [IO.FileOptions]::None, $security)");
    expect(sentinel).toContain("try { [IO.File]::Move($staged, $path) }");
    expect(sentinel).not.toMatch(/Create\(\$path|Open\(\$path|Set-Content|Out-File/);
    expect(sentinel.indexOf("[IO.File]::Move($staged, $path)")).toBeGreaterThan(sentinel.indexOf("$stream.Dispose()"));
    expect(sentinel).toMatch(/catch \{\n\s+Remove-Item -LiteralPath \$staged -Force\n\s+Fail /);
  });

  it("refuses an existing sentinel name that is not an admin-owned plain file nobody else can write", () => {
    const check = functionBody(install(hostFor()), "Assert-Sentinel");
    expect(check).toContain("Assert-AdminOwned $Path");
    expect(check).toContain("if (-not ((Get-ItemOrNull $Path) -is [IO.FileInfo])) { Fail");
    expect(check).toContain("Assert-OnlyWriters $Path @()");
  });

  it("stops processes the annex account owns even when their owner SID cannot be read, by user name too", () => {
    for (const script of [install(hostFor()), uninstall(hostFor(), true)]) {
      const ids = functionBody(script, "Get-ServiceProcessIds");
      expect(ids).toContain("$byProcess = @(Get-CimInstance -ClassName Win32_Process | Where-Object { Test-ServiceProcess $_ } | ForEach-Object { [int]$_.ProcessId })");
      expect(ids).toContain("$accountName = [Environment]::MachineName + '\\' + $Account");
      expect(ids).toContain("$byName = @(Get-Process -IncludeUserName | Where-Object { $_.UserName -eq $accountName } | ForEach-Object { [int]$_.Id })");
      expect(ids).toContain("return @(@($byProcess) + @($byName) | Sort-Object -Unique)");
      const test = functionBody(script, "Test-ServiceProcess");
      expect(test.indexOf("$Process.ExecutablePath.StartsWith($prefix")).toBeLessThan(test.indexOf("GetOwnerSid"));
    }
  });

  it("compares USERNAME with the short name of the running identity and never translates the name", () => {
    const owner = functionBody(install(hostFor()), "Get-OwnerSid {");
    expect(owner).toContain("$shortName = $identity.Name.Substring($identity.Name.LastIndexOf([char]92) + 1)");
    expect(owner).toContain("if ($shortName -ne $Owner) { Fail");
    expect(owner).toContain("return $identity.User.Value");
    expect(owner).not.toContain("NTAccount");
    expect(owner).not.toContain("Translate(");
  });

  it("purges a data folder without its marker when the annex account is the one install made", () => {
    const script = uninstall(hostFor(), true);
    expect(script).toContain("$OurAccount = ($null -ne $AccountSid) -and ((Get-AccountDescription) -eq $AccountDescription)");
    expect(script).toContain("$ForeignData = (Test-Present $DataRoot) -and -not $HasMarker -and -not $OurData");
    expect(statementAt(script, "$OurAccount = ($null -ne $AccountSid) -and ((Get-AccountDescription) -eq $AccountDescription)")).toBeLessThan(statementAt(script, "Stop-AnnexService"));
  });

  it("the lint reads parameters with attributes in the parameter list", () => {
    expect(lintPowerShell("function Do-It { param([Parameter(Mandatory)][string]$Name, [int]$Count) $Name + $Count }\r\nDo-It -Name 'x' -Count 1")).toEqual([]);
    expect(lintPowerShell("$block = { param([Parameter(Mandatory = $true)]$x) $x }")).toEqual([]);
    expect(lintPowerShell("function Do-It { param([Parameter(Mandatory)]$Name) $Nmae }").join("\n")).toMatch(/\$nmae is read but never set/i);
  });
});

describe("VM test: the batch logon right", () => {
  it("grants annex Log on as a batch job right after the account exists and before the task is registered", () => {
    const script = install(hostFor());
    const grant = statementAt(script, "Grant-BatchLogon");
    expect(grant).toBeGreaterThan(lineAt(script, "  $AccountSid = Get-AccountSidOrNull"));
    expect(grant).toBeLessThan(lineAt(script, "Register-ScheduledTask "));
    expect(script).toContain("function Grant-BatchLogon { Import-AccountRights; [AnnexAccountRights]::Grant((Get-AccountSidBytes), 'SeBatchLogonRight') }");
    expect(script).toContain("[DllImport(\"advapi32.dll\")] static extern uint LsaAddAccountRights(IntPtr policy, byte[] sid, LsaString[] rights, uint count);");
    expect(statementAt(script, "$AccountRightsSource = @'")).toBeLessThan(statementAt(script, "'@"));
  });

  it("revokes the right before purge removes the account, and only purge loads the LSA code", () => {
    const purge = uninstall(hostFor(), true);
    expect(statementAt(purge, "  Revoke-BatchLogon")).toBeLessThan(lineAt(purge, "Remove-LocalUser -Name $Account"));
    expect(statementAt(purge, "  Revoke-BatchLogon")).toBeGreaterThan(lineAt(purge, "if ($null -ne $AccountSid) {"));
    expect(purge).toContain("if (!grant && status == NoRightsHeld) return;");
    expect(uninstall(hostFor(), false)).not.toContain("Add-Type");
  });

  it("waits for Windows to unload the profile, and otherwise disables the account and asks for a restart before removing anything else", () => {
    const purge = uninstall(hostFor(), true);
    const all = lines(purge);
    const check = all.indexOf("  if (-not (Test-ProfileUnloaded)) {");
    expect(check).toBeGreaterThan(all.indexOf("  Revoke-BatchLogon"));
    expect(all[check + 1]).toMatch(/^    Fail "Windows still has the profile of \$Account loaded after 30 seconds.*Restart Windows, then run annex uninstall --system --purge again\."$/);
    expect(check).toBeLessThan(lineAt(purge, "Remove-CimInstance"));
    expect(check).toBeLessThan(lineAt(purge, "Remove-LocalUser -Name $Account"));
    expect(functionBody(purge, "Test-ProfileUnloaded")).toContain("if (($userProfile.Count -eq 0) -or -not $userProfile[0].Loaded) { return $true }");
    expect(purge).not.toMatch(/\$profile\b/i);
  });
});

describe("fourth review", () => {
  it("purges a data folder without a marker only when the annex account install made can read it", () => {
    const script = uninstall(hostFor(), true);
    const ours = "$OurData = $OurAccount -and (Test-Present $DataRoot) -and (Test-Grants $DataRoot $AccountSid 'ReadAndExecute')";
    expect(statementAt(script, ours)).toBeGreaterThan(statementAt(script, "$OurAccount = ($null -ne $AccountSid) -and ((Get-AccountDescription) -eq $AccountDescription)"));
    expect(statementAt(script, ours)).toBeLessThan(statementAt(script, "$ForeignData = (Test-Present $DataRoot) -and -not $HasMarker -and -not $OurData"));
    expect(script).toContain("$ForeignAccount = ($null -ne $AccountSid) -and -not $HasMarker -and -not $OurAccount");
  });

  it("disables annex and revokes its batch right before purge removes anything", () => {
    const all = lines(uninstall(hostFor(), true));
    const start = all.indexOf("Write-Host \"Removing $DataRoot and the $Account account\"");
    expect(all.slice(start + 1, start + 6)).toEqual([
      "if ($null -ne $AccountSid) {",
      "  Disable-LocalUser -Name $Account",
      "  Revoke-BatchLogon",
      "}",
      "if (Test-Present $DataRoot) { Remove-Tree $DataRoot }",
    ]);
  });

  it("compiles the LSA code in a new admin-only folder, with TMP and TEMP pointed there and restored", () => {
    for (const script of [install(hostFor()), uninstall(hostFor(), true)]) {
      const importer = functionBody(script, "Import-AccountRights");
      const order = [
        "if ($null -ne ('AnnexAccountRights' -as [type])) { return }",
        "$compileDir = Join-Path ([Environment]::GetFolderPath('Windows')) ('Temp\\annex-compile-' + [Guid]::NewGuid().ToString('N'))",
        "if (Test-Present $compileDir) { Fail",
        "[void][IO.Directory]::CreateDirectory($compileDir, (New-FolderSecurity @(Get-AdminRules)))",
        "Assert-AdminOwned $compileDir",
        "Assert-OnlyWriters $compileDir @()",
        "$savedTmp = $env:TMP",
        "$env:TMP = $compileDir",
        "$env:TEMP = $compileDir",
        "Add-Type -TypeDefinition $AccountRightsSource",
        "} finally {",
        "$env:TMP = $savedTmp",
        "$env:TEMP = $savedTemp",
        "Remove-CompileFolder $compileDir",
      ];
      const positions = order.map((text) => importer.indexOf(text));
      expect(positions.every((at) => at >= 0), JSON.stringify(positions)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      expect(script.match(/Add-Type/g)).toHaveLength(1);
      expect(script).toContain("function Revoke-BatchLogon { Import-AccountRights; [AnnexAccountRights]::Revoke(");
    }
  });

  it("retries removing the compile folder and only warns if it stays, so cleanup never aborts the run", () => {
    for (const script of [install(hostFor()), uninstall(hostFor(), true)]) {
      const cleanup = functionBody(script, "Remove-CompileFolder");
      const order = [
        "Assert-AdminOwned $Path",
        "Assert-NoLinksUnder $Path @() $false",
        "for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {",
        "& cmd.exe /d /c rd /s /q $Path",
        "if (-not (Test-Present $Path)) { return }",
        "Start-Sleep -Seconds 1",
        "Write-Warning",
      ];
      const positions = order.map((text) => cleanup.indexOf(text));
      expect(positions.every((at) => at >= 0), JSON.stringify(positions)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      expect(cleanup).not.toContain("Fail");
      expect(functionBody(script, "Import-AccountRights")).not.toContain("Remove-Tree");
    }
  });

  it("checks the folder is still admin-owned after the sentinel is moved into it", () => {
    const sentinel = functionBody(install(hostFor()), "New-Sentinel");
    expect(sentinel.indexOf("  Assert-AdminOwned $Folder")).toBeGreaterThan(sentinel.indexOf("[IO.File]::Move($staged, $path)"));
  });

  it("marshals the bool of LsaRemoveAccountRights as one byte, like BOOLEAN", () => {
    expect(uninstall(hostFor(), true)).toContain("static extern uint LsaRemoveAccountRights(IntPtr policy, byte[] sid, [MarshalAs(UnmanagedType.U1)] bool all, LsaString[] rights, uint count);");
  });
});

describe("passing the script to PowerShell", () => {
  it("packs the script so it fits in one command line, and unpacks to the same text", () => {
    const script = install(hostFor());
    const packed = packForPowerShell(script);
    expect(unpack(packed)).toBe(script);
    expect(packed).toContain("Invoke-Expression $text");
    expect(packed.length).toBeLessThan(32000);
    expect(packForPowerShell(uninstall(hostFor(), true)).length).toBeLessThan(32000);
  });
});

describe.skipIf(!onWindows)("the scripts, parsed by the real PowerShell", () => {
  it("parse without errors", async () => {
    for (const [what, script] of everyScript()) expect(await parseWithPowerShell(script), what).toBe(0);
    expect(await parseWithPowerShell(install(hostFor({ nodePath: "C:\\it's\\node.exe" })))).toBe(0);
  });
});

describe("annex install --system on Windows", () => {
  it("refuses without elevation and runs nothing but the probe", async () => {
    const r = await run(["install", "--system"], hostFor());
    expect(r.code).toBe(1);
    expect(r.err).toContain("elevated PowerShell");
    expect(r.err).toContain("annex.cmd install --system --print > annex-install.ps1");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("-Command");
    expect(calls[0]).not.toContain("-EncodedCommand");
  });

  it("runs the packed script once, as one -Command argument, when elevated", async () => {
    elevated = true;
    const host = hostFor();
    const r = await run(["install", "--system"], host);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(2);
    const loader = calls[1]!.split(" -Command ")[1]!;
    expect(unpack(loader)).toBe(buildWindowsInstallScript(host, { print: false, force: false }));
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
    const host = hostFor({ run: async (_c, args) => (args.at(-1)!.includes("IsInRole") ? { status: 0, output: "True" } : { status: 1, output: "New-LocalUser: access denied" }) });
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
    expect(r.out).toContain("Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath");
    expect(r.out).toContain("if (Test-Present (Join-Path $dir $MarkerName)) { Remove-Tree $dir }");
    expect(r.out).toContain("Disable-LocalUser");
    expect(r.out).not.toContain("Remove-LocalUser");
    expect(r.out).not.toContain("Remove-Tree $DataRoot");
    expect(calls).toEqual([]);
  });

  it("M1: purges only with a trusted marker and no links anywhere in the data folder, before changing anything, and never with Remove-Item", () => {
    const script = uninstall(hostFor(), true);
    const firstChange = statementAt(script, "Stop-AnnexService");
    expect(lineAt(script, "if (Test-Present $DataRoot) { Assert-SafeDataRoot }")).toBeLessThan(statementAt(script, "$HasMarker = Test-Present $MarkerPath"));
    expect(lineAt(script, "so --purge leaves them. Nothing was changed.")).toBeLessThan(firstChange);
    expect(lineAt(script, "if (Test-Present $DataRoot) { Assert-NoLinksUnder $DataRoot @() $false }")).toBeLessThan(firstChange);
    expect(script).toContain("Remove-LocalUser -Name $Account");
    expect(script).toContain("if (Test-Present $DataRoot) { Remove-Tree $DataRoot }");
    expect(script).not.toMatch(/Remove-Item[^\r\n]*-Recurse/);
    expect(script).not.toMatch(/Remove-Tree \$WorkDir/);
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
    expect(calls[1]).toContain(" -Command $packed = [Convert]::FromBase64String('");
  });
});
