import { posix } from "node:path";
import {
  ENV_FILE_HEADER,
  LAUNCHD_LABEL,
  SOURCE_ENV_AND_RUN,
  SYSTEM_LAUNCH_DAEMON_PATH,
  escapeXml,
  copyBuiltPackages,
  refuseMissingLibraries,
  quoteShellArgument,
  refuseControlCharacters,
  type ServiceHost,
} from "./install.js";
import type { SystemInstallOptions, SystemUninstallOptions } from "./system-service.js";

const { join } = posix;

export const MAC_ACCOUNT = "_annex";
export const MAC_HOME = "/var/lib/annex";
export const MAC_DAEMON_PATH = SYSTEM_LAUNCH_DAEMON_PATH;
export const MAC_SHARED_PARENT = "/Users/Shared/annex";
export const MAC_SHARED_WORK_DIR = join(MAC_SHARED_PARENT, "work");
const SHARED_PARENTS_OWNED_BY_ROOT = ["/Users", "/Users/Shared"];
const ROOT_ID = 0;
const MAC_PROGRAM_DIR = "/opt/annex";
const MAC_CONFIG_DIR = "/etc/annex";
const MAC_ENV_FILE = join(MAC_CONFIG_DIR, "env");
const MAC_LOG_DIR = "/var/log/annex";
const MAC_LOG_FILE = join(MAC_LOG_DIR, "annex.log");
const PREVIOUS_LOG_FILE = `${MAC_LOG_FILE}.1`;
const NEW_LOG_TEMPLATE = `${MAC_LOG_FILE}.XXXXXX`;
const USER_IMMUTABLE_FLAG = 2;
const CLEAR_LOCK_FLAGS = "nouchg,nouappnd";
const PROCESS_STOP_WAIT_SECONDS = 10;
const NO_CRONTAB_ANSWER = `no crontab for ${MAC_ACCOUNT}`;
const MAC_CONFIG_PATH = join(MAC_HOME, "config.yaml");
const MAC_TOKEN_PATH = join(MAC_HOME, "data", "owner-token");
const MAC_NODE_COPY = join(MAC_PROGRAM_DIR, "bin", "node");
const MAC_CORE_PATH = join(MAC_PROGRAM_DIR, "packages", "core", "dist", "main.js");
const MARKER_NAME = ".annex-install";
const INSTALL_MARKER = join(MAC_CONFIG_DIR, MARKER_NAME);
const INSTALL_MARKER_TEXT = `Made by annex install. While this file is here, annex uninstall --system --purge removes the ${MAC_ACCOUNT} account, ${MAC_HOME}, ${MAC_CONFIG_DIR} and ${MAC_LOG_DIR}.`;
const STAGING_DIR = `${MAC_PROGRAM_DIR}.new`;
const STAGING_NODE_COPY = join(STAGING_DIR, "bin", "node");
const CONFIG_STAGING_TEMPLATE = join(MAC_CONFIG_DIR, "config.XXXXXX");
const PLIST_STAGING_PATH = `${MAC_DAEMON_PATH}.tmp`;
const PLIST_END_MARKER = "ANNEX_PLIST_END";
const NOLOGIN_SHELL = "/usr/bin/false";
const ACCOUNT_DESCRIPTION = "Annex service";
const LOWEST_ROLE_ID = 300;
const HIGHEST_ROLE_ID = 499;
const OWNER_TOKEN_COPY = join(".config", "annex", "owner-token");
const OWNER_LAUNCH_AGENT = join("Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const SCRIPT_DAEMON_PATH = "/Library/LaunchDaemons/com.annex.core.plist";
const HIDDEN_FROM_SERVICE = ["/Users/", "/var/root/", "/private/var/root/"];
const SHARED_USERS_FOLDER = "/Users/Shared/";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const DAEMON_PATH = `${SYSTEM_PATH}:/usr/local/bin:/opt/homebrew/bin`;
const PROGRAM_PARENT = "/opt";
const THROTTLE_SECONDS = 10;
const UMASK_OTHERS_SHUT_OUT = 7;
const TOKEN_WAIT_SECONDS = 30;
const HEALTH_WAIT_SECONDS = 10;
const HEALTH_URL = "http://127.0.0.1:4400/api/health";
const UNLOAD_WAIT_SECONDS = 20;
const EVERY_REPO = "*";
const MIN_GIT_MAJOR = 2;
const MIN_GIT_MINOR = 46;
const RUN_AS_SERVICE = `sudo -u ${MAC_ACCOUNT} -H env HOME=${MAC_HOME}`;
const RUN_AS_SERVICE_ON_DAEMON_PATH = `${RUN_AS_SERVICE} PATH=${DAEMON_PATH}`;
const SHARED_FOLDER_OWN_RIGHTS = "list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity";
const SHARED_FOLDER_CHILD_RIGHTS = `${SHARED_FOLDER_OWN_RIGHTS},read,write,append,execute,delete,file_inherit,directory_inherit,only_inherit`;
const SHARED_FOLDER_PRINCIPALS = [`group:${MAC_ACCOUNT}`, "user:$OWNER"];
const pathExists = (path: string) => `{ [ -e ${path} ] || [ -L ${path} ]; }`;
const ACCOUNT_EXISTS = `{ id -u ${MAC_ACCOUNT} >/dev/null 2>&1 || dscl . -read /Groups/${MAC_ACCOUNT} >/dev/null 2>&1 || ${[MAC_HOME, MAC_CONFIG_DIR, MAC_LOG_DIR].map(pathExists).join(" || ")}; }`;
const OWN_PLIST = `grep -qF ${quoteShellArgument(MAC_CORE_PATH)} ${MAC_DAEMON_PATH}`;
const DAEMON_IS_RUNNING = `launchctl print system/${LAUNCHD_LABEL} 2>/dev/null | grep -q 'state = running'`;

function isHiddenFromService(path: string): boolean {
  return !path.startsWith(SHARED_USERS_FOLDER) && HIDDEN_FROM_SERVICE.some((prefix) => path.startsWith(prefix));
}

function daemonNodePath(host: ServiceHost): string {
  return isHiddenFromService(host.nodePath) ? MAC_NODE_COPY : host.nodePath;
}

function xmlStrings(values: string[]): string[] {
  return values.map((value) => `    <string>${escapeXml(value)}</string>`);
}

export function buildMacDaemonPlist(nodePath: string): string {
  const environment: Array<[string, string]> = [
    ["HOME", MAC_HOME],
    ["PATH", DAEMON_PATH],
    ["AGENT_PLATFORM_CONFIG", MAC_CONFIG_PATH],
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCHD_LABEL}</string>`,
    "  <key>UserName</key>",
    `  <string>${MAC_ACCOUNT}</string>`,
    "  <key>GroupName</key>",
    `  <string>${MAC_ACCOUNT}</string>`,
    "  <key>InitGroups</key>",
    "  <true/>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...xmlStrings(["/bin/sh", "-c", SOURCE_ENV_AND_RUN, "annex", MAC_ENV_FILE, nodePath, MAC_CORE_PATH]),
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${MAC_HOME}</string>`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...environment.flatMap(([name, value]) => [`    <key>${name}</key>`, `    <string>${escapeXml(value)}</string>`]),
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    `  <integer>${THROTTLE_SECONDS}</integer>`,
    "  <key>Umask</key>",
    `  <integer>${UMASK_OTHERS_SHUT_OUT}</integer>`,
    "  <key>StandardOutPath</key>",
    `  <string>${MAC_LOG_FILE}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${MAC_LOG_FILE}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function ownerHomeLines(): string[] {
  return [
    `OWNER_HOME=$(dscl /Search -read "/Users/$OWNER" NFSHomeDirectory | awk 'NR == 1 { sub(/^NFSHomeDirectory:[ ]?/, ""); if ($0 != "") { print; exit } next } { sub(/^ /, ""); print; exit }')`,
    `case "$OWNER_HOME" in /*) ;; *) echo "The home folder of $OWNER, '$OWNER_HOME', is not a full path." >&2; exit 1;; esac`,
    `[ -d "$OWNER_HOME" ] || { echo "The home folder of $OWNER, $OWNER_HOME, does not exist." >&2; exit 1; }`,
  ];
}

function scriptHeader(owner: string): string[] {
  return [
    "#!/bin/sh",
    "set -eu",
    `PATH=${SYSTEM_PATH}; export PATH`,
    `OWNER=${quoteShellArgument(owner)}`,
    `[ "$(id -u)" = 0 ] || { echo "Run this as root, for example piped into sudo sh." >&2; exit 1; }`,
    "cd /",
    `id -u "$OWNER" >/dev/null 2>&1 || { echo "There is no user $OWNER." >&2; exit 1; }`,
    ...ownerHomeLines(),
  ];
}

export function folderCheckFunctions(): string[] {
  return [
    `is_real_dir_owned_by() { [ ! -L "$1" ] && [ -d "$1" ] && [ -n "$(find "$1" -prune -type d -user "$2" \${3:+-group "$3"} -print 2>/dev/null)" ]; }`,
    `is_shut_to_others() { [ -z "$(find "$1" -prune \\( -perm -0020 -o -perm -0002 \\) -print 2>/dev/null)" ]; }`,
  ];
}

export function freeIdLines(): string[] {
  return [
    `ANNEX_ID=${HIGHEST_ROLE_ID}`,
    "USED_USER_IDS=$(dscl /Search -list /Users UniqueID)",
    "USED_GROUP_IDS=$(dscl /Search -list /Groups PrimaryGroupID)",
    `USED_IDS=$(printf '%s\\n%s\\n' "$USED_USER_IDS" "$USED_GROUP_IDS" | awk '{print $NF}')`,
    `while printf '%s\\n' "$USED_IDS" | grep -qx "$ANNEX_ID"; do ANNEX_ID=$((ANNEX_ID - 1)); done`,
    `[ "$ANNEX_ID" -ge ${LOWEST_ROLE_ID} ] || { echo "No free account id between ${LOWEST_ROLE_ID} and ${HIGHEST_ROLE_ID}." >&2; exit 1; }`,
  ];
}

function refuseForeignPlist(action: string): string[] {
  return [
    `if [ -e ${MAC_DAEMON_PATH} ] && ! ${OWN_PLIST}; then`,
    `  echo "${MAC_DAEMON_PATH} ${action}" >&2; exit 1`,
    "fi",
  ];
}

function refuseForeignAccount(): string[] {
  return [
    `if ${ACCOUNT_EXISTS} && [ ! -f ${INSTALL_MARKER} ]; then`,
    `  echo "An ${MAC_ACCOUNT} account or group, ${MAC_HOME}, ${MAC_CONFIG_DIR} or ${MAC_LOG_DIR} exists and was not made by annex install. Check it, then use --force to take it over." >&2; exit 1`,
    "fi",
  ];
}

function refuseUnsafeProgramParent(): string[] {
  return [
    `if ${pathExists(PROGRAM_PARENT)} && ! { is_real_dir_owned_by ${PROGRAM_PARENT} ${ROOT_ID} && is_shut_to_others ${PROGRAM_PARENT}; }; then`,
    `  echo "Refusing ${PROGRAM_PARENT}: it is a link, not a folder, not owned by root, or writable by group or others, so ${MAC_PROGRAM_DIR} could be swapped. Fix it with: sudo chown root:wheel ${PROGRAM_PARENT}; sudo chmod go-w ${PROGRAM_PARENT}" >&2; exit 1`,
    "fi",
  ];
}

function refuseForeignProgram(): string[] {
  return [STAGING_DIR, MAC_PROGRAM_DIR].flatMap((dir) => [
    `if [ -e ${dir} ] && [ ! -f ${join(dir, MARKER_NAME)} ]; then`,
    `  echo "${dir} exists and was not made by annex install. Move it away first." >&2; exit 1`,
    "fi",
  ]);
}

function refuseOtherServices(): string[] {
  return [
    `if [ -e "$OWNER_HOME/${OWNER_LAUNCH_AGENT}" ]; then`,
    `  echo "$OWNER still has the per-user service ($OWNER_HOME/${OWNER_LAUNCH_AGENT}), which takes the same port. Run annex uninstall as $OWNER first." >&2; exit 1`,
    "fi",
    `if [ -e ${SCRIPT_DAEMON_PATH} ]; then`,
    `  echo "${SCRIPT_DAEMON_PATH} is the daemon from move-core-to-agent.sh, which takes the same port. Run sudo bash scripts/move-core-to-agent.sh --undo first." >&2; exit 1`,
    "fi",
  ];
}

export function refuseUnsafeConfig(sharedDir = MAC_SHARED_WORK_DIR): string[] {
  const shared = quoteShellArgument(sharedDir);
  return [
    `if [ -L "$CONFIG" ] || { [ -e "$CONFIG" ] && [ ! -f "$CONFIG" ]; }; then`,
    `  echo "Refusing the config $CONFIG: it is a link or not a regular file. Pass the file itself with --config." >&2; exit 1`,
    "fi",
    `CONFIG_REAL=""`,
    `CONFIG_DIR_REAL=$(cd -P -- "$(dirname -- "$CONFIG")" 2>/dev/null && pwd -P) || CONFIG_DIR_REAL=""`,
    `if [ -n "$CONFIG_DIR_REAL" ]; then CONFIG_REAL="$CONFIG_DIR_REAL/$(basename -- "$CONFIG")"; fi`,
    `SHARED_ID=$(stat -L -f %d:%i ${shared} 2>/dev/null) || SHARED_ID=""`,
    `config_dir=$CONFIG_DIR_REAL`,
    `while [ -n "$SHARED_ID" ] && [ -n "$config_dir" ]; do`,
    `  if [ "$(stat -f %d:%i "$config_dir" 2>/dev/null)" = "$SHARED_ID" ]; then`,
    `    echo "Refusing the config $CONFIG: it is in ${sharedDir}, where the service can change it. Keep it outside that folder." >&2; exit 1`,
    "  fi",
    `  [ "$config_dir" != / ] || break`,
    `  config_dir=$(dirname -- "$config_dir")`,
    "done",
  ];
}

function makeAccount(): string[] {
  return [
    `echo "1/6 Making the hidden ${MAC_ACCOUNT} account (no login shell, home ${MAC_HOME})"`,
    ...freeIdLines(),
    `if ! dscl . -read /Groups/${MAC_ACCOUNT} >/dev/null 2>&1; then`,
    `  dscl . -create /Groups/${MAC_ACCOUNT}`,
    `  dscl . -create /Groups/${MAC_ACCOUNT} PrimaryGroupID "$ANNEX_ID"`,
    `  dscl . -create /Groups/${MAC_ACCOUNT} RealName ${quoteShellArgument(ACCOUNT_DESCRIPTION)}`,
    "fi",
    `ANNEX_GROUP_ID=$(dscl . -read /Groups/${MAC_ACCOUNT} PrimaryGroupID | awk '{print $2}')`,
    `if ! dscl . -read /Users/${MAC_ACCOUNT} >/dev/null 2>&1; then`,
    `  dscl . -create /Users/${MAC_ACCOUNT}`,
    `  dscl . -create /Users/${MAC_ACCOUNT} UserShell ${NOLOGIN_SHELL}`,
    `  dscl . -create /Users/${MAC_ACCOUNT} RealName ${quoteShellArgument(ACCOUNT_DESCRIPTION)}`,
    `  dscl . -create /Users/${MAC_ACCOUNT} UniqueID "$ANNEX_ID"`,
    `  dscl . -create /Users/${MAC_ACCOUNT} PrimaryGroupID "$ANNEX_GROUP_ID"`,
    `  dscl . -create /Users/${MAC_ACCOUNT} NFSHomeDirectory ${MAC_HOME}`,
    `  dscl . -create /Users/${MAC_ACCOUNT} IsHidden 1`,
    `  dscl . -create /Users/${MAC_ACCOUNT} Password '*'`,
    "fi",
    `install -d -o ${MAC_ACCOUNT} -g ${MAC_ACCOUNT} -m 0700 ${MAC_HOME}`,
    `install -d -o root -g wheel -m 0755 ${MAC_CONFIG_DIR}`,
    `[ -f ${INSTALL_MARKER} ] || printf '%s\\n' ${quoteShellArgument(INSTALL_MARKER_TEXT)} > ${INSTALL_MARKER}`,
  ];
}

function makeLogFile(): string[] {
  return [
    `if [ -L ${MAC_LOG_DIR} ] || { [ -e ${MAC_LOG_DIR} ] && [ ! -d ${MAC_LOG_DIR} ]; }; then echo "Refusing ${MAC_LOG_DIR}: it is a link or not a folder." >&2; exit 1; fi`,
    `install -d -o root -g wheel -m 0755 ${MAC_LOG_DIR}`,
    `chown -h root:wheel ${MAC_LOG_DIR}`,
    `chmod -h 0755 ${MAC_LOG_DIR}`,
    `chmod -h -N ${MAC_LOG_DIR}`,
    ...[PREVIOUS_LOG_FILE, MAC_LOG_FILE].map((file) => `if ${pathExists(file)}; then chflags -h ${CLEAR_LOCK_FLAGS} ${file}; fi`),
    `if ${pathExists(MAC_LOG_FILE)}; then rm -rf ${PREVIOUS_LOG_FILE}; mv -f ${MAC_LOG_FILE} ${PREVIOUS_LOG_FILE}; fi`,
    `NEW_LOG=$(mktemp ${NEW_LOG_TEMPLATE})`,
    `chown -h ${MAC_ACCOUNT}:${MAC_ACCOUNT} "$NEW_LOG"`,
    `chmod -h 0640 "$NEW_LOG"`,
    `if ${pathExists(MAC_LOG_FILE)}; then echo "Refusing ${MAC_LOG_FILE}: something made it again while install rotated the log. Stop any leftover ${MAC_ACCOUNT} process and run install again." >&2; rm -f "$NEW_LOG"; exit 1; fi`,
    `mv "$NEW_LOG" ${MAC_LOG_FILE}`,
    `if [ -L ${MAC_LOG_FILE} ] || [ ! -f ${MAC_LOG_FILE} ]; then echo "${MAC_LOG_FILE} is not the new log file. Check ${MAC_LOG_DIR} and run install again." >&2; exit 1; fi`,
  ];
}

function waitForUnload(): string[] {
  return [
    "waited=0",
    `while launchctl print system/${LAUNCHD_LABEL} >/dev/null 2>&1 && [ "$waited" -lt ${UNLOAD_WAIT_SECONDS} ]; do sleep 1; waited=$((waited + 1)); done`,
  ];
}

function refuseNodeTheServiceCannotRun(nodePath: string): string[] {
  return [
    `sudo -u ${MAC_ACCOUNT} test -x ${quoteShellArgument(nodePath)} || { echo "${MAC_ACCOUNT} cannot run this Node:" ${quoteShellArgument(nodePath)} "Install Node where every user can read it, such as /usr/local/bin, and run install again." >&2; exit 1; }`,
  ];
}

export function removeServiceCrontab(): string[] {
  return [
    `CRONTAB_ANSWER=$(crontab -u ${MAC_ACCOUNT} -r 2>&1) || case "$CRONTAB_ANSWER" in *${quoteShellArgument(NO_CRONTAB_ANSWER)}*) ;; *) echo "Could not remove the crontab of ${MAC_ACCOUNT}: $CRONTAB_ANSWER" >&2; exit 1;; esac`,
  ];
}

function stopEveryServiceProcess(): string[] {
  const anyLeft = `pgrep -U ${MAC_ACCOUNT} >/dev/null || pgrep -u ${MAC_ACCOUNT} >/dev/null`;
  return [
    ...removeServiceCrontab(),
    "waited=0",
    `while { ${anyLeft}; } && [ "$waited" -lt ${PROCESS_STOP_WAIT_SECONDS} ]; do`,
    `  pkill -KILL -U ${MAC_ACCOUNT} || [ $? -eq 1 ]`,
    `  pkill -KILL -u ${MAC_ACCOUNT} || [ $? -eq 1 ]`,
    "  sleep 1; waited=$((waited + 1))",
    "done",
    `if ${anyLeft}; then echo "Some ${MAC_ACCOUNT} processes are still running, so this stops before it changes files the account can reach or deletes the account. See: pgrep -lU ${MAC_ACCOUNT}" >&2; exit 1; fi`,
  ];
}

function copyProgram(copyNode: boolean, daemonNode: string): string[] {
  const core = join(STAGING_DIR, "packages", "core");
  return [
    `echo "2/6 Copying the built program to ${MAC_PROGRAM_DIR}"`,
    `rm -rf ${STAGING_DIR}`,
    `mkdir -p ${core}`,
    `touch ${join(STAGING_DIR, MARKER_NAME)}`,
    `cp -a "$SOURCE/package.json" "$SOURCE/node_modules" ${STAGING_DIR}/`,
    `cp -a "$SOURCE/packages/core/package.json" "$SOURCE/packages/core/dist" ${core}/`,
    `if [ -d "$SOURCE/packages/core/node_modules" ]; then cp -a "$SOURCE/packages/core/node_modules" ${core}/; fi`,
    ...copyBuiltPackages(STAGING_DIR),
    `if [ -d "$SOURCE/apps/web/dist" ]; then mkdir -p ${STAGING_DIR}/apps/web && cp -a "$SOURCE/apps/web/dist" ${STAGING_DIR}/apps/web/; fi`,
    ...(copyNode ? [`mkdir -p ${STAGING_DIR}/bin`, `cp "$NODE" ${STAGING_DIR}/bin/node`] : []),
    `chown -R root:wheel ${STAGING_DIR}`,
    `chmod -R u+rwX,go+rX,go-w ${STAGING_DIR}`,
    ...refuseNodeTheServiceCannotRun(copyNode ? STAGING_NODE_COPY : daemonNode),
    `launchctl bootout system/${LAUNCHD_LABEL} 2>/dev/null || true`,
    ...waitForUnload(),
    ...stopEveryServiceProcess(),
    `rm -rf ${MAC_PROGRAM_DIR}`,
    `mv ${STAGING_DIR} ${MAC_PROGRAM_DIR}`,
  ];
}

function refuseUnsafeConfigTarget(dest: string): string[] {
  return [
    `if [ -L ${dest} ] || { [ -e ${dest} ] && [ ! -f ${dest} ]; }; then`,
    `  echo "Refusing ${dest}: it is a link or not a regular file, so the service may have replaced it. Remove it with sudo rm -rf ${dest} and run install again." >&2; exit 1`,
    "fi",
  ];
}

function refuseUnlockedConfig(target: string, dest: string, expectedId: string): string[] {
  return [
    `LOCKED=$(stat -f %d:%i:%f ${target} 2>/dev/null) || LOCKED=""`,
    `case "$LOCKED" in`,
    `  ${expectedId}:*) ;;`,
    `  *) echo "${dest} changed while install moved the config in. Something else, perhaps a leftover ${MAC_ACCOUNT} process, writes to ${posix.dirname(dest)}. Stop it and run install again." >&2; exit 1;;`,
    "esac",
    `[ $(( \${LOCKED##*:} & ${USER_IMMUTABLE_FLAG} )) -ne 0 ] || { echo "${dest} did not take the uchg flag, so the service could replace it. Install stops here." >&2; exit 1; }`,
  ];
}

export function publishConfig(dest = MAC_CONFIG_PATH): string[] {
  const target = quoteShellArgument(dest);
  return [
    `chown root:${MAC_ACCOUNT} "$CONFIG_COPY"`,
    `chmod 0640 "$CONFIG_COPY"`,
    ...refuseUnsafeConfigTarget(target),
    `CONFIG_ID=$(stat -f %d:%i "$CONFIG_COPY")`,
    `if [ -e ${target} ]; then chflags -h nouchg ${target}; fi`,
    `mv -f "$CONFIG_COPY" ${target}`,
    `chflags -h uchg ${target}`,
    ...refuseUnlockedConfig(target, dest, '"$CONFIG_ID"'),
  ];
}

export function lockKeptConfig(dest = MAC_CONFIG_PATH, ownerId = ROOT_ID): string[] {
  const target = quoteShellArgument(dest);
  return [
    `if [ -e ${target} ] || [ -L ${target} ]; then`,
    `  KEPT=""`,
    `  if [ -f ${target} ] && [ ! -L ${target} ]; then KEPT=$(stat -f %u:%l:%d:%i ${target}) || KEPT=""; fi`,
    `  case "$KEPT" in`,
    `    ${ownerId}:1:*) ;;`,
    `    *) echo "Refusing ${dest}: it is not a root-owned regular file with one name, so the service may have written it. Pass your config with --config, or remove it." >&2; exit 1;;`,
    "  esac",
    `  KEPT_ID=\${KEPT#${ownerId}:1:}`,
    `  chflags -h uchg ${target}`,
    ...refuseUnlockedConfig(target, dest, '"$KEPT_ID"').map((line) => `  ${line}`),
    "fi",
  ];
}

function copyConfigAndKeys(): string[] {
  const ownerEnv = '"$OWNER_HOME/.config/annex/env"';
  return [
    `echo "3/6 Config in ${MAC_CONFIG_PATH}, provider keys in ${MAC_ENV_FILE}"`,
    `if [ -f "$CONFIG" ]; then`,
    `  CONFIG_COPY=$(mktemp ${CONFIG_STAGING_TEMPLATE})`,
    `  trap 'rm -f "$CONFIG_COPY"' EXIT`,
    "  trap 'exit 1' INT TERM HUP",
    `  sudo -u "$OWNER" cat -- "$CONFIG_REAL" > "$CONFIG_COPY" || { echo "Could not copy the config $CONFIG as $OWNER." >&2; exit 1; }`,
    ...publishConfig().map((line) => `  ${line}`),
    "  trap - EXIT INT TERM HUP",
    "else",
    `  echo "No config at $CONFIG, so the core keeps ${MAC_CONFIG_PATH} if there is one, else starts with defaults."`,
    ...lockKeptConfig().map((line) => `  ${line}`),
    "fi",
    `if [ ! -e ${MAC_ENV_FILE} ]; then`,
    `  if [ -f ${ownerEnv} ]; then`,
    `    (umask 077; sudo -u "$OWNER" cat ${ownerEnv} > ${MAC_ENV_FILE})`,
    "  else",
    `    (umask 077; printf '%s' ${quoteShellArgument(ENV_FILE_HEADER)} > ${MAC_ENV_FILE})`,
    "  fi",
    "fi",
    `chown root:${MAC_ACCOUNT} ${MAC_ENV_FILE}`,
    `chmod 0640 ${MAC_ENV_FILE}`,
  ];
}

function trustSharedRepositories(): string[] {
  const pattern = quoteShellArgument(join(MAC_SHARED_WORK_DIR, EVERY_REPO));
  const gitVersionPart = (group: number) => `$(printf '%s\\n' "$SERVICE_GIT" | sed -n 's/^git version \\([0-9]*\\)\\.\\([0-9]*\\).*/\\${group}/p')`;
  return [
    `SERVICE_GIT=$(${RUN_AS_SERVICE_ON_DAEMON_PATH} git --version 2>/dev/null) || SERVICE_GIT=""`,
    `if [ -z "$SERVICE_GIT" ]; then`,
    `  echo "Warning: the service finds no working git on its PATH (${DAEMON_PATH}). Apple's /usr/bin/git needs the Command Line Tools: run xcode-select --install, then run install again."`,
    "else",
    `  GIT_MAJOR=${gitVersionPart(1)}`,
    `  GIT_MINOR=${gitVersionPart(2)}`,
    `  if [ "\${GIT_MAJOR:-0}" -gt ${MIN_GIT_MAJOR} ] || { [ "\${GIT_MAJOR:-0}" -eq ${MIN_GIT_MAJOR} ] && [ "\${GIT_MINOR:-0}" -ge ${MIN_GIT_MINOR} ]; }; then`,
    `    if ! ${RUN_AS_SERVICE_ON_DAEMON_PATH} git config --global --get-all safe.directory 2>/dev/null | grep -qxF ${pattern}; then`,
    `      ${RUN_AS_SERVICE_ON_DAEMON_PATH} git config --global --add safe.directory ${pattern}`,
    "    fi",
    "  else",
    `    echo "Warning: the service runs $SERVICE_GIT, which is older than ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR}, so it cannot trust every repository in ${MAC_SHARED_WORK_DIR} at once. For each repository you add there, run this once:"`,
    `    echo "  sudo -u ${MAC_ACCOUNT} -H env HOME=${MAC_HOME} git config --global --add safe.directory ${MAC_SHARED_WORK_DIR}/<repo>"`,
    "  fi",
    "fi",
  ];
}

function refuseUnsafeSharedParents(): string[] {
  return [
    `for dir in ${SHARED_PARENTS_OWNED_BY_ROOT.join(" ")}; do`,
    `  is_real_dir_owned_by "$dir" ${ROOT_ID} || { echo "Refusing $dir: it is a link, not a folder, or not owned by root." >&2; exit 1; }`,
    "done",
  ];
}

function makeRootOwnedSharedParent(): string[] {
  return [
    `if ! ${pathExists(MAC_SHARED_PARENT)}; then mkdir -m 0755 ${MAC_SHARED_PARENT}; fi`,
    `is_real_dir_owned_by ${MAC_SHARED_PARENT} ${ROOT_ID} && is_shut_to_others ${MAC_SHARED_PARENT} || { echo "Refusing ${MAC_SHARED_PARENT}: it is a link, not a folder, not owned by root, or writable by others. Someone else may have made it; check it and move it away." >&2; exit 1; }`,
    `chown -h root:wheel ${MAC_SHARED_PARENT}`,
    `chmod -h 0755 ${MAC_SHARED_PARENT}`,
    `chmod -h -N ${MAC_SHARED_PARENT}`,
  ];
}

function grantSharedFolderRights(): string[] {
  return SHARED_FOLDER_PRINCIPALS.flatMap((principal) => [
    `chmod -h +a "${principal} allow ${SHARED_FOLDER_OWN_RIGHTS}" ${MAC_SHARED_WORK_DIR}`,
    `chmod -h +a "${principal} allow ${SHARED_FOLDER_CHILD_RIGHTS}" ${MAC_SHARED_WORK_DIR}`,
  ]);
}

function makeSharedWorkFolder(): string[] {
  const ownedAsIntended = `is_real_dir_owned_by ${MAC_SHARED_WORK_DIR} "$OWNER" ${MAC_ACCOUNT}`;
  return [
    `if ! ${pathExists(MAC_SHARED_WORK_DIR)}; then mkdir -m 0770 ${MAC_SHARED_WORK_DIR}; fi`,
    `is_real_dir_owned_by ${MAC_SHARED_WORK_DIR} "$OWNER" || is_real_dir_owned_by ${MAC_SHARED_WORK_DIR} ${ROOT_ID} || { echo "Refusing ${MAC_SHARED_WORK_DIR}: it is a link, not a folder, or owned by someone other than $OWNER." >&2; exit 1; }`,
    `chown -h "$OWNER":${MAC_ACCOUNT} ${MAC_SHARED_WORK_DIR}`,
    `chmod -h 0770 ${MAC_SHARED_WORK_DIR}`,
    `chmod -h -N ${MAC_SHARED_WORK_DIR}`,
    ...grantSharedFolderRights(),
    `${ownedAsIntended} && is_real_dir_owned_by ${MAC_SHARED_PARENT} ${ROOT_ID} || { echo "${MAC_SHARED_WORK_DIR} changed while install set it up. Check it and run install again." >&2; exit 1; }`,
  ];
}

function makeSharedFolder(): string[] {
  return [
    `echo "4/6 Making the shared folder ${MAC_SHARED_WORK_DIR} for you and the service"`,
    ...refuseUnsafeSharedParents(),
    ...makeRootOwnedSharedParent(),
    ...makeSharedWorkFolder(),
    ...trustSharedRepositories(),
  ];
}

function startService(plist: string): string[] {
  return [
    `echo "5/6 Starting ${LAUNCHD_LABEL} as ${MAC_ACCOUNT}"`,
    `cat > ${PLIST_STAGING_PATH} <<'${PLIST_END_MARKER}'`,
    plist.trimEnd(),
    PLIST_END_MARKER,
    `chown root:wheel ${PLIST_STAGING_PATH}`,
    `chmod 0644 ${PLIST_STAGING_PATH}`,
    `plutil -lint ${PLIST_STAGING_PATH} >/dev/null`,
    `mv -f ${PLIST_STAGING_PATH} ${MAC_DAEMON_PATH}`,
    `launchctl bootout system/${LAUNCHD_LABEL} 2>/dev/null || true`,
    ...waitForUnload(),
    `launchctl enable system/${LAUNCHD_LABEL}`,
    `launchctl bootstrap system ${MAC_DAEMON_PATH}`,
    `launchctl kickstart -k system/${LAUNCHD_LABEL}`,
  ];
}

function refuseLinkedToken(): string[] {
  const quoted = quoteShellArgument(MAC_TOKEN_PATH);
  return [
    `if [ -L ${quoted} ] || { [ -e ${quoted} ] && [ ! -f ${quoted} ]; }; then`,
    `  echo "Refusing to copy ${MAC_TOKEN_PATH}: it is a link or not a regular file." >&2; exit 1`,
    "fi",
  ];
}

function handOverToken(): string[] {
  const copy = `"$OWNER_HOME/${OWNER_TOKEN_COPY}"`;
  const copyInMessage = `$OWNER_HOME/${OWNER_TOKEN_COPY}`;
  return [
    `echo "6/6 Giving $OWNER a copy of the owner token"`,
    "waited=0",
    `while ! curl -fsS -m 2 -o /dev/null ${HEALTH_URL} 2>/dev/null && [ "$waited" -lt ${HEALTH_WAIT_SECONDS} ]; do sleep 1; waited=$((waited + 1)); done`,
    "waited=0",
    `while [ ! -s ${MAC_TOKEN_PATH} ] && [ "$waited" -lt ${TOKEN_WAIT_SECONDS} ]; do sleep 1; waited=$((waited + 1)); done`,
    `${DAEMON_IS_RUNNING} || { echo "The service is not running. See: ${MAC_LOG_FILE}" >&2; exit 1; }`,
    ...refuseLinkedToken(),
    `if [ -s ${MAC_TOKEN_PATH} ]; then`,
    `  sudo -u "$OWNER" mkdir -p "$OWNER_HOME/.config/annex"`,
    `  ${RUN_AS_SERVICE} cat ${MAC_TOKEN_PATH} | sudo -u "$OWNER" sh -c 'umask 077; rm -f "$1"; cat > "$1"' annex-token ${copy}`,
    `  [ -s ${copy} ] || { echo "Could not copy the owner token to ${copyInMessage}." >&2; exit 1; }`,
    `  echo "Done. The core runs as ${MAC_ACCOUNT}, and annex on this machine finds the token in ${copyInMessage}."`,
    "else",
    `  echo "Done, but there is no owner token at ${MAC_TOKEN_PATH}: your config turns auth off or moves dataDir. Copy the token by hand if it has one."`,
    "fi",
    `echo "Logs: ${MAC_LOG_FILE}"`,
  ];
}

function refuseControlCharactersIn(host: ServiceHost): void {
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["home folder", host.home]] as const) {
    refuseControlCharacters(what, value);
  }
}

