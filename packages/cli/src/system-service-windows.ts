import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { RequestError, UsageError } from "./errors.js";
import { refuseControlCharacters, type ServiceHost } from "./install.js";
import type { SystemInstallOptions, SystemUninstallOptions } from "./system-service.js";

const { dirname, join, normalize, resolve } = win32;

export const WINDOWS_ACCOUNT = "annex";
export const WINDOWS_TASK_NAME = "Annex";
export const WINDOWS_TASK_DESCRIPTION = "Annex job runner, own account";
export const WINDOWS_MARKER_NAME = ".annex-install";
export const WINDOWS_MARKER_TEXT = "Made by annex install. While this file is here, annex uninstall --system --purge removes the annex account and the data folder.";
const PROGRAM_FOLDER = "Annex";
const DATA_FOLDER = "Annex";
const WORK_FOLDER = "annex-work";
const ENV_FILE_NAME = "env";
const RUN_SCRIPT_NAME = "run.ps1";
const LOG_NAME = "annex.log";
const ERROR_LOG_NAME = "annex-error.log";
const OWNER_TOKEN_COPY = join("annex", "owner-token");
const DEFAULT_SYSTEM_ROOT = "C:\\Windows";
const POWERSHELL_UNDER_SYSTEM_ROOT = ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"];
const SID_SYSTEM = "S-1-5-18";
const SID_ADMINISTRATORS = "S-1-5-32-544";
const TOKEN_WAIT_SECONDS = 30;
const RESTART_COUNT = 999;
const RESTART_INTERVAL_MINUTES = 1;
const RUN_SCRIPT_END_MARKER = "ANNEX_RUN_END";
const ENV_FILE_HEADER = "# One NAME='value' per line, in single quotes, with no export. Provider API keys go here.";
const USER_NAME_FORBIDDEN = /["/\\[\]:;|=,+*?<>@%]/;
const LINE_BREAKS_AND_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const POWERSHELL_QUOTES = /['\u2018\u2019\u201a\u201b]/g;
const ELEVATION_PROBE = "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)";
const POWERSHELL_ARGUMENTS = ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass"];
const ENCODED_COMMAND_LIMIT = 32000;

export function quotePowerShell(text: string): string {
  return `'${text.replace(POWERSHELL_QUOTES, (quote) => quote + quote)}'`;
}

export function refuseUnsafeText(what: string, value: string): void {
  refuseControlCharacters(what, value);
  if (LINE_BREAKS_AND_CONTROLS.test(value)) throw new UsageError(`The ${what} contains a line break or control character, which a script cannot hold`);
}

export function windowsServiceOwner(host: ServiceHost): string {
  const name = host.env.USERNAME?.trim();
  if (!name || name.endsWith("$") || name.toLowerCase() === "system") {
    throw new UsageError("Cannot tell who owns this install. Run it from your own account in an elevated PowerShell, or with --print as yourself.");
  }
  refuseUnsafeText("user name", name);
  if (USER_NAME_FORBIDDEN.test(name) || /[. ]$/.test(name) || name.toLowerCase() === WINDOWS_ACCOUNT) {
    throw new UsageError(`"${name}" is not a user name annex install can use`);
  }
  return name;
}

function sourceRoot(host: ServiceHost): string {
  return dirname(dirname(dirname(dirname(normalize(host.corePath)))));
}

function chooseWindowsConfig(host: ServiceHost, requested: string | undefined): string {
  const fromEnv = host.env.AGENT_PLATFORM_CONFIG?.trim() || undefined;
  const chosen = requested ?? fromEnv;
  if (chosen === undefined) return join(sourceRoot(host), "config.yaml");
  const base = requested !== undefined ? host.cwd : join(sourceRoot(host), "packages", "core");
  return resolve(base, chosen);
}

function ownerAppData(host: ServiceHost): string {
  return normalize(host.env.APPDATA?.trim() || join(host.home, "AppData", "Roaming"));
}

const declare = (name: string, value: string) => `$${name} = ${quotePowerShell(value)}`;

function scriptHeader(host: ServiceHost, owner: string): string[] {
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["home folder", host.home], ["config folder", host.env.APPDATA ?? ""]] as const) {
    refuseUnsafeText(what, value);
  }
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Set-StrictMode -Version 2",
    declare("Owner", owner),
    declare("OwnerAppData", ownerAppData(host)),
    declare("Account", WINDOWS_ACCOUNT),
    declare("TaskName", WINDOWS_TASK_NAME),
    declare("TaskDescription", WINDOWS_TASK_DESCRIPTION),
    declare("MarkerName", WINDOWS_MARKER_NAME),
    "function Fail([string]$Message) { [Console]::Error.WriteLine($Message); exit 1 }",
    `$IsElevated = ${ELEVATION_PROBE}`,
    "if (-not $IsElevated) { Fail 'Run this from an elevated PowerShell (Run as administrator).' }",
    "$ProgramFilesRoot = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }",
    `$ProgramDir = Join-Path $ProgramFilesRoot ${quotePowerShell(PROGRAM_FOLDER)}`,
    "$StagingDir = $ProgramDir + '.new'",
    `$DataRoot = Join-Path $env:ProgramData ${quotePowerShell(DATA_FOLDER)}`,
    `$WorkDir = Join-Path $env:ProgramData ${quotePowerShell(WORK_FOLDER)}`,
    `$MarkerPath = Join-Path $DataRoot ${quotePowerShell(WINDOWS_MARKER_NAME)}`,
    `$TokenPath = Join-Path $DataRoot ${quotePowerShell(join("data", "owner-token"))}`,
    `$OwnerTokenCopy = Join-Path $OwnerAppData ${quotePowerShell(OWNER_TOKEN_COPY)}`,
    `$SidSystem = ${quotePowerShell(`*${SID_SYSTEM}`)}`,
    `$SidAdministrators = ${quotePowerShell(`*${SID_ADMINISTRATORS}`)}`,
  ];
}

