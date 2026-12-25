import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { gzipSync } from "node:zlib";
import { RequestError, UsageError } from "./errors.js";
import { LIBRARY_FOLDERS, PACKAGE_FOLDERS, refuseControlCharacters, type ServiceHost } from "./install.js";
import type { SystemInstallOptions, SystemUninstallOptions } from "./system-service.js";
import { OWNER_TOKEN_FILE, WINDOWS_OWNER_COPIES_FOLDER, WINDOWS_SERVICE_FOLDER } from "./token.js";

const { dirname, join, normalize, resolve } = win32;

export const WINDOWS_ACCOUNT = "annex";
export const WINDOWS_TASK_NAME = "Annex";
export const WINDOWS_TASK_DESCRIPTION = "Annex job runner, own account";
export const WINDOWS_MARKER_NAME = ".annex-install";
export const WINDOWS_MARKER_TEXT = "Made by annex install. While this file is here, annex uninstall --system --purge removes the annex account and the data folder.";
const TASK_PATH = "\\";
const PROGRAM_FOLDER = "Annex";
const WORK_FOLDER = "annex-work";
const DATA_SUBFOLDER = "data";
const LOG_SUBFOLDER = "logs";
const CONFIG_NAME = "config.yaml";
const ENV_FILE_NAME = "env";
const RUN_SCRIPT_NAME = "run.ps1";
const LOG_NAME = "annex.log";
const ERROR_LOG_NAME = "annex-error.log";
const RUN_LOG_NAME = "run.log";
const ROTATED_SUFFIX = ".1";
const DEFAULT_SYSTEM_ROOT = "C:\\Windows";
const POWERSHELL_UNDER_SYSTEM_ROOT = ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"];
const POWERSHELL_UNDER_SYSTEM_FOLDER = "WindowsPowerShell\\v1.0\\powershell.exe";
const SID_SYSTEM = "S-1-5-18";
const SID_ADMINISTRATORS = "S-1-5-32-544";
const SID_TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const ACCOUNT_DESCRIPTION = "Annex service";
const SENTINEL_NAME = ".annex-keep";
const GENERIC_WRITE_AND_ALL = "0x50000000";
const GENERIC_ALL = "0x10000000";
const TOKEN_WAIT_SECONDS = 30;
const PROCESS_STOP_SECONDS = 30;
const PROFILE_UNLOAD_SECONDS = 30;
const RESTART_COUNT = 999;
const RESTART_INTERVAL_MINUTES = 1;
const FIRST_RESTART_DELAY_SECONDS = 5;
const LONGEST_RESTART_DELAY_SECONDS = 60;
const HEALTHY_RUN_SECONDS = 60;
const RANDOM_PASSWORD_BYTES = 32;
const TOKEN_SHAPE = "^[A-Za-z0-9_-]{16,512}$";
const ENV_FILE_HEADER = "# One NAME='value' per line, in single quotes, with no export. Provider API keys go here.";
const ENV_NAMES_RUN_SCRIPT_OWNS = "^(AGENT_PLATFORM_CONFIG|NODE_OPTIONS|GIT_CONFIG_.*)$";
const USER_NAME_FORBIDDEN = /["/\\[\]:;|=,+*?<>@%]/;
const LINE_BREAKS_AND_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const POWERSHELL_QUOTES = /['\u2018\u2019\u201a\u201b]/g;
const HERE_STRING_END = "'@";
const ELEVATION_PROBE = "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)";
const POWERSHELL_ARGUMENTS = ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass"];
const COMMAND_LIMIT = 32000;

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
  if (chosen === undefined) return join(sourceRoot(host), CONFIG_NAME);
  const base = requested !== undefined ? host.cwd : join(sourceRoot(host), "packages", "core");
  return resolve(base, chosen);
}

const declare = (name: string, value: string) => `$${name} = ${quotePowerShell(value)}`;
const fileSystemRights = (rights: string) => `[int][Security.AccessControl.FileSystemRights]${quotePowerShell(rights)}`;

function scriptHeader(owner: string): string[] {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Set-StrictMode -Version 2",
    "function Fail([string]$Message) { [Console]::Error.WriteLine($Message); exit 1 }",
    "if ($PSVersionTable.PSEdition -ne 'Desktop') { Fail 'Run this in Windows PowerShell 5.1 (powershell.exe), not in PowerShell 7 (pwsh).' }",
    "if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { Fail 'Run this in 64-bit Windows PowerShell.' }",
    `$IsElevated = ${ELEVATION_PROBE}`,
    "if (-not $IsElevated) { Fail 'Run this from an elevated PowerShell (Run as administrator).' }",
    declare("Owner", owner),
    declare("Account", WINDOWS_ACCOUNT),
    declare("TaskName", WINDOWS_TASK_NAME),
    declare("TaskPath", TASK_PATH),
    declare("TaskDescription", WINDOWS_TASK_DESCRIPTION),
    declare("MarkerName", WINDOWS_MARKER_NAME),
    `$ProgramDir = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) ${quotePowerShell(PROGRAM_FOLDER)}`,
    "$StagingDir = $ProgramDir + '.new'",
    `$RunScript = Join-Path $ProgramDir ${quotePowerShell(RUN_SCRIPT_NAME)}`,
    "$ProgramData = [Environment]::GetFolderPath('CommonApplicationData')",
    `$DataRoot = Join-Path $ProgramData ${quotePowerShell(WINDOWS_SERVICE_FOLDER)}`,
    `$DataDir = Join-Path $DataRoot ${quotePowerShell(DATA_SUBFOLDER)}`,
    `$LogDir = Join-Path $DataRoot ${quotePowerShell(LOG_SUBFOLDER)}`,
    `$CopiesDir = Join-Path $DataRoot ${quotePowerShell(WINDOWS_OWNER_COPIES_FOLDER)}`,
    "$OwnerCopyDir = Join-Path $CopiesDir $Owner",
    `$OwnerTokenCopy = Join-Path $OwnerCopyDir ${quotePowerShell(OWNER_TOKEN_FILE)}`,
    `$WorkDir = Join-Path $ProgramData ${quotePowerShell(WORK_FOLDER)}`,
    "$MarkerPath = Join-Path $DataRoot $MarkerName",
    `$TokenPath = Join-Path $DataDir ${quotePowerShell(OWNER_TOKEN_FILE)}`,
    `$ConfigCopy = Join-Path $DataRoot ${quotePowerShell(CONFIG_NAME)}`,
    `$EnvFile = Join-Path $DataRoot ${quotePowerShell(ENV_FILE_NAME)}`,
    declare("SystemSid", SID_SYSTEM),
    declare("AdministratorsSid", SID_ADMINISTRATORS),
    declare("TrustedInstallerSid", SID_TRUSTED_INSTALLER),
    declare("AccountDescription", ACCOUNT_DESCRIPTION),
    declare("SentinelName", SENTINEL_NAME),
    "$TrustedOwners = @($SystemSid, $AdministratorsSid)",
    `$WriteRights = ${GENERIC_WRITE_AND_ALL} -bor ${fileSystemRights("WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership")}`,
    `$FolderControlRights = ${GENERIC_ALL} -bor ${fileSystemRights("Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership")}`,
    `$PathControlRights = ${GENERIC_ALL} -bor ${fileSystemRights("Delete, ChangePermissions, TakeOwnership")}`,
    `$DeleteChildRights = ${GENERIC_ALL} -bor ${fileSystemRights("DeleteSubdirectoriesAndFiles")}`,
    `$FileWriteRights = ${GENERIC_WRITE_AND_ALL} -bor ${fileSystemRights("WriteData, AppendData")}`,
    "$InheritOnly = [int][Security.AccessControl.PropagationFlags]::InheritOnly",
    "$ReparsePoint = [int][IO.FileAttributes]::ReparsePoint",
    "$Allow = [Security.AccessControl.AccessControlType]::Allow",
  ];
}