export function buildMacInstallScript(host: ServiceHost, owner: string, source: string, config: string, options: SystemInstallOptions): string {
  refuseControlCharactersIn(host);
  const nodePath = daemonNodePath(host);
  return [
    ...scriptHeader(owner),
    ...folderCheckFunctions(),
    `SOURCE=${quoteShellArgument(source)}`,
    `CONFIG=${quoteShellArgument(config)}`,
    `NODE=${quoteShellArgument(host.nodePath)}`,
    `[ -f "$SOURCE/packages/core/dist/main.js" ] || { echo "The core is not built: run npm run build in $SOURCE first." >&2; exit 1; }`,
    ...refuseMissingLibraries(),
    ...refuseOtherServices(),
    ...refuseUnsafeConfig(),
    ...(options.force ? [] : [...refuseForeignPlist("exists and was not made by annex install. Move it away, or use --force."), ...refuseForeignAccount()]),
    ...refuseUnsafeProgramParent(),
    ...refuseForeignProgram(),
    ...makeAccount(),
    ...copyProgram(nodePath === MAC_NODE_COPY, nodePath),
    ...makeLogFile(),
    ...copyConfigAndKeys(),
    ...makeSharedFolder(),
    ...startService(buildMacDaemonPlist(nodePath)),
    ...handOverToken(),
    "",
  ].join("\n");
}