const HELPERS = [
  "function Test-Link([string]$Path) { [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) }",
  "function Set-OnlyAccess([string]$Path, [string[]]$Rules) {",
  "  $arguments = @($Path, '/inheritance:r')",
  "  foreach ($rule in $Rules) { $arguments += '/grant:r'; $arguments += $rule }",
  "  & icacls.exe @arguments | Out-Null",
  "  if ($LASTEXITCODE -ne 0) { Fail \"icacls could not set the access rules on $Path\" }",
  "}",
  "function Copy-Tree([string]$From, [string]$To) {",
  "  & robocopy.exe $From $To /E /XJ /NFL /NDL /NJH /NJS /NP | Out-Null",
  "  if ($LASTEXITCODE -ge 8) { Fail \"Copying $From failed (robocopy exit status $LASTEXITCODE)\" }",
  "}",
  "function Test-AccountExists { [bool](Get-LocalUser | Where-Object { $_.Name -eq $Account }) }",
  "function Get-AccountSid { (Get-LocalUser | Where-Object { $_.Name -eq $Account }).SID.Value }",
  "function Get-OwnerSid {",
  "  try { (New-Object System.Security.Principal.NTAccount($Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value }",
  "  catch { Fail \"There is no user $Owner.\" }",
  "}",
  "function Stop-AnnexTask {",
  "  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue",
  "  if ($task) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }",
  "}",
];

function refuseForeignFiles(force: boolean): string[] {
  const foreignTask = [
    "$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue",
    "if ($existingTask -and $existingTask.Description -ne $TaskDescription) {",
    "  Fail \"A scheduled task called $TaskName exists and was not made by annex install. Rename it, or use --force.\"",
    "}",
  ];
  const foreignAccount = [
    "if (((Test-AccountExists) -or (Test-Path -LiteralPath $DataRoot)) -and -not (Test-Path -LiteralPath $MarkerPath)) {",
    "  Fail \"An $Account account or $DataRoot exists and was not made by annex install. Check it, then use --force to take it over.\"",
    "}",
  ];
  const foreignProgram = [
    "foreach ($dir in @($StagingDir, $ProgramDir)) {",
    "  if ((Test-Path -LiteralPath $dir) -and -not (Test-Path -LiteralPath (Join-Path $dir $MarkerName))) {",
    "    Fail \"$dir exists and was not made by annex install. Move it away first.\"",
    "  }",
    "}",
  ];
  return [...(force ? [] : [...foreignTask, ...foreignAccount]), ...foreignProgram];
}