const CHECK_HELPERS = [
  "function Get-ItemOrNull([string]$Path) { Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue }",
  "function Test-Present([string]$Path) { $null -ne (Get-ItemOrNull $Path) }",
  "function Test-ReparsePoint($Item) { ([int]$Item.Attributes -band $ReparsePoint) -ne 0 }",
  "function Get-OwnerSidOf($Item) { $Item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier]).Value }",
  "function Get-AccessRules([string]$Path) { (Get-Item -LiteralPath $Path -Force).GetAccessControl([Security.AccessControl.AccessControlSections]::Access).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) }",
  "function Test-AppliesToFolder($Rule) { ([int]$Rule.PropagationFlags -band $InheritOnly) -eq 0 }",
  "function Assert-AdminOwned([string]$Path) {",
  "  $item = Get-ItemOrNull $Path",
  "  if ($null -eq $item) { Fail \"Refusing $Path, it is missing or cannot be read.\" }",
  "  if (Test-ReparsePoint $item) { Fail \"Refusing $Path, it is a link (reparse point). Remove the link and run this again.\" }",
  "  $ownerSid = Get-OwnerSidOf $item",
  "  if ($TrustedOwners -notcontains $ownerSid) { Fail \"Refusing $Path, its owner is $ownerSid and not Administrators or SYSTEM, so another account made it or took it over. Check it and move it away; --force does not skip this.\" }",
  "}",
  "function Assert-OnlyWriters([string]$Path, [string[]]$Writers) {",
  "  foreach ($rule in (Get-AccessRules $Path)) {",
  "    if ($rule.AccessControlType -ne $Allow) { continue }",
  "    $sid = $rule.IdentityReference.Value",
  "    if ($TrustedOwners -contains $sid) { continue }",
  "    $rights = [int]$rule.FileSystemRights",
  "    if ((Test-AppliesToFolder $rule) -and (($rights -band $FolderControlRights) -ne 0)) { Fail \"Refusing $Path, $sid can rename it or change who may use it. Check it and move it away; --force does not skip this.\" }",
  "    if (($Writers -notcontains $sid) -and (($rights -band $WriteRights) -ne 0)) { Fail \"Refusing $Path, $sid can write in it. Check it and move it away; --force does not skip this.\" }",
  "  }",
  "}",
  "function Test-Grants([string]$Path, [string]$Sid, [string]$Right) {",
  "  $wanted = [int][Security.AccessControl.FileSystemRights]$Right",
  "  foreach ($rule in (Get-AccessRules $Path)) {",
  "    if (($rule.AccessControlType -eq $Allow) -and ($rule.IdentityReference.Value -eq $Sid) -and (Test-AppliesToFolder $rule) -and (([int]$rule.FileSystemRights -band $wanted) -eq $wanted)) { return $true }",
  "  }",
  "  return $false",
  "}",
  "function Assert-NoLinksUnder([string]$Root, [string[]]$Skip, [bool]$AdminOwnedOnly) {",
  "  $pending = New-Object -TypeName 'System.Collections.Generic.Stack[System.IO.DirectoryInfo]'",
  "  $pending.Push((Get-Item -LiteralPath $Root -Force))",
  "  while ($pending.Count -gt 0) {",
  "    foreach ($child in $pending.Pop().GetFileSystemInfos()) {",
  "      if ($Skip -contains $child.FullName) { continue }",
  "      if (Test-ReparsePoint $child) { Fail \"Refusing $Root, it holds a link (reparse point) at $($child.FullName). Remove the link and run this again.\" }",
  "      if ($AdminOwnedOnly -and ($TrustedOwners -notcontains (Get-OwnerSidOf $child))) { Fail \"Refusing $Root, $($child.FullName) belongs to another account. Check it and move it away.\" }",
  "      if ($child -is [IO.DirectoryInfo]) { $pending.Push($child) }",
  "    }",
  "  }",
  "}",
  "function Assert-SafeDataRoot {",
  "  Assert-AdminOwned $DataRoot",
  "  Assert-OnlyWriters $DataRoot @()",
  "  Assert-NoLinksUnder $DataRoot @($DataDir, $LogDir) $true",
  "  foreach ($dir in @($DataDir, $LogDir)) {",
  "    if (Test-Present $dir) { Assert-AdminOwned $dir; Assert-OnlyWriters $dir @($AccountSid) }",
  "  }",
  "  foreach ($dir in @($CopiesDir, $OwnerCopyDir)) {",
  "    if (Test-Present $dir) { Assert-OnlyWriters $dir @() }",
  "  }",
  "}",
  "function Remove-Tree([string]$Path) {",
  "  Assert-AdminOwned $Path",
  "  Assert-NoLinksUnder $Path @() $false",
  "  & cmd.exe /d /c rd /s /q $Path",
  "  if (Test-Present $Path) { Fail \"Could not remove $Path (rd exit status $LASTEXITCODE). Close what is using it and run this again.\" }",
  "}",
  "function Remove-CompileFolder([string]$Path) {",
  "  Assert-AdminOwned $Path",
  "  Assert-NoLinksUnder $Path @() $false",
  "  $maxAttempts = 5",
  "  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {",
  "    & cmd.exe /d /c rd /s /q $Path",
  "    if (-not (Test-Present $Path)) { return }",
  "    Start-Sleep -Seconds 1",
  "  }",
  "  Write-Warning \"Could not remove $Path, which only holds the compiled account rights helper. Delete it once nothing is using it.\"",
  "}",
  "function Get-AccountSidOrNull {",
  "  $user = @(Get-LocalUser | Where-Object { $_.Name -eq $Account })",
  "  if ($user.Count -eq 0) { return $null }",
  "  return $user[0].SID.Value",
  "}",
  "function Get-AccountDescription { (Get-LocalUser -SID $AccountSid).Description }",
  "function Test-ServiceProcess($Process) {",
  "  foreach ($dir in @($ProgramDir, $StagingDir)) {",
  "    $prefix = $dir.TrimEnd('\\') + '\\'",
  "    if ($Process.ExecutablePath -and $Process.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }",
  "  }",
  "  if ($null -eq $AccountSid) { return $false }",
  "  $owner = Invoke-CimMethod -InputObject $Process -MethodName GetOwnerSid -ErrorAction SilentlyContinue",
  "  return ($null -ne $owner) -and ($owner.ReturnValue -eq 0) -and ($owner.Sid -eq $AccountSid)",
  "}",
  "function Get-ServiceProcessIds {",
  "  $byProcess = @(Get-CimInstance -ClassName Win32_Process | Where-Object { Test-ServiceProcess $_ } | ForEach-Object { [int]$_.ProcessId })",
  "  $byName = @()",
  "  if ($null -ne $AccountSid) {",
  "    $accountName = [Environment]::MachineName + '\\' + $Account",
  "    $byName = @(Get-Process -IncludeUserName | Where-Object { $_.UserName -eq $accountName } | ForEach-Object { [int]$_.Id })",
  "  }",
  "  return @(@($byProcess) + @($byName) | Sort-Object -Unique)",
  "}",
  "function Stop-AnnexService {",
  "  if ($null -ne (Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue)) { Stop-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath }",
  `  for ($round = 0; $round -lt ${PROCESS_STOP_SECONDS}; $round++) {`,
  "    $left = @(Get-ServiceProcessIds)",
  "    if ($left.Count -eq 0) { return }",
  "    foreach ($id in $left) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }",
  "    Start-Sleep -Seconds 1",
  "  }",
  `  Fail "Processes of the $Account account or under $ProgramDir are still running after ${PROCESS_STOP_SECONDS} seconds. Stop them and run this again."`,
  "}",
];