function refusePurgeOfForeignAccount(): string[] {
  return [
    `if ${ACCOUNT_EXISTS} && [ ! -f ${INSTALL_MARKER} ]; then`,
    `  echo "The ${MAC_ACCOUNT} account or group, ${MAC_HOME}, ${MAC_CONFIG_DIR} or ${MAC_LOG_DIR} was not made by annex install (there is no ${INSTALL_MARKER}), so --purge leaves them. Nothing was changed." >&2; exit 1`,
    "fi",
  ];
}

function deleteDirectoryRecord(kind: "Users" | "Groups"): string {
  const record = `/${kind}/${MAC_ACCOUNT}`;
  return `if dscl . -read ${record} >/dev/null 2>&1; then dscl . -delete ${record} || { echo "macOS refused to delete ${record}. The data folders were kept so you can run --purge again. Try it from Terminal on the Mac itself, or run: sudo sysadminctl -deleteUser ${MAC_ACCOUNT}" >&2; exit 1; }; fi`;
}

function purgeAccount(): string[] {
  return [
    `echo "Removing the ${MAC_ACCOUNT} account, ${MAC_HOME}, ${MAC_CONFIG_DIR} and ${MAC_LOG_DIR}"`,
    deleteDirectoryRecord("Users"),
    deleteDirectoryRecord("Groups"),
    ...[MAC_HOME, MAC_LOG_DIR].map((dir) => `if [ -e ${dir} ]; then chflags -R ${CLEAR_LOCK_FLAGS} ${dir}; fi`),
    `rm -rf ${MAC_HOME} ${MAC_CONFIG_DIR} ${MAC_LOG_DIR}`,
    `echo "Kept ${MAC_SHARED_WORK_DIR}: it holds your work. Its files keep access entries for the removed account; if you install again, give the new account access as shown under After --purge and a new install in docs/SERVICE.md."`,
  ];
}