function refuseUnsafeConfig(): string[] {
  return [
    "if (Test-Path -LiteralPath $Config) {",
    "  if ((Test-Link $Config) -or (Test-Path -LiteralPath $Config -PathType Container)) {",
    "    Fail \"Refusing the config $Config: it is a link or not a regular file. Pass the file itself with --config.\"",
    "  }",
    "}",
    "$ConfigFull = [IO.Path]::GetFullPath($Config)",
    "$WorkFull = [IO.Path]::GetFullPath($WorkDir).TrimEnd('\\') + '\\'",
    "if ($ConfigFull.StartsWith($WorkFull, [StringComparison]::OrdinalIgnoreCase)) {",
    "  Fail \"Refusing the config $Config: it is in $WorkDir, where the service can change it. Keep it outside that folder.\"",
    "}",
  ];
}

function makeAccount(): string[] {
  return [
    "Write-Host \"1/6 Making the $Account account (no interactive use, random password kept only by the scheduled task)\"",
    "$bytes = New-Object byte[] 32",
    "$generator = [Security.Cryptography.RandomNumberGenerator]::Create()",
    "$generator.GetBytes($bytes)",
    "$generator.Dispose()",
    "$Password = [Convert]::ToBase64String($bytes) + '-aA1'",
    "$SecurePassword = ConvertTo-SecureString $Password -AsPlainText -Force",
    "if (Test-AccountExists) {",
    "  Set-LocalUser -Name $Account -Password $SecurePassword",
    "  Enable-LocalUser -Name $Account",
    "} else {",
    "  New-LocalUser -Name $Account -Password $SecurePassword -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description 'Annex service' | Out-Null",
    "}",
    "$AccountSid = Get-AccountSid",
    "$HiddenList = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList'",
    "New-Item -Path $HiddenList -Force | Out-Null",
    "New-ItemProperty -Path $HiddenList -Name $Account -Value 0 -PropertyType DWord -Force | Out-Null",
    "New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot 'data') | Out-Null",
    "Set-OnlyAccess $DataRoot @(\"$SidSystem`:(OI)(CI)F\", \"$SidAdministrators`:(OI)(CI)F\", \"*$AccountSid`:(OI)(CI)M\")",
    "if (-not (Test-Path -LiteralPath $MarkerPath)) { Set-Content -LiteralPath $MarkerPath -Value " + quotePowerShell(WINDOWS_MARKER_TEXT) + " }",
  ];
}

function copyProgram(): string[] {
  return [
    "Write-Host \"2/6 Copying the built program to $ProgramDir\"",
    "if (Test-Path -LiteralPath $StagingDir) { Remove-Item -LiteralPath $StagingDir -Recurse -Force }",
    "$StagedCore = Join-Path $StagingDir 'packages\\core'",
    "New-Item -ItemType Directory -Force -Path $StagedCore, (Join-Path $StagingDir 'bin') | Out-Null",
    "Set-Content -LiteralPath (Join-Path $StagingDir $MarkerName) -Value ''",
    "Copy-Item -LiteralPath (Join-Path $Source 'package.json') -Destination $StagingDir",
    "Copy-Tree (Join-Path $Source 'node_modules') (Join-Path $StagingDir 'node_modules')",
    "Copy-Item -LiteralPath (Join-Path $Source 'packages\\core\\package.json') -Destination $StagedCore",
    "Copy-Tree (Join-Path $Source 'packages\\core\\dist') (Join-Path $StagedCore 'dist')",
    "if (Test-Path -LiteralPath (Join-Path $Source 'packages\\core\\node_modules')) { Copy-Tree (Join-Path $Source 'packages\\core\\node_modules') (Join-Path $StagedCore 'node_modules') }",
    "if (Test-Path -LiteralPath (Join-Path $Source 'apps\\web\\dist')) { Copy-Tree (Join-Path $Source 'apps\\web\\dist') (Join-Path $StagingDir 'apps\\web\\dist') }",
    "Copy-Item -LiteralPath $Node -Destination (Join-Path $StagingDir 'bin\\node.exe')",
    `Set-Content -LiteralPath (Join-Path $StagingDir ${quotePowerShell(RUN_SCRIPT_NAME)}) -Encoding ASCII -Value @'`,
    ...runScriptLines(),
    "'@",
    "Stop-AnnexTask",
    "if (Test-Path -LiteralPath $ProgramDir) { Remove-Item -LiteralPath $ProgramDir -Recurse -Force }",
    "Move-Item -LiteralPath $StagingDir -Destination $ProgramDir",
  ];
}