const SECURITY_HELPERS = [
  "function New-Rule([string]$Sid, [string]$Rights, [string]$Inheritance, [string]$Propagation) {",
  "  $identity = New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $Sid",
  "  New-Object -TypeName Security.AccessControl.FileSystemAccessRule -ArgumentList @($identity, [Security.AccessControl.FileSystemRights]$Rights, [Security.AccessControl.InheritanceFlags]$Inheritance, [Security.AccessControl.PropagationFlags]$Propagation, $Allow)",
  "}",
  "function Get-AdminRules { @((New-Rule $SystemSid 'FullControl' 'ContainerInherit, ObjectInherit' 'None'), (New-Rule $AdministratorsSid 'FullControl' 'ContainerInherit, ObjectInherit' 'None')) }",
  "function New-FolderSecurity([object[]]$Rules) {",
  "  $security = New-Object -TypeName Security.AccessControl.DirectorySecurity",
  "  $security.SetOwner((New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AdministratorsSid))",
  "  $security.SetAccessRuleProtection($true, $false)",
  "  foreach ($rule in $Rules) { $security.AddAccessRule($rule) }",
  "  return $security",
  "}",
];

const MAKE_HELPERS = [
  "function Get-ReaderRules([string]$Sid) { @(New-Rule $Sid 'ReadAndExecute' 'ContainerInherit, ObjectInherit' 'None') }",
  "function Get-WriterRules([string]$Sid) { @((New-Rule $Sid 'ReadAndExecute, Write' 'None' 'None'), (New-Rule $Sid 'Modify' 'ContainerInherit, ObjectInherit' 'InheritOnly')) }",
  "function Set-AdminOwner([string]$Path) {",
  "  $item = Get-Item -LiteralPath $Path -Force",
  "  if (Test-ReparsePoint $item) { Fail \"Refusing $Path, it is a link (reparse point).\" }",
  "  $security = $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner)",
  "  $security.SetOwner((New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AdministratorsSid))",
  "  $item.SetAccessControl($security)",
  "}",
  "function Use-LockedFolder([string]$Path, [object[]]$Rules, [string[]]$Writers) {",
  "  $isNew = -not (Test-Present $Path)",
  "  if ($isNew) { [void][IO.Directory]::CreateDirectory($Path, (New-FolderSecurity $Rules)) }",
  "  Assert-AdminOwned $Path",
  "  Assert-OnlyWriters $Path $Writers",
  "  if ($isNew -and (@(Get-ChildItem -LiteralPath $Path -Force).Count -ne 0)) { Fail \"Refusing $Path, something else put files in it while install was running.\" }",
  "}",
  "function New-RandomSecret {",
  `  $bytes = New-Object -TypeName byte[] -ArgumentList ${RANDOM_PASSWORD_BYTES}`,
  "  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()",
  "  $generator.GetBytes($bytes)",
  "  $generator.Dispose()",
  "  return [Convert]::ToBase64String($bytes) + '-aA1'",
  "}",
  "function Get-OwnerSid {",
  "  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
  "  $shortName = $identity.Name.Substring($identity.Name.LastIndexOf([char]92) + 1)",
  "  if ($shortName -ne $Owner) { Fail \"USERNAME says $Owner, but this runs as $($identity.Name). Run it from your own account with USERNAME unchanged.\" }",
  "  return $identity.User.Value",
  "}",
  "function Assert-Sentinel([string]$Path) {",
  "  Assert-AdminOwned $Path",
  "  if (-not ((Get-ItemOrNull $Path) -is [IO.FileInfo])) { Fail \"Refusing $Path, it is not the file install makes. Move it away and run this again.\" }",
  "  Assert-OnlyWriters $Path @()",
  "}",
  "function New-Sentinel([string]$Folder, [string[]]$Readers) {",
  "  $path = Join-Path $Folder $SentinelName",
  "  if (Test-Present $path) { Assert-Sentinel $path; return }",
  "  $security = New-Object -TypeName Security.AccessControl.FileSecurity",
  "  $security.SetOwner((New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AdministratorsSid))",
  "  $security.SetAccessRuleProtection($true, $false)",
  "  foreach ($sid in @($SystemSid, $AdministratorsSid)) { $security.AddAccessRule((New-Rule $sid 'FullControl' 'None' 'None')) }",
  "  foreach ($sid in $Readers) { $security.AddAccessRule((New-Rule $sid 'ReadAndExecute' 'None' 'None')) }",
  "  $staged = Join-Path $DataRoot ($SentinelName + '-' + [Guid]::NewGuid().ToString('N'))",
  "  $stream = [IO.File]::Create($staged, 1, [IO.FileOptions]::None, $security)",
  "  $stream.Dispose()",
  "  try { [IO.File]::Move($staged, $path) }",
  "  catch {",
  "    Remove-Item -LiteralPath $staged -Force",
  "    Fail \"Refusing $path, something made it while install was running. $($_.Exception.Message)\"",
  "  }",
  "  Assert-Sentinel $path",
  "  Assert-AdminOwned $Folder",
  "}",
  "function Assert-NotAdministrator {",
  "  try { $members = @(Get-LocalGroupMember -SID $AdministratorsSid) }",
  "  catch { Fail \"Could not list the Administrators group to check that $Account is not in it. $($_.Exception.Message)\" }",
  "  if (@($members | Where-Object { $_.SID.Value -eq $AccountSid }).Count -ne 0) { Fail \"The $Account account is in Administrators. Take it out of that group first, because the service must not run as an administrator.\" }",
  "}",
  "function Assert-SafeWorkDir {",
  "  Assert-AdminOwned $WorkDir",
  "  if (($null -eq $AccountSid) -or -not (Test-Grants $WorkDir $AccountSid 'Write') -or -not (Test-Grants $WorkDir $OwnerSid 'Write')) {",
  "    Fail \"$WorkDir exists but was not made for $Owner and the current $Account account. Move it away (your work stays in it), run install again, then move your work into the new one.\"",
  "  }",
  "  Assert-OnlyWriters $WorkDir @($AccountSid, $OwnerSid)",
  "}",
  "function Assert-SafeProgramDir([string]$Dir) {",
  "  if (-not (Test-Present $Dir)) { return }",
  "  Assert-AdminOwned $Dir",
  "  if (-not (Test-Present (Join-Path $Dir $MarkerName))) { Fail \"$Dir exists and was not made by annex install. Move it away first.\" }",
  "  Assert-NoLinksUnder $Dir @() $false",
  "}",
  "function Get-OtherHolder($Item, [int]$Rights) {",
  "  foreach ($rule in $Item.GetAccessControl([Security.AccessControl.AccessControlSections]::Access).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {",
  "    if (($rule.AccessControlType -eq $Allow) -and (Test-AppliesToFolder $rule) -and ($PathTrusted -notcontains $rule.IdentityReference.Value) -and (([int]$rule.FileSystemRights -band $Rights) -ne 0)) { return $rule.IdentityReference.Value }",
  "  }",
  "  return $null",
  "}",
  "function Resolve-SafePath([string]$Path, [string]$What) {",
  "  $advice = 'Keep it in your profile, not in a folder at the root of a drive or in annex-work.'",
  "  $full = [IO.Path]::GetFullPath($Path)",
  "  if ($full -notmatch '^[A-Za-z]:\\\\[^\\\\]') { Fail \"Refusing $What $Path, give a full path on a local drive, such as C:\\Users\\you\\annex.\" }",
  "  $current = New-Object -TypeName IO.DirectoryInfo -ArgumentList ($full.Substring(0, 3))",
  "  $parts = @($full.Substring(3).Split([char]92) | Where-Object { $_ -ne '' })",
  "  $found = $null",
  "  for ($index = 0; $index -lt $parts.Count; $index++) {",
  "    $entries = @($current.GetFileSystemInfos($parts[$index]))",
  "    if ($entries.Count -ne 1) { return $null }",
  "    $found = $entries[0]",
  "    if (Test-ReparsePoint $found) { Fail \"Refusing $What $Path, $($found.FullName) is a link (reparse point). Pass the real path.\" }",
  "    $deleter = Get-OtherHolder $current $DeleteChildRights",
  "    if ($null -ne $deleter) { Fail \"Refusing $What $Path, $deleter can delete or rename what is in $($current.FullName). $advice\" }",
  "    $partOwner = Get-OwnerSidOf $found",
  "    if ($PathTrusted -notcontains $partOwner) { Fail \"Refusing $What $Path, $($found.FullName) belongs to $partOwner, who can change its access list. $advice\" }",
  "    $controller = Get-OtherHolder $found $PathControlRights",
  "    if ($null -ne $controller) { Fail \"Refusing $What $Path, $controller can delete, rename or take over $($found.FullName). $advice\" }",
  "    if ($index -lt ($parts.Count - 1)) {",
  "      if (-not ($found -is [IO.DirectoryInfo])) { return $null }",
  "      $current = $found",
  "    }",
  "  }",
  "  foreach ($guarded in @($WorkDir, $DataRoot)) {",
  "    if (($null -ne $found) -and ($found.FullName + '\\').StartsWith($guarded.TrimEnd('\\') + '\\', [StringComparison]::OrdinalIgnoreCase)) { Fail \"Refusing $What $Path, it is in $guarded, where the service can change it or install writes. $advice\" }",
  "  }",
  "  return $found",
  "}",
  "function Resolve-ConfigSource {",
  "  $found = Resolve-SafePath $Config 'the config'",
  "  if ($null -eq $found) { return $null }",
  "  if (-not ($found -is [IO.FileInfo])) { Fail \"Refusing the config $Config, it is not a regular file. Pass the file itself with --config.\" }",
  "  $writer = Get-OtherHolder $found $FileWriteRights",
  "  if ($null -ne $writer) { Fail \"Refusing the config $Config, $writer can change it. Keep it in your profile, not in a folder at the root of a drive or in annex-work.\" }",
  "  return $found.FullName",
  "}",
  "function Assert-SafeSource {",
  "  $found = Resolve-SafePath $Source 'the source'",
  "  if (($null -eq $found) -or -not ($found -is [IO.DirectoryInfo])) { Fail \"The source $Source is not a folder.\" }",
  "}",
  "function Copy-ConfigFile {",
  "  $stream = [IO.File]::Open($ConfigSource, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)",
  "  try {",
  "    $fileOwner = $stream.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value",
  "    $buffer = New-Object -TypeName IO.MemoryStream",
  "    $stream.CopyTo($buffer)",
  "  } finally { $stream.Dispose() }",
  "  if ((@($OwnerSid) + $TrustedOwners) -notcontains $fileOwner) { Fail \"Refusing the config $ConfigSource, its owner is $fileOwner and not $Owner or Administrators.\" }",
  "  [IO.File]::WriteAllBytes($ConfigCopy, $buffer.ToArray())",
  "  Set-AdminOwner $ConfigCopy",
  "}",
  "function Read-ServiceToken {",
  "  if (Test-ReparsePoint (Get-Item -LiteralPath $TokenPath -Force)) { Fail \"Refusing $TokenPath, it is a link (reparse point).\" }",
  "  $stream = [IO.File]::Open($TokenPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)",
  "  try {",
  "    $fileOwner = $stream.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value",
  "    $reader = New-Object -TypeName IO.StreamReader -ArgumentList $stream",
  "    $text = $reader.ReadToEnd().Trim()",
  "  } finally { $stream.Dispose() }",
  "  if ($fileOwner -ne $AccountSid) { Fail \"Refusing $TokenPath, its owner is $fileOwner and not the $Account account.\" }",
  `  if ($text -notmatch ${quotePowerShell(TOKEN_SHAPE)}) { Fail "Refusing $TokenPath, it does not hold a token." }`,
  "  return $text",
  "}",
];

