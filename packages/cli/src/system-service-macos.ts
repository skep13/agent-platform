import { posix } from "node:path";
import {
  ENV_FILE_HEADER,
  LAUNCHD_LABEL,
  SOURCE_ENV_AND_RUN,
  SYSTEM_LAUNCH_DAEMON_PATH,
  escapeXml,
  quoteShellArgument,
  refuseControlCharacters,
  type ServiceHost,
} from "./install.js";
import type { SystemInstallOptions, SystemUninstallOptions } from "./system-service.js";

const { join } = posix;

export const MAC_ACCOUNT = "_annex";
export const MAC_HOME = "/var/lib/annex";
export const MAC_DAEMON_PATH = SYSTEM_LAUNCH_DAEMON_PATH;
export const MAC_SHARED_WORK_DIR = "/Users/Shared/annex-work";
const MAC_PROGRAM_DIR = "/opt/annex";
const MAC_CONFIG_DIR = "/etc/annex";
const MAC_ENV_FILE = join(MAC_CONFIG_DIR, "env");
const MAC_LOG_DIR = "/var/log/annex";
const MAC_LOG_FILE = join(MAC_LOG_DIR, "annex.log");
const MAC_CONFIG_PATH = join(MAC_HOME, "config.yaml");
const MAC_TOKEN_PATH = join(MAC_HOME, "data", "owner-token");
const MAC_NODE_COPY = join(MAC_PROGRAM_DIR, "bin", "node");
const MAC_CORE_PATH = join(MAC_PROGRAM_DIR, "packages", "core", "dist", "main.js");
const MARKER_NAME = ".annex-install";
const INSTALL_MARKER = join(MAC_CONFIG_DIR, MARKER_NAME);
const INSTALL_MARKER_TEXT = `Made by annex install. While this file is here, annex uninstall --system --purge removes the ${MAC_ACCOUNT} account, ${MAC_HOME}, ${MAC_CONFIG_DIR} and ${MAC_LOG_DIR}.`;
const STAGING_DIR = `${MAC_PROGRAM_DIR}.new`;
const PLIST_STAGING_PATH = `${MAC_DAEMON_PATH}.tmp`;
const PLIST_END_MARKER = "ANNEX_PLIST_END";
const NOLOGIN_SHELL = "/usr/bin/false";
const ACCOUNT_DESCRIPTION = "Annex service";
const FIRST_ROLE_ID = 300;
const FIRST_NORMAL_USER_ID = 500;
const OWNER_TOKEN_COPY = join(".config", "annex", "owner-token");
const OWNER_LAUNCH_AGENT = join("Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const SCRIPT_DAEMON_PATH = "/Library/LaunchDaemons/com.annex.core.plist";
const HIDDEN_FROM_SERVICE = ["/Users/", "/var/root/", "/private/var/root/"];
const SHARED_USERS_FOLDER = "/Users/Shared/";
const DAEMON_PATH = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";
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
const SHARED_FOLDER_RIGHTS = "list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,read,write,append,execute,delete,file_inherit,directory_inherit";
const ACCOUNT_EXISTS = `{ id -u ${MAC_ACCOUNT} >/dev/null 2>&1 || [ -e ${MAC_HOME} ] || [ -e ${MAC_CONFIG_DIR} ]; }`;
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

function scriptHeader(owner: string): string[] {
  return [
    "#!/bin/sh",
    "set -eu",
    `OWNER=${quoteShellArgument(owner)}`,
    `[ "$(id -u)" = 0 ] || { echo "Run this as root, for example piped into sudo sh." >&2; exit 1; }`,
    "cd /",
    `id -u "$OWNER" >/dev/null 2>&1 || { echo "There is no user $OWNER." >&2; exit 1; }`,
    `OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory | sed 's/^NFSHomeDirectory: //')`,
  ];
}

export function freeIdLines(): string[] {
  return [
    `ANNEX_ID=${FIRST_ROLE_ID}`,
    "USED_IDS=$({ dscl . -list /Users UniqueID; dscl . -list /Groups PrimaryGroupID; } | awk '{print $NF}')",
    `while printf '%s\\n' "$USED_IDS" | grep -qx "$ANNEX_ID"; do ANNEX_ID=$((ANNEX_ID + 1)); done`,
    `[ "$ANNEX_ID" -lt ${FIRST_NORMAL_USER_ID} ] || { echo "No free account id between ${FIRST_ROLE_ID} and ${FIRST_NORMAL_USER_ID - 1}." >&2; exit 1; }`,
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
    `  echo "An ${MAC_ACCOUNT} account, ${MAC_HOME} or ${MAC_CONFIG_DIR} exists and was not made by annex install. Check it, then use --force to take it over." >&2; exit 1`,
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

function refuseUnsafeConfig(): string[] {
  return [
    `if [ -L "$CONFIG" ] || { [ -e "$CONFIG" ] && [ ! -f "$CONFIG" ]; }; then`,
    `  echo "Refusing the config $CONFIG: it is a link or not a regular file. Pass the file itself with --config." >&2; exit 1`,
    "fi",
    `CONFIG_REAL=""`,
    `CONFIG_DIR_REAL=$(cd -P -- "$(dirname -- "$CONFIG")" 2>/dev/null && pwd -P) || CONFIG_DIR_REAL=""`,
    `if [ -n "$CONFIG_DIR_REAL" ]; then CONFIG_REAL="$CONFIG_DIR_REAL/$(basename -- "$CONFIG")"; fi`,
    `case "$CONFIG_REAL/" in`,
    `  "${MAC_SHARED_WORK_DIR}"/${EVERY_REPO})`,
    `    echo "Refusing the config $CONFIG: it is in ${MAC_SHARED_WORK_DIR}, where the service can change it. Keep it outside that folder." >&2; exit 1;;`,
    "esac",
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
    `install -d -o ${MAC_ACCOUNT} -g ${MAC_ACCOUNT} -m 0750 ${MAC_LOG_DIR}`,
    `install -d -o root -g wheel -m 0755 ${MAC_CONFIG_DIR}`,
    `[ -f ${INSTALL_MARKER} ] || printf '%s\\n' ${quoteShellArgument(INSTALL_MARKER_TEXT)} > ${INSTALL_MARKER}`,
  ];
}

function waitForUnload(): string[] {
  return [
    "waited=0",
    `while launchctl print system/${LAUNCHD_LABEL} >/dev/null 2>&1 && [ "$waited" -lt ${UNLOAD_WAIT_SECONDS} ]; do sleep 1; waited=$((waited + 1)); done`,
  ];
}

function copyProgram(copyNode: boolean): string[] {
  const core = join(STAGING_DIR, "packages", "core");
  return [
    `echo "2/6 Copying the built program to ${MAC_PROGRAM_DIR}"`,
    `rm -rf ${STAGING_DIR}`,
    `mkdir -p ${core}`,
    `touch ${join(STAGING_DIR, MARKER_NAME)}`,
    `cp -a "$SOURCE/package.json" "$SOURCE/node_modules" ${STAGING_DIR}/`,
    `cp -a "$SOURCE/packages/core/package.json" "$SOURCE/packages/core/dist" ${core}/`,
    `if [ -d "$SOURCE/packages/core/node_modules" ]; then cp -a "$SOURCE/packages/core/node_modules" ${core}/; fi`,
    `if [ -d "$SOURCE/apps/web/dist" ]; then mkdir -p ${STAGING_DIR}/apps/web && cp -a "$SOURCE/apps/web/dist" ${STAGING_DIR}/apps/web/; fi`,
    ...(copyNode ? [`mkdir -p ${STAGING_DIR}/bin`, `cp "$NODE" ${STAGING_DIR}/bin/node`] : []),
    `chown -R root:wheel ${STAGING_DIR}`,
    `chmod -R u+rwX,go+rX,go-w ${STAGING_DIR}`,
    `launchctl bootout system/${LAUNCHD_LABEL} 2>/dev/null || true`,
    ...waitForUnload(),
    `rm -rf ${MAC_PROGRAM_DIR}`,
    `mv ${STAGING_DIR} ${MAC_PROGRAM_DIR}`,
  ];
}

function copyConfigAndKeys(): string[] {
  const ownerEnv = '"$OWNER_HOME/.config/annex/env"';
  return [
    `echo "3/6 Config in ${MAC_CONFIG_PATH}, provider keys in ${MAC_ENV_FILE}"`,
    `if [ -f "$CONFIG" ]; then`,
    `  CONFIG_COPY=$(mktemp ${join(MAC_CONFIG_DIR, "config.XXXXXX")})`,
    `  trap 'rm -f "$CONFIG_COPY"' EXIT`,
    "  trap 'exit 1' INT TERM HUP",
    `  sudo -u "$OWNER" cat -- "$CONFIG_REAL" > "$CONFIG_COPY" || { echo "Could not copy the config $CONFIG as $OWNER." >&2; exit 1; }`,
    `  install -o root -g ${MAC_ACCOUNT} -m 0640 "$CONFIG_COPY" ${MAC_CONFIG_PATH}`,
    `  rm -f "$CONFIG_COPY"`,
    "  trap - EXIT INT TERM HUP",
    "else",
    `  echo "No config at $CONFIG, so the core keeps ${MAC_CONFIG_PATH} if there is one, else starts with defaults."`,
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
  const gitVersionPart = (group: number) => `$(git --version | sed -n 's/^git version \\([0-9]*\\)\\.\\([0-9]*\\).*/\\${group}/p')`;
  return [
    "if command -v git >/dev/null 2>&1; then",
    `  GIT_MAJOR=${gitVersionPart(1)}`,
    `  GIT_MINOR=${gitVersionPart(2)}`,
    `  if [ "\${GIT_MAJOR:-0}" -gt ${MIN_GIT_MAJOR} ] || { [ "\${GIT_MAJOR:-0}" -eq ${MIN_GIT_MAJOR} ] && [ "\${GIT_MINOR:-0}" -ge ${MIN_GIT_MINOR} ]; }; then`,
    `    if ! ${RUN_AS_SERVICE} git config --global --get-all safe.directory 2>/dev/null | grep -qxF ${pattern}; then`,
    `      ${RUN_AS_SERVICE} git config --global --add safe.directory ${pattern}`,
    "    fi",
    "  else",
    `    echo "Warning: $(git --version) is older than ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR}, so the service cannot trust every repository in ${MAC_SHARED_WORK_DIR} at once. For each repository you add there, run:"`,
    `    echo "  ${RUN_AS_SERVICE} git config --global --add safe.directory ${MAC_SHARED_WORK_DIR}/<repo>"`,
    "  fi",
    "fi",
  ];
}

function grantSharedFolderRights(principal: string): string[] {
  return [
    `if ! ls -led ${MAC_SHARED_WORK_DIR} | grep -q "${principal} allow"; then`,
    `  chmod +a "${principal} allow ${SHARED_FOLDER_RIGHTS}" ${MAC_SHARED_WORK_DIR}`,
    "fi",
  ];
}

function makeSharedFolder(): string[] {
  return [
    `echo "4/6 Making the shared folder ${MAC_SHARED_WORK_DIR} for you and the service"`,
    `install -d -o "$OWNER" -g ${MAC_ACCOUNT} -m 0770 ${MAC_SHARED_WORK_DIR}`,
    ...grantSharedFolderRights(`group:${MAC_ACCOUNT}`),
    ...grantSharedFolderRights("user:$OWNER"),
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
    `launchctl bootstrap system ${MAC_DAEMON_PATH}`,
    `launchctl enable system/${LAUNCHD_LABEL}`,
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
    `SOURCE=${quoteShellArgument(source)}`,
    `CONFIG=${quoteShellArgument(config)}`,
    `NODE=${quoteShellArgument(host.nodePath)}`,
    `[ -f "$SOURCE/packages/core/dist/main.js" ] || { echo "The core is not built: run npm run build in $SOURCE first." >&2; exit 1; }`,
    ...refuseOtherServices(),
    ...refuseUnsafeConfig(),
    ...(options.force ? [] : [...refuseForeignPlist("exists and was not made by annex install. Move it away, or use --force."), ...refuseForeignAccount()]),
    ...refuseForeignProgram(),
    ...makeAccount(),
    ...copyProgram(nodePath === MAC_NODE_COPY),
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
    `  echo "The ${MAC_ACCOUNT} account, ${MAC_HOME} or ${MAC_CONFIG_DIR} was not made by annex install (there is no ${INSTALL_MARKER}), so --purge leaves them. Nothing was changed." >&2; exit 1`,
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
    `rm -rf ${MAC_HOME} ${MAC_CONFIG_DIR} ${MAC_LOG_DIR}`,
    `echo "Kept ${MAC_SHARED_WORK_DIR}: it holds your work. Its access list entry for the service now shows a numeric id."`,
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
    `if [ -e ${MAC_DAEMON_PATH} ]; then`,
    `  launchctl bootout system/${LAUNCHD_LABEL} 2>/dev/null || true`,
    `  rm -f ${MAC_DAEMON_PATH}`,
    "fi",
    ...waitForUnload(),
    ...removeProgram(),
    `rm -f "$OWNER_HOME/${OWNER_TOKEN_COPY}"`,
    ...(options.purge ? purgeAccount() : keepAccount()),
    "",
  ].join("\n");
}