function runScriptLines(): string[] {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgramDir = $PSScriptRoot",
    `$DataRoot = Join-Path $env:ProgramData ${quotePowerShell(DATA_FOLDER)}`,
    `$WorkDir = Join-Path $env:ProgramData ${quotePowerShell(WORK_FOLDER)}`,
    `$env:AGENT_PLATFORM_CONFIG = Join-Path $DataRoot 'config.yaml'`,
    "$env:GIT_CONFIG_COUNT = '1'",
    "$env:GIT_CONFIG_KEY_0 = 'safe.directory'",
    "$env:GIT_CONFIG_VALUE_0 = $WorkDir.Replace('\\', '/') + '/*'",
    `$EnvFile = Join-Path $DataRoot ${quotePowerShell(ENV_FILE_NAME)}`,
    "if (Test-Path -LiteralPath $EnvFile) {",
    "  foreach ($line in Get-Content -LiteralPath $EnvFile) {",
    "    if ($line -match \"^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$\") { Set-Item -LiteralPath (\"Env:\" + $Matches[1]) -Value $Matches[2] }",
    "  }",
    "}",
    "$Node = Join-Path $ProgramDir 'bin\\node.exe'",
    "$Core = Join-Path $ProgramDir 'packages\\core\\dist\\main.js'",
    `$Process = Start-Process -FilePath $Node -ArgumentList ('"' + $Core + '"') -WorkingDirectory $DataRoot -NoNewWindow -Wait -PassThru -RedirectStandardOutput (Join-Path $DataRoot ${quotePowerShell(LOG_NAME)}) -RedirectStandardError (Join-Path $DataRoot ${quotePowerShell(ERROR_LOG_NAME)})`,
    "exit $Process.ExitCode",
  ];
  if (lines.some((line) => line.startsWith(`'@`) || line.includes(RUN_SCRIPT_END_MARKER))) throw new Error("The run script would end its own here-string");
  return lines;
}

function copyConfigAndKeys(): string[] {
  return [
    "Write-Host \"3/6 Config in $DataRoot\\config.yaml, provider keys in $DataRoot\\env\"",
    "if (Test-Path -LiteralPath $Config) {",
    "  Copy-Item -LiteralPath $Config -Destination (Join-Path $DataRoot 'config.yaml') -Force",
    "} else {",
    "  Write-Host \"No config at $Config, so the core keeps $DataRoot\\config.yaml if there is one, else starts with defaults.\"",
    "}",
    `$EnvFile = Join-Path $DataRoot ${quotePowerShell(ENV_FILE_NAME)}`,
    `if (-not (Test-Path -LiteralPath $EnvFile)) { Set-Content -LiteralPath $EnvFile -Value ${quotePowerShell(ENV_FILE_HEADER)} }`,
  ];
}

function makeSharedFolder(): string[] {
  return [
    "Write-Host \"4/6 Making the shared folder $WorkDir for you and the service\"",
    "$OwnerSid = Get-OwnerSid",
    "New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null",
    "Set-OnlyAccess $WorkDir @(\"$SidSystem`:(OI)(CI)F\", \"$SidAdministrators`:(OI)(CI)F\", \"*$AccountSid`:(OI)(CI)M\", \"*$OwnerSid`:(OI)(CI)M\")",
  ];
}

function startService(): string[] {
  const powershell = "(Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')";
  return [
    "Write-Host \"5/6 Starting the $TaskName scheduled task as $Account\"",
    `$RunScript = Join-Path $ProgramDir ${quotePowerShell(RUN_SCRIPT_NAME)}`,
    `$Action = New-ScheduledTaskAction -Execute ${powershell} -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $RunScript + '"') -WorkingDirectory $DataRoot`,
    "$Trigger = New-ScheduledTaskTrigger -AtStartup",
    `$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount ${RESTART_COUNT} -RestartInterval (New-TimeSpan -Minutes ${RESTART_INTERVAL_MINUTES}) -ExecutionTimeLimit ([TimeSpan]::Zero)`,
    "Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -User ($env:COMPUTERNAME + '\\' + $Account) -Password $Password -RunLevel Limited -Description $TaskDescription -Force | Out-Null",
    "$Password = $null; $SecurePassword = $null",
    "Start-ScheduledTask -TaskName $TaskName",
  ];
}