function refuseForeignTask(): string[] {
  return [
    "if ($existingTask -and ($existingTask.Description -ne $TaskDescription)) {",
    "  Fail \"A scheduled task called $TaskName exists and was not made by annex install. Rename it, or use --force.\"",
    "}",
  ];
}

function refuseForeignAccount(): string[] {
  return [
    "if ((($null -ne $AccountSid) -or (Test-Present $DataRoot)) -and -not $TrustedInstall) {",
    "  Fail \"An $Account account or $DataRoot exists and was not made by annex install. Check it, then use --force to take it over.\"",
    "}",
  ];
}

function checkBeforeInstall(force: boolean): string[] {
  return [
    "$AccountSid = Get-AccountSidOrNull",
    "$OwnerSid = Get-OwnerSid",
    "$PathTrusted = @($OwnerSid, $TrustedInstallerSid) + $TrustedOwners",
    "$existingTask = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue",
    "$TrustedInstall = $false",
    "if (Test-Present $DataRoot) {",
    "  Assert-SafeDataRoot",
    "  $TrustedInstall = Test-Present $MarkerPath",
    "}",
    ...(force ? [] : [...refuseForeignTask(), ...refuseForeignAccount()]),
    "if ($null -ne $AccountSid) { Assert-NotAdministrator }",
    "if ((Test-Present $DataRoot) -and ($null -eq $AccountSid)) { Fail \"$DataRoot is from an earlier install whose $Account account is gone. Run annex uninstall --system --purge, or move it away, then install again.\" }",
    "if ((Test-Present $DataRoot) -and -not (Test-Grants $DataRoot $AccountSid 'ReadAndExecute')) { Fail \"$DataRoot was made for another $Account account. Run annex uninstall --system --purge, or move it away, then install again.\" }",
    "if (Test-Present $WorkDir) { Assert-SafeWorkDir }",
    "Assert-SafeProgramDir $StagingDir",
    "Assert-SafeProgramDir $ProgramDir",
    "Assert-SafeSource",
    "$ConfigSource = Resolve-ConfigSource",
  ];
}