function keepAccount(): string[] {
  return [
    `echo "Kept the ${MAC_ACCOUNT} account, its data in ${MAC_HOME}, ${MAC_ENV_FILE}, ${MAC_LOG_DIR} and ${MAC_SHARED_WORK_DIR}. Use --purge to remove all but the shared folder."`,
  ];
}

function removeProgram(): string[] {
  return [STAGING_DIR, MAC_PROGRAM_DIR].map(
    (dir) => `if [ -f ${join(dir, MARKER_NAME)} ]; then rm -rf ${dir}; elif [ -e ${dir} ]; then echo "Left ${dir}: annex install did not make it."; fi`,
  );
}

export function buildMacUninstallScript(owner: string, options: SystemUninstallOptions): string {
  return [
    ...scriptHeader(owner),
    ...refuseForeignPlist("was not made by annex install, so it was left alone."),
    ...(options.purge ? refusePurgeOfForeignAccount() : []),
    `echo "Stopping and removing ${LAUNCHD_LABEL} and ${MAC_PROGRAM_DIR}"`,
    `launchctl bootout system/${LAUNCHD_LABEL} 2>/dev/null || true`,
    `rm -f ${MAC_DAEMON_PATH}`,
    ...waitForUnload(),
    `if id -u ${MAC_ACCOUNT} >/dev/null 2>&1; then`,
    ...stopEveryServiceProcess().map((line) => `  ${line}`),
    "fi",
    ...removeProgram(),
    `sudo -u "$OWNER" rm -f "$OWNER_HOME/${OWNER_TOKEN_COPY}"`,
    ...(options.purge ? purgeAccount() : keepAccount()),
    "",
  ].join("\n");
}