function handOverToken(): string[] {
  return [
    "Write-Host \"6/6 Giving $Owner a copy of the owner token\"",
    "$waited = 0",
    `while (-not (Test-Path -LiteralPath $TokenPath) -and $waited -lt ${TOKEN_WAIT_SECONDS}) { Start-Sleep -Seconds 1; $waited++ }`,
    "$info = Get-ScheduledTaskInfo -TaskName $TaskName",
    "if (-not (Test-Path -LiteralPath $TokenPath)) {",
    "  Write-Host \"There is no owner token at $TokenPath (task result $($info.LastTaskResult), see $DataRoot\\annex-error.log): if your config turns auth off or moves dataDir that is expected; otherwise the service did not start.\"",
    "  exit 0",
    "}",
    "if (Test-Link $TokenPath) { Fail \"Refusing to copy $TokenPath: it is a link.\" }",
    "$CopyDir = Split-Path -Parent $OwnerTokenCopy",
    "New-Item -ItemType Directory -Force -Path $CopyDir | Out-Null",
    "Copy-Item -LiteralPath $TokenPath -Destination $OwnerTokenCopy -Force",
    "Set-OnlyAccess $OwnerTokenCopy @(\"*$OwnerSid`:F\", \"$SidSystem`:F\", \"$SidAdministrators`:F\")",
    "Write-Host \"Done. The core runs as $Account, and annex on this machine finds the token in $OwnerTokenCopy. Logs: $DataRoot\\annex.log and annex-error.log\"",
  ];
}

export function buildWindowsInstallScript(host: ServiceHost, options: SystemInstallOptions): string {
  const owner = windowsServiceOwner(host);
  const source = sourceRoot(host);
  const config = chooseWindowsConfig(host, options.config);
  refuseUnsafeText("config path", config);
  return [
    ...scriptHeader(host, owner),
    declare("Source", source),
    declare("Config", config),
    declare("Node", normalize(host.nodePath)),
    ...HELPERS,
    "if (-not (Test-Path -LiteralPath (Join-Path $Source 'packages\\core\\dist\\main.js'))) { Fail \"The core is not built: run npm run build in $Source first.\" }",
    "if (-not (Test-Path -LiteralPath $Node)) { Fail \"Node is not at $Node.\" }",
    ...refuseUnsafeConfig(),
    ...refuseForeignFiles(options.force),
    ...makeAccount(),
    ...copyProgram(),
    ...copyConfigAndKeys(),
    ...makeSharedFolder(),
    ...startService(),
    ...handOverToken(),
    "",
  ].join("\r\n");
}

function refusePurgeOfForeignAccount(): string[] {
  return [
    "if (((Test-AccountExists) -or (Test-Path -LiteralPath $DataRoot)) -and -not (Test-Path -LiteralPath $MarkerPath)) {",
    "  Fail \"The $Account account or $DataRoot was not made by annex install (there is no $MarkerPath), so --purge leaves them. Nothing was changed.\"",
    "}",
  ];
}

function purgeAccount(): string[] {
  return [
    "Write-Host \"Removing the $Account account and $DataRoot\"",
    "if (Test-AccountExists) {",
    "  $PurgeSid = Get-AccountSid",
    "  Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $PurgeSid } | Remove-CimInstance",
    "  Remove-LocalUser -Name $Account",
    "}",
    "Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList' -Name $Account -ErrorAction SilentlyContinue",
    "if (Test-Path -LiteralPath $DataRoot) { Remove-Item -LiteralPath $DataRoot -Recurse -Force }",
    "Write-Host \"Kept $WorkDir: it holds your work. Access entries for the removed account stay on it as an unknown SID.\"",
  ];
}

function keepAccount(): string[] {
  return [
    "if (Test-AccountExists) { Disable-LocalUser -Name $Account }",
    "Write-Host \"Kept the $Account account (disabled), its data in $DataRoot and $WorkDir. Use --purge to remove all but the shared folder.\"",
  ];
}