function makeAccount(): string[] {
  return [
    "Write-Host \"1/6 Making the $Account account (no interactive use, random password kept only by the scheduled task)\"",
    "if ($null -eq $AccountSid) {",
    "  $Password = New-RandomSecret",
    "  New-LocalUser -Name $Account -Password (ConvertTo-SecureString $Password -AsPlainText -Force) -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description $AccountDescription | Out-Null",
    "  $Password = $null",
    "  $AccountSid = Get-AccountSidOrNull",
    "}",
    "Grant-BatchLogon",
    "$HiddenList = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList'",
    "if (-not (Test-Path -LiteralPath $HiddenList)) { New-Item -Path $HiddenList -Force | Out-Null }",
    "New-ItemProperty -LiteralPath $HiddenList -Name $Account -Value 0 -PropertyType DWord -Force | Out-Null",
    "Use-LockedFolder $DataRoot (@(Get-AdminRules) + @(Get-ReaderRules $AccountSid)) @()",
    `if (-not (Test-Present $MarkerPath)) { [IO.File]::WriteAllText($MarkerPath, ${quotePowerShell(WINDOWS_MARKER_TEXT)}); Set-AdminOwner $MarkerPath }`,
    "Use-LockedFolder $DataDir (@(Get-AdminRules) + @(Get-WriterRules $AccountSid)) @($AccountSid)",
    "Use-LockedFolder $LogDir (@(Get-AdminRules) + @(Get-WriterRules $AccountSid)) @($AccountSid)",
    "New-Sentinel $DataDir @($AccountSid)",
    "New-Sentinel $LogDir @($AccountSid)",
  ];
}

function copyBuiltPackage(name: string): string[] {
  return [
    `if (Test-Path -LiteralPath (Join-Path $Source 'packages\\${name}\\dist\\index.js')) {`,
    `  $StagedAdapter = Join-Path $StagingDir 'node_modules\\@agent-platform\\${name}'`,
    "  New-Item -ItemType Directory -Force -Path $StagedAdapter | Out-Null",
    `  Copy-Item -LiteralPath (Join-Path $Source 'packages\\${name}\\package.json') -Destination $StagedAdapter`,
    `  Copy-Tree (Join-Path $Source 'packages\\${name}\\dist') (Join-Path $StagedAdapter 'dist')`,
    "}",
  ];
}

function copyProgram(): string[] {
  return [
    "Write-Host \"2/6 Copying the built program to $ProgramDir\"",
    "if (Test-Present $StagingDir) { Remove-Tree $StagingDir }",
    "New-Item -ItemType Directory -Path $StagingDir | Out-Null",
    "Set-AdminOwner $StagingDir",
    "$StagedCore = Join-Path $StagingDir 'packages\\core'",
    "New-Item -ItemType Directory -Force -Path $StagedCore, (Join-Path $StagingDir 'bin') | Out-Null",
    "Set-Content -LiteralPath (Join-Path $StagingDir $MarkerName) -Value ''",
    "Copy-Item -LiteralPath (Join-Path $Source 'package.json') -Destination $StagingDir",
    "Copy-Tree (Join-Path $Source 'node_modules') (Join-Path $StagingDir 'node_modules')",
    "Copy-Item -LiteralPath (Join-Path $Source 'packages\\core\\package.json') -Destination $StagedCore",
    "Copy-Tree (Join-Path $Source 'packages\\core\\dist') (Join-Path $StagedCore 'dist')",
    "if (Test-Path -LiteralPath (Join-Path $Source 'packages\\core\\node_modules')) { Copy-Tree (Join-Path $Source 'packages\\core\\node_modules') (Join-Path $StagedCore 'node_modules') }",
    ...PACKAGE_FOLDERS.flatMap(copyBuiltPackage),
    "if (Test-Path -LiteralPath (Join-Path $Source 'apps\\web\\dist')) { Copy-Tree (Join-Path $Source 'apps\\web\\dist') (Join-Path $StagingDir 'apps\\web\\dist') }",
    "Copy-Item -LiteralPath $Node -Destination (Join-Path $StagingDir 'bin\\node.exe')",
    `Set-Content -LiteralPath (Join-Path $StagingDir ${quotePowerShell(RUN_SCRIPT_NAME)}) -Encoding ASCII -Value @'`,
    ...hereStringBody(runScriptLines()),
    HERE_STRING_END,
    "Stop-AnnexService",
    "if (Test-Present $ProgramDir) { Remove-Tree $ProgramDir }",
    "Move-Item -LiteralPath $StagingDir -Destination $ProgramDir",
  ];
}

function runScriptLines(): string[] {
  return [
    "$ErrorActionPreference = 'Stop'",
    "Set-StrictMode -Version 2",
    "$ProgramDir = $PSScriptRoot",
    "$ProgramData = [Environment]::GetFolderPath('CommonApplicationData')",
    `$DataRoot = Join-Path $ProgramData ${quotePowerShell(WINDOWS_SERVICE_FOLDER)}`,
    `$LogDir = Join-Path $DataRoot ${quotePowerShell(LOG_SUBFOLDER)}`,
    `$WorkDir = Join-Path $ProgramData ${quotePowerShell(WORK_FOLDER)}`,
    `$EnvFile = Join-Path $DataRoot ${quotePowerShell(ENV_FILE_NAME)}`,
    `$RunLog = Join-Path $LogDir ${quotePowerShell(RUN_LOG_NAME)}`,
    `$OwnedNames = ${quotePowerShell(ENV_NAMES_RUN_SCRIPT_OWNS)}`,
    "function Write-RunLog([string]$Text) {",
    "  try { Add-Content -LiteralPath $RunLog -Value ((Get-Date -Format o) + ' ' + $Text) }",
    "  catch { [Console]::Error.WriteLine($Text) }",
    "}",
    "foreach ($variable in @(Get-ChildItem -Path Env:)) {",
    "  if ($variable.Name -match $OwnedNames) { Remove-Item -LiteralPath ('Env:' + $variable.Name) }",
    "}",
    "if (Test-Path -LiteralPath $EnvFile) {",
    "  foreach ($line in Get-Content -LiteralPath $EnvFile) {",
    "    if ($line -notmatch \"^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$\") { continue }",
    "    $name = $Matches[1]",
    "    $value = $Matches[2]",
    "    if ($name -eq 'AGENT_PLATFORM_CONFIG') { Write-RunLog ('ignored ' + $name + ' in ' + $EnvFile + ', run.ps1 sets it'); continue }",
    "    Set-Item -LiteralPath ('Env:' + $name) -Value $value",
    "  }",
    "}",
    `$env:AGENT_PLATFORM_CONFIG = Join-Path $DataRoot ${quotePowerShell(CONFIG_NAME)}`,
    "$gitCount = 0",
    "if ($env:GIT_CONFIG_COUNT -match '^[0-9]+$') { $gitCount = [int]$env:GIT_CONFIG_COUNT }",
    "Set-Item -LiteralPath ('Env:GIT_CONFIG_KEY_' + $gitCount) -Value 'safe.directory'",
    "Set-Item -LiteralPath ('Env:GIT_CONFIG_VALUE_' + $gitCount) -Value ($WorkDir.Replace('\\', '/') + '/*')",
    "$env:GIT_CONFIG_COUNT = [string]($gitCount + 1)",
    "$Node = Join-Path $ProgramDir 'bin\\node.exe'",
    "$Core = Join-Path $ProgramDir 'packages\\core\\dist\\main.js'",
    `$delay = ${FIRST_RESTART_DELAY_SECONDS}`,
    `$ErrorLog = Join-Path $LogDir ${quotePowerShell(ERROR_LOG_NAME)}`,
    "while ($true) {",
    "  $started = Get-Date",
    "  try {",
    `    if (Test-Path -LiteralPath $ErrorLog) { Move-Item -LiteralPath $ErrorLog -Destination ($ErrorLog + ${quotePowerShell(ROTATED_SUFFIX)}) -Force }`,
    `    $process = Start-Process -FilePath $Node -ArgumentList ('"' + $Core + '"') -WorkingDirectory $DataRoot -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $LogDir ${quotePowerShell(LOG_NAME)}) -RedirectStandardError $ErrorLog`,
    "    $handle = $process.Handle",
    "    $process.WaitForExit()",
    "    $code = $process.ExitCode",
    "    if ($code -eq 0) { Write-RunLog 'node exited with 0, so run.ps1 stops'; exit 0 }",
    "    Write-RunLog ('node exited with ' + $code)",
    "  } catch {",
    "    Write-RunLog ('could not run node, ' + $_.Exception.Message)",
    "  }",
    `  if (((Get-Date) - $started).TotalSeconds -ge ${HEALTHY_RUN_SECONDS}) { $delay = ${FIRST_RESTART_DELAY_SECONDS} }`,
    "  Write-RunLog ('starting node again in ' + $delay + ' seconds')",
    "  Start-Sleep -Seconds $delay",
    `  $delay = [Math]::Min($delay * 2, ${LONGEST_RESTART_DELAY_SECONDS})`,
    "}",
  ];
}

export function hereStringBody(lines: string[]): string[] {
  if (lines.some((line) => line.startsWith(HERE_STRING_END))) throw new Error("The run script would end its own here-string");
  return lines;
}

export function buildWindowsRunScript(): string {
  return [...hereStringBody(runScriptLines()), ""].join("\r\n");
}

function copyConfigAndKeys(): string[] {
  return [
    "Write-Host \"3/6 Config in $ConfigCopy, provider keys in $EnvFile\"",
    "$ConfigSource = Resolve-ConfigSource",
    "if ($null -ne $ConfigSource) {",
    "  Copy-ConfigFile",
    "} else {",
    "  Write-Host \"No config at $Config, so the core keeps $ConfigCopy if there is one, else starts with defaults.\"",
    "}",
    `if (-not (Test-Present $EnvFile)) { [IO.File]::WriteAllText($EnvFile, ${quotePowerShell(ENV_FILE_HEADER)}); Set-AdminOwner $EnvFile }`,
  ];
}

function makeSharedFolder(): string[] {
  return [
    "Write-Host \"4/6 Making the shared folder $WorkDir for you and the service\"",
    "Use-LockedFolder $WorkDir (@(Get-AdminRules) + @(Get-WriterRules $AccountSid) + @(Get-WriterRules $OwnerSid)) @($AccountSid, $OwnerSid)",
    "New-Sentinel $WorkDir @($AccountSid, $OwnerSid)",
  ];
}

function startService(): string[] {
  return [
    "Write-Host \"5/6 Starting the $TaskName scheduled task as $Account\"",
    `$PowerShellExe = Join-Path ([Environment]::GetFolderPath('System')) ${quotePowerShell(POWERSHELL_UNDER_SYSTEM_FOLDER)}`,
    "$Action = New-ScheduledTaskAction -Execute $PowerShellExe -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"' + $RunScript + '\"') -WorkingDirectory $DataRoot",
    "$Trigger = New-ScheduledTaskTrigger -AtStartup",
    `$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount ${RESTART_COUNT} -RestartInterval (New-TimeSpan -Minutes ${RESTART_INTERVAL_MINUTES}) -ExecutionTimeLimit ([TimeSpan]::Zero)`,
    "$Password = New-RandomSecret",
    "Set-LocalUser -Name $Account -Password (ConvertTo-SecureString $Password -AsPlainText -Force)",
    "Enable-LocalUser -Name $Account",
    "Register-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $Action -Trigger $Trigger -Settings $Settings -User ([Environment]::MachineName + '\\' + $Account) -Password $Password -RunLevel Limited -Description $TaskDescription -Force | Out-Null",
    "$Password = $null",
    "Start-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath",
  ];
}