function removeProgram(): string[] {
  return [
    "foreach ($dir in @($StagingDir, $ProgramDir)) {",
    "  if (Test-Path -LiteralPath (Join-Path $dir $MarkerName)) { Remove-Item -LiteralPath $dir -Recurse -Force }",
    "  elseif (Test-Path -LiteralPath $dir) { Write-Host \"Left $dir: annex install did not make it.\" }",
    "}",
  ];
}

export function buildWindowsUninstallScript(host: ServiceHost, options: SystemUninstallOptions): string {
  return [
    ...scriptHeader(host, windowsServiceOwner(host)),
    ...HELPERS,
    "$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue",
    "if ($existingTask -and $existingTask.Description -ne $TaskDescription) {",
    "  Fail \"The scheduled task $TaskName was not made by annex install, so it was left alone.\"",
    "}",
    ...(options.purge ? refusePurgeOfForeignAccount() : []),
    "Write-Host \"Stopping and removing the $TaskName scheduled task and $ProgramDir\"",
    "if ($existingTask) {",
    "  Stop-AnnexTask",
    "  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false",
    "}",
    ...removeProgram(),
    "if (Test-Path -LiteralPath $OwnerTokenCopy) { Remove-Item -LiteralPath $OwnerTokenCopy -Force }",
    ...(options.purge ? purgeAccount() : keepAccount()),
    "",
  ].join("\r\n");
}

export function needsAdministratorMessage(command: string): string {
  return [
    `annex ${command} --system changes the system, so it needs an elevated PowerShell (Run as administrator). Run:`,
    `  annex ${command} --system`,
    "or save the script, check it, and run it elevated:",
    `  annex ${command} --system --print > annex-${command}.ps1`,
    `  powershell -ExecutionPolicy Bypass -File annex-${command}.ps1`,
  ].join("\n");
}

export function powershellPath(host: ServiceHost): string {
  return join(host.env.SystemRoot?.trim() || DEFAULT_SYSTEM_ROOT, ...POWERSHELL_UNDER_SYSTEM_ROOT);
}

export const encodeCommand = (script: string): string => Buffer.from(script, "utf16le").toString("base64");

async function isElevated(host: ServiceHost): Promise<boolean> {
  const result = await host.run(powershellPath(host), [...POWERSHELL_ARGUMENTS, "-Command", ELEVATION_PROBE]);
  return result.status === 0 && result.output.trim() === "True";
}

async function runScript(host: ServiceHost, command: string, script: string): Promise<string[]> {
  const encoded = encodeCommand(script);
  if (encoded.length > ENCODED_COMMAND_LIMIT) throw new RequestError(`The ${command} script is too long to pass to PowerShell (${encoded.length} characters). Use --print and run the saved script.`);
  const result = await host.run(powershellPath(host), [...POWERSHELL_ARGUMENTS, "-EncodedCommand", encoded]);
  if (result.status !== 0) throw new RequestError(`annex ${command} --system failed with exit status ${result.status}${result.output ? `:\n${result.output}` : ""}`);
  return result.output ? [result.output] : [];
}

export async function installWindowsService(host: ServiceHost, options: SystemInstallOptions): Promise<string[]> {
  const script = buildWindowsInstallScript(host, options);
  if (options.print) return [script];
  if (!(await isElevated(host))) throw new RequestError(needsAdministratorMessage("install"));
  if (!existsSync(host.corePath)) throw new RequestError(`The core is not built: ${host.corePath} is missing. Run "npm run build" first.`);
  const explicitConfig = options.config === undefined ? undefined : chooseWindowsConfig(host, options.config);
  if (explicitConfig !== undefined && !existsSync(explicitConfig)) throw new UsageError(`The config file ${explicitConfig} does not exist`);
  return runScript(host, "install", script);
}

export async function uninstallWindowsService(host: ServiceHost, options: SystemUninstallOptions): Promise<string[]> {
  const script = buildWindowsUninstallScript(host, options);
  if (options.print) return [script];
  if (!(await isElevated(host))) throw new RequestError(needsAdministratorMessage("uninstall"));
  return runScript(host, "uninstall", script);
}