function handOverToken(): string[] {
  return [
    "Write-Host \"6/6 Giving $Owner a copy of the owner token\"",
    "$waited = 0",
    `while (-not (Test-Present $TokenPath) -and ($waited -lt ${TOKEN_WAIT_SECONDS})) { Start-Sleep -Seconds 1; $waited++ }`,
    "if (-not (Test-Present $TokenPath)) {",
    "  $info = Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath $TaskPath",
    `  Fail "There is no owner token at $TokenPath after ${TOKEN_WAIT_SECONDS} seconds (task result $($info.LastTaskResult), logs in $LogDir). If your config turns auth off or moves dataDir, copy the token by hand; otherwise the service did not start."`,
    "}",
    "$Token = Read-ServiceToken",
    "Use-LockedFolder $CopiesDir @(Get-AdminRules) @()",
    "Use-LockedFolder $OwnerCopyDir (@(Get-AdminRules) + @(Get-ReaderRules $OwnerSid)) @()",
    "[IO.File]::WriteAllText($OwnerTokenCopy, $Token)",
    "Set-AdminOwner $OwnerTokenCopy",
    "$Token = $null",
    "Write-Host \"Done. The core runs as $Account, and annex on this machine finds the token in $OwnerTokenCopy. Logs are in $LogDir.\"",
  ];
}

const BATCH_LOGON_RIGHT = "SeBatchLogonRight";

const ACCOUNT_RIGHTS_HELPERS = [
  "$AccountRightsSource = @'",
  "using System;",
  "using System.ComponentModel;",
  "using System.Runtime.InteropServices;",
  "public static class AnnexAccountRights {",
  "  const uint PolicyAccess = 0x810;",
  "  const uint NoRightsHeld = 0xC0000034;",
  "  [StructLayout(LayoutKind.Sequential)] struct LsaString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }",
  "  [StructLayout(LayoutKind.Sequential)] struct LsaAttributes { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }",
  "  [DllImport(\"advapi32.dll\")] static extern uint LsaOpenPolicy(IntPtr system, ref LsaAttributes attributes, uint access, out IntPtr policy);",
  "  [DllImport(\"advapi32.dll\")] static extern uint LsaAddAccountRights(IntPtr policy, byte[] sid, LsaString[] rights, uint count);",
  "  [DllImport(\"advapi32.dll\")] static extern uint LsaRemoveAccountRights(IntPtr policy, byte[] sid, [MarshalAs(UnmanagedType.U1)] bool all, LsaString[] rights, uint count);",
  "  [DllImport(\"advapi32.dll\")] static extern uint LsaClose(IntPtr policy);",
  "  [DllImport(\"advapi32.dll\")] static extern int LsaNtStatusToWinError(uint status);",
  "  public static void Grant(byte[] sid, string right) { Change(sid, right, true); }",
  "  public static void Revoke(byte[] sid, string right) { Change(sid, right, false); }",
  "  static void Change(byte[] sid, string right, bool grant) {",
  "    LsaAttributes attributes = new LsaAttributes();",
  "    attributes.Length = Marshal.SizeOf(typeof(LsaAttributes));",
  "    IntPtr policy;",
  "    Check(LsaOpenPolicy(IntPtr.Zero, ref attributes, PolicyAccess, out policy));",
  "    LsaString name = new LsaString();",
  "    name.Buffer = Marshal.StringToHGlobalUni(right);",
  "    name.Length = (ushort)(right.Length * 2);",
  "    name.MaximumLength = (ushort)(name.Length + 2);",
  "    try {",
  "      LsaString[] names = new LsaString[] { name };",
  "      uint status = grant ? LsaAddAccountRights(policy, sid, names, 1) : LsaRemoveAccountRights(policy, sid, false, names, 1);",
  "      if (!grant && status == NoRightsHeld) return;",
  "      Check(status);",
  "    } finally {",
  "      Marshal.FreeHGlobal(name.Buffer);",
  "      LsaClose(policy);",
  "    }",
  "  }",
  "  static void Check(uint status) { if (status != 0) throw new Win32Exception(LsaNtStatusToWinError(status)); }",
  "}",
  HERE_STRING_END,
  "function Import-AccountRights {",
  "  if ($null -ne ('AnnexAccountRights' -as [type])) { return }",
  "  $compileDir = Join-Path ([Environment]::GetFolderPath('Windows')) ('Temp\\annex-compile-' + [Guid]::NewGuid().ToString('N'))",
  "  if (Test-Present $compileDir) { Fail \"Refusing $compileDir, it already exists.\" }",
  "  [void][IO.Directory]::CreateDirectory($compileDir, (New-FolderSecurity @(Get-AdminRules)))",
  "  Assert-AdminOwned $compileDir",
  "  Assert-OnlyWriters $compileDir @()",
  "  $savedTmp = $env:TMP",
  "  $savedTemp = $env:TEMP",
  "  try {",
  "    $env:TMP = $compileDir",
  "    $env:TEMP = $compileDir",
  "    Add-Type -TypeDefinition $AccountRightsSource",
  "  } finally {",
  "    $env:TMP = $savedTmp",
  "    $env:TEMP = $savedTemp",
  "    Remove-CompileFolder $compileDir",
  "  }",
  "}",
  "function Get-AccountSidBytes {",
  "  $sid = New-Object -TypeName Security.Principal.SecurityIdentifier -ArgumentList $AccountSid",
  "  $bytes = New-Object -TypeName byte[] -ArgumentList $sid.BinaryLength",
  "  $sid.GetBinaryForm($bytes, 0)",
  "  return ,$bytes",
  "}",
  `function Grant-BatchLogon { Import-AccountRights; [AnnexAccountRights]::Grant((Get-AccountSidBytes), ${quotePowerShell(BATCH_LOGON_RIGHT)}) }`,
  `function Revoke-BatchLogon { Import-AccountRights; [AnnexAccountRights]::Revoke((Get-AccountSidBytes), ${quotePowerShell(BATCH_LOGON_RIGHT)}) }`,
];

const PROFILE_HELPERS = [
  "function Test-ProfileUnloaded {",
  `  for ($second = 0; $second -lt ${PROFILE_UNLOAD_SECONDS}; $second++) {`,
  "    $userProfile = @(Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $AccountSid })",
  "    if (($userProfile.Count -eq 0) -or -not $userProfile[0].Loaded) { return $true }",
  "    Start-Sleep -Seconds 1",
  "  }",
  "  return $false",
  "}",
];

const COPY_HELPERS = [
  "function Copy-Tree([string]$From, [string]$To) {",
  "  & robocopy.exe $From $To /E /XJ /NFL /NDL /NJH /NJS /NP | Out-Null",
  "  if ($LASTEXITCODE -ge 8) { Fail \"Copying $From failed (robocopy exit status $LASTEXITCODE)\" }",
  "}",
];

export function buildWindowsInstallScript(host: ServiceHost, options: SystemInstallOptions): string {
  const owner = windowsServiceOwner(host);
  const source = sourceRoot(host);
  const config = chooseWindowsConfig(host, options.config);
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["config path", config]] as const) {
    refuseUnsafeText(what, value);
  }
  return [
    ...scriptHeader(owner),
    declare("Source", source),
    declare("Config", config),
    declare("Node", normalize(host.nodePath)),
    ...CHECK_HELPERS,
    ...SECURITY_HELPERS,
    ...MAKE_HELPERS,
    ...ACCOUNT_RIGHTS_HELPERS,
    ...COPY_HELPERS,
    "if (-not (Test-Path -LiteralPath (Join-Path $Source 'packages\\core\\dist\\main.js'))) { Fail \"The core is not built. Run npm run build in $Source first.\" }",
    ...LIBRARY_FOLDERS.map((name) => `if (-not (Test-Path -LiteralPath (Join-Path $Source 'packages\\${name}\\dist\\index.js'))) { Fail "The core is not built: packages\\${name} is missing. Run npm run build in $Source first." }`),
    "if (-not (Test-Path -LiteralPath $Node)) { Fail \"Node is not at $Node.\" }",
    ...checkBeforeInstall(options.force),
    ...makeAccount(),
    ...copyProgram(),
    ...copyConfigAndKeys(),
    ...makeSharedFolder(),
    ...startService(),
    ...handOverToken(),
    "",
  ].join("\r\n");
}

function checkBeforeUninstall(purge: boolean): string[] {
  return [
    "$AccountSid = Get-AccountSidOrNull",
    "$existingTask = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue",
    "if ($existingTask -and ($existingTask.Description -ne $TaskDescription)) {",
    "  Fail \"The scheduled task $TaskName was not made by annex install, so it was left alone.\"",
    "}",
    "if (Test-Present $DataRoot) { Assert-SafeDataRoot }",
    ...(purge
      ? [
          "$HasMarker = Test-Present $MarkerPath",
          "$OurAccount = ($null -ne $AccountSid) -and ((Get-AccountDescription) -eq $AccountDescription)",
          "$OurData = $OurAccount -and (Test-Present $DataRoot) -and (Test-Grants $DataRoot $AccountSid 'ReadAndExecute')",
          "$ForeignData = (Test-Present $DataRoot) -and -not $HasMarker -and -not $OurData",
          "$ForeignAccount = ($null -ne $AccountSid) -and -not $HasMarker -and -not $OurAccount",
          "if ($ForeignData -or $ForeignAccount) {",
          "  Fail \"The $Account account or $DataRoot was not made by annex install (there is no $MarkerPath), so --purge leaves them. Nothing was changed.\"",
          "}",
          "if (Test-Present $DataRoot) { Assert-NoLinksUnder $DataRoot @() $false }",
        ]
      : []),
    "foreach ($dir in @($StagingDir, $ProgramDir)) {",
    "  if (Test-Present (Join-Path $dir $MarkerName)) { Assert-AdminOwned $dir; Assert-NoLinksUnder $dir @() $false }",
    "}",
  ];
}

function removeProgram(): string[] {
  return [
    "foreach ($dir in @($StagingDir, $ProgramDir)) {",
    "  if (Test-Present (Join-Path $dir $MarkerName)) { Remove-Tree $dir }",
    "  elseif (Test-Present $dir) { Write-Host \"Left $dir because annex install did not make it.\" }",
    "}",
  ];
}

function purgeAccount(): string[] {
  return [
    "Write-Host \"Removing $DataRoot and the $Account account\"",
    "if ($null -ne $AccountSid) {",
    "  Disable-LocalUser -Name $Account",
    "  Revoke-BatchLogon",
    "}",
    "if (Test-Present $DataRoot) { Remove-Tree $DataRoot }",
    "if ($null -ne $AccountSid) {",
    "  if (-not (Test-ProfileUnloaded)) {",
    `    Fail "Windows still has the profile of $Account loaded after ${PROFILE_UNLOAD_SECONDS} seconds, so it cannot be removed yet. $DataRoot is gone and $Account is disabled. Restart Windows, then run annex uninstall --system --purge again."`,
    "  }",
    "  Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $AccountSid } | Remove-CimInstance",
    "  Remove-LocalUser -Name $Account",
    "}",
    "Remove-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList' -Name $Account -ErrorAction SilentlyContinue",
    "Write-Host \"Kept $WorkDir because it holds your work. Access entries for the removed account stay on it as an unknown SID, so a later install asks you to move it away first.\"",
  ];
}

function keepAccount(): string[] {
  return [
    "if ($null -ne $AccountSid) { Disable-LocalUser -Name $Account }",
    "Write-Host \"Kept the $Account account (disabled), its data in $DataRoot and $WorkDir. Use --purge to remove all but the shared folder.\"",
  ];
}

export function buildWindowsUninstallScript(host: ServiceHost, options: SystemUninstallOptions): string {
  return [
    ...scriptHeader(windowsServiceOwner(host)),
    ...CHECK_HELPERS,
    ...(options.purge ? [...SECURITY_HELPERS, ...ACCOUNT_RIGHTS_HELPERS, ...PROFILE_HELPERS] : []),
    ...checkBeforeUninstall(options.purge),
    "Write-Host \"Stopping and removing the $TaskName scheduled task and $ProgramDir\"",
    "Stop-AnnexService",
    "if ($existingTask) { Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Confirm:$false }",
    ...removeProgram(),
    "if (Test-Present $OwnerCopyDir) { Remove-Tree $OwnerCopyDir }",
    ...(options.purge ? purgeAccount() : keepAccount()),
    "",
  ].join("\r\n");
}

export function packForPowerShell(script: string): string {
  const packed = gzipSync(Buffer.from(script, "utf8")).toString("base64");
  return [
    `$packed = [Convert]::FromBase64String('${packed}')`,
    "$memory = New-Object -TypeName IO.MemoryStream -ArgumentList (,$packed)",
    "$unzip = New-Object -TypeName IO.Compression.GZipStream -ArgumentList $memory, ([IO.Compression.CompressionMode]::Decompress)",
    "$reader = New-Object -TypeName IO.StreamReader -ArgumentList $unzip, ([Text.Encoding]::UTF8)",
    "$text = $reader.ReadToEnd()",
    "$reader.Dispose()",
    "Invoke-Expression $text",
  ].join("; ");
}

export function needsAdministratorMessage(command: string): string {
  return [
    `annex ${command} --system changes the system, so it needs an elevated PowerShell (Run as administrator). Run:`,
    `  annex.cmd ${command} --system`,
    "or save the script, check it, and run it elevated:",
    `  annex.cmd ${command} --system --print > annex-${command}.ps1`,
    `  powershell -ExecutionPolicy Bypass -File annex-${command}.ps1`,
  ].join("\n");
}

export function powershellPath(host: ServiceHost): string {
  return join(host.env.SystemRoot?.trim() || DEFAULT_SYSTEM_ROOT, ...POWERSHELL_UNDER_SYSTEM_ROOT);
}

async function isElevated(host: ServiceHost): Promise<boolean> {
  const result = await host.run(powershellPath(host), [...POWERSHELL_ARGUMENTS, "-Command", ELEVATION_PROBE]);
  return result.status === 0 && result.output.trim() === "True";
}

async function runScript(host: ServiceHost, command: string, script: string): Promise<string[]> {
  const loader = packForPowerShell(script);
  if (loader.length > COMMAND_LIMIT) throw new RequestError(`The ${command} script is too long to pass to PowerShell (${loader.length} characters). Use --print and run the saved script.`);
  const result = await host.run(powershellPath(host), [...POWERSHELL_ARGUMENTS, "-Command", loader]);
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
