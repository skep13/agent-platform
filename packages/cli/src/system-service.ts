import { existsSync } from "node:fs";
import { posix } from "node:path";
import { RequestError, UsageError } from "./errors.js";
import {
  ENV_FILE_HEADER,
  chooseConfigPath,
  launchAgentPath,
  manualStartMessage,
  quoteShellArgument,
  quoteSystemd,
  quoteSystemdEnvironment,
  refuseControlCharacters,
  SYSTEM_UNIT_PATH,
  SYSTEMD_UNIT_NAME,
  type ServiceHost,
} from "./install.js";

const { dirname, join } = posix;

const SYSTEM_ACCOUNT = "annex";
export const SYSTEM_HOME = "/var/lib/annex";
const SYSTEM_PROGRAM_DIR = "/opt/annex";
const SYSTEM_CONFIG_DIR = "/etc/annex";
const SYSTEM_ENV_FILE = join(SYSTEM_CONFIG_DIR, "env");
const SYSTEM_UNIT_NAME = SYSTEMD_UNIT_NAME;
export const SHARED_WORK_DIR = "/srv/annex-work";
const SYSTEM_CONFIG_PATH = join(SYSTEM_HOME, "config.yaml");
const SYSTEM_TOKEN_PATH = join(SYSTEM_HOME, "data", "owner-token");
const SYSTEM_DESCRIPTION = "Annex job runner, own account";
const OWNER_TOKEN_COPY = join(".config", "annex", "owner-token");

const SYSTEM_NODE_COPY = join(SYSTEM_PROGRAM_DIR, "bin", "node");
const SYSTEM_CORE_PATH = join(SYSTEM_PROGRAM_DIR, "packages", "core", "dist", "main.js");
const MARKER_NAME = ".annex-install";
const USER_UNIT_SUBDIR = join("systemd", "user");
const OWNER_DEFAULT_CONFIG_HOME = '"$OWNER_HOME/.config"';
const MAX_LINKS_IN_CONFIG_PATH = 40;
const CTENO_USER_UNIT_NAME = "cteno.service";
const CONFIG_STAGING_TEMPLATE = join(SYSTEM_CONFIG_DIR, "config.XXXXXX");
const INSTALL_MARKER = join(SYSTEM_CONFIG_DIR, MARKER_NAME);
const INSTALL_MARKER_TEXT = "Made by annex install. While this file is here, annex uninstall --system --purge removes the annex account, /var/lib/annex and /etc/annex.";
const STAGING_DIR = `${SYSTEM_PROGRAM_DIR}.new`;
const NOLOGIN_SHELL = "/usr/sbin/nologin";
const HIDDEN_FROM_SERVICE = ["/home/", "/root/", "/run/user/"];
const TOKEN_WAIT_SECONDS = 30;
const RESTART_DELAY_SECONDS = 5;
const START_LIMIT_INTERVAL_SECONDS = 60;
const START_LIMIT_BURST = 5;
const UNIT_END_MARKER = "ANNEX_UNIT_END";
const USER_NAME = /^[a-z_][a-z0-9_.-]*\$?$/i;
const MACOS_SCRIPT = join("scripts", "move-core-to-agent.sh");
const EVERY_REPO = "*";
const MIN_GIT_MAJOR = 2;
const MIN_GIT_MINOR = 46;
const RUN_AS_SERVICE = `runuser -u ${SYSTEM_ACCOUNT} -- env HOME=${SYSTEM_HOME}`;

export interface SystemInstallOptions {
  print: boolean;
  force: boolean;
  config?: string;
}

export interface SystemUninstallOptions {
  print: boolean;
  purge: boolean;
}

function repoRoot(host: ServiceHost): string {
  return dirname(dirname(dirname(dirname(host.corePath))));
}

function serviceOwner(host: ServiceHost): string {
  const name = (host.uid === 0 ? host.env.SUDO_USER : host.env.USER || host.env.LOGNAME)?.trim();
  if (!name || name === "root") {
    throw new UsageError("Cannot tell who owns this install. Run it with sudo from your own account, or with --print as yourself.");
  }
  if (!USER_NAME.test(name)) throw new UsageError(`"${name}" is not a user name annex install can use`);
  return name;
}

function isHiddenFromService(path: string, home: string): boolean {
  return HIDDEN_FROM_SERVICE.some((prefix) => path.startsWith(prefix)) || path.startsWith(`${home}/`);
}

function systemNodePath(host: ServiceHost): string {
  return isHiddenFromService(host.nodePath, host.home) ? SYSTEM_NODE_COPY : host.nodePath;
}

export function buildSystemUnit(nodePath: string): string {
  return [
    "[Unit]",
    `Description=${SYSTEM_DESCRIPTION}`,
    "After=network-online.target",
    "Wants=network-online.target",
    `StartLimitIntervalSec=${START_LIMIT_INTERVAL_SECONDS}`,
    `StartLimitBurst=${START_LIMIT_BURST}`,
    "",
    "[Service]",
    "Type=simple",
    `User=${SYSTEM_ACCOUNT}`,
    `Group=${SYSTEM_ACCOUNT}`,
    `WorkingDirectory=${SYSTEM_HOME}`,
    `Environment=${quoteSystemdEnvironment(`AGENT_PLATFORM_CONFIG=${SYSTEM_CONFIG_PATH}`)}`,
    `EnvironmentFile=-${SYSTEM_ENV_FILE}`,
    `ExecStart=${quoteSystemd(nodePath)} ${quoteSystemd(SYSTEM_CORE_PATH)}`,
    "Restart=on-failure",
    `RestartSec=${RESTART_DELAY_SECONDS}`,
    "UMask=0007",
    `ReadWritePaths=${SYSTEM_HOME} -${SHARED_WORK_DIR}`,
    `ReadOnlyPaths=-${SYSTEM_CONFIG_PATH}`,
    "NoNewPrivileges=yes",
    "ProtectSystem=strict",
    "ProtectHome=yes",
    "PrivateTmp=yes",
    "PrivateDevices=yes",
    "ProtectKernelTunables=yes",
    "ProtectKernelModules=yes",
    "ProtectKernelLogs=yes",
    "ProtectControlGroups=yes",
    "ProtectClock=yes",
    "ProtectHostname=yes",
    "ProtectProc=invisible",
    "RestrictRealtime=yes",
    "RestrictNamespaces=user mnt pid net ipc uts cgroup",
    "LockPersonality=yes",
    "RemoveIPC=yes",
    "CapabilityBoundingSet=",
    "AmbientCapabilities=",
    "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
    "SystemCallArchitectures=native",
    "SystemCallFilter=@system-service @mount",
    "SystemCallErrorNumber=EPERM",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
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
    `OWNER_HOME=$(getent passwd "$OWNER" | cut -d: -f6)`,
    `OWNER_GROUP=$(id -gn "$OWNER")`,
  ];
}

const ACCOUNT_EXISTS = `{ id -u ${SYSTEM_ACCOUNT} >/dev/null 2>&1 || [ -e ${SYSTEM_HOME} ] || [ -e ${SYSTEM_CONFIG_DIR} ]; }`;

function refuseForeignUnit(): string[] {
  return [
    `if [ -e ${SYSTEM_UNIT_PATH} ] && ! grep -qx ${quoteShellArgument(`Description=${SYSTEM_DESCRIPTION}`)} ${SYSTEM_UNIT_PATH}; then`,
    `  echo "${SYSTEM_UNIT_PATH} exists and was not made by annex install. Move it away, or use --force." >&2; exit 1`,
    "fi",
  ];
}

function refuseForeignAccount(): string[] {
  return [
    `if ${ACCOUNT_EXISTS} && [ ! -f ${INSTALL_MARKER} ]; then`,
    `  echo "An ${SYSTEM_ACCOUNT} account, ${SYSTEM_HOME} or ${SYSTEM_CONFIG_DIR} exists and was not made by annex install. Check it, then use --force to take it over." >&2; exit 1`,
    "fi",
  ];
}

function refuseForeignProgram(): string[] {
  return [STAGING_DIR, SYSTEM_PROGRAM_DIR].flatMap((dir) => [
    `if [ -e ${dir} ] && [ ! -f ${join(dir, MARKER_NAME)} ]; then`,
    `  echo "${dir} exists and was not made by annex install. Move it away first." >&2; exit 1`,
    "fi",
  ]);
}

export function refusePerUserServices(configHomes: string[] = [OWNER_DEFAULT_CONFIG_HOME]): string[] {
  return configHomes.flatMap((configHome) => [
    `unit_dir=${configHome}/${USER_UNIT_SUBDIR}`,
    `if [ -e "$unit_dir/${SYSTEM_UNIT_NAME}" ] || [ -L "$unit_dir/${SYSTEM_UNIT_NAME}" ]; then`,
    `  echo "$OWNER still has the per-user service ($unit_dir/${SYSTEM_UNIT_NAME}), which takes the same port. Run annex uninstall as $OWNER first." >&2; exit 1`,
    "fi",
    `if [ -e "$unit_dir/${CTENO_USER_UNIT_NAME}" ] || [ -L "$unit_dir/${CTENO_USER_UNIT_NAME}" ]; then`,
    `  echo "$OWNER still has the per-user service from when Annex was called Cteno ($unit_dir/${CTENO_USER_UNIT_NAME}), which takes the same port. As $OWNER, run: systemctl --user disable --now ${CTENO_USER_UNIT_NAME}, remove that file, then systemctl --user daemon-reload" >&2; exit 1`,
    "fi",
  ]);
}

function ownerConfigHomes(host: ServiceHost): string[] {
  const xdg = host.env.XDG_CONFIG_HOME?.trim();
  if (!xdg || !xdg.startsWith("/")) return [OWNER_DEFAULT_CONFIG_HOME];
  refuseControlCharacters("XDG_CONFIG_HOME", xdg);
  return [OWNER_DEFAULT_CONFIG_HOME, quoteShellArgument(xdg)];
}

export function refuseUnsafeConfig(sharedDir = SHARED_WORK_DIR): string[] {
  return [
    `if [ -L "$CONFIG" ] || { [ -e "$CONFIG" ] && [ ! -f "$CONFIG" ]; }; then`,
    `  echo "Refusing the config $CONFIG: it is a link or not a regular file. Pass the file itself with --config." >&2; exit 1`,
    "fi",
    `if ! CONFIG_REAL=$(realpath -m -- "$CONFIG" 2>/dev/null) || [ -z "$CONFIG_REAL" ]; then`,
    `  echo "Refusing the config $CONFIG: realpath -m could not resolve it (is coreutils realpath installed?)." >&2; exit 1`,
    "fi",
    `case "$CONFIG_REAL/" in`,
    `  ${quoteShellArgument(sharedDir)}/${EVERY_REPO})`,
    `    echo "Refusing the config $CONFIG: it is in ${sharedDir}, where the service can change it. Keep it outside that folder." >&2; exit 1;;`,
    "esac",
  ];
}

export const CONFIG_READER = [
  'config=$1; shared=$2',
  'shared_real=$(cd -P -- "$shared" 2>/dev/null && pwd -P) || shared_real=$shared',
  'refuse() { echo "Refusing the config $config: $1" >&2; exit 1; }',
  `in_shared() { case "$1/" in "$shared"/${EVERY_REPO}|"$shared_real"/${EVERY_REPO}) return 0;; esac; return 1; }`,
  'case "$config" in /*) ;; *) refuse "the path is not absolute.";; esac',
  'walked=""; rest=${config#/}; links=0',
  'while [ -n "$rest" ]; do',
  '  part=${rest%%/*}',
  '  case "$rest" in */*) rest=${rest#*/};; *) rest="";; esac',
  '  case "$part" in ""|.) continue;; ..) walked=${walked%/*}; continue;; esac',
  '  step="$walked/$part"',
  '  in_shared "$step" && refuse "its path passes through $shared, where the service can change the links."',
  '  if [ -L "$step" ]; then',
  '    links=$((links + 1))',
  `    [ "$links" -le ${MAX_LINKS_IN_CONFIG_PATH} ] || refuse "its path has more than ${MAX_LINKS_IN_CONFIG_PATH} links."`,
  '    target=$(readlink -- "$step") && [ -n "$target" ] || refuse "cannot read the link $step."',
  '    case "$target" in /*) walked="";; esac',
  '    rest="${target#/}${rest:+/$rest}"',
  '  else',
  '    walked=$step',
  '  fi',
  'done',
  'exec 3< "$1"',
  'target=$(readlink /proc/self/fd/3) || { echo "Cannot tell which file the config $1 opened." >&2; exit 1; }',
  '[ "$target" = "$walked" ] || refuse "it opens $target, not $walked, which the walk checked."',
  '[ -f /proc/self/fd/3 ] || { echo "Refusing the config $1: it is not a regular file." >&2; exit 1; }',
  `case "$target/" in "$2"/${EVERY_REPO}) echo "Refusing the config $1: it opens $target, in $2, where the service can change it." >&2; exit 1;; esac`,
  "exec cat <&3",
].join("\n");

function refuseForeignFiles(force: boolean): string[] {
  return [...(force ? [] : [...refuseForeignUnit(), ...refuseForeignAccount()]), ...refuseForeignProgram()];
}

function makeAccount(): string[] {
  return [
    `echo "1/6 Making the ${SYSTEM_ACCOUNT} account (no login shell, home ${SYSTEM_HOME})"`,
    `getent group ${SYSTEM_ACCOUNT} >/dev/null || groupadd --system ${SYSTEM_ACCOUNT}`,
    `id -u ${SYSTEM_ACCOUNT} >/dev/null 2>&1 || useradd --system --gid ${SYSTEM_ACCOUNT} --home-dir ${SYSTEM_HOME} --no-create-home --shell ${NOLOGIN_SHELL} --comment 'Annex service' ${SYSTEM_ACCOUNT}`,
    `install -d -o ${SYSTEM_ACCOUNT} -g ${SYSTEM_ACCOUNT} -m 0700 ${SYSTEM_HOME}`,
    `install -d -m 0755 ${SYSTEM_CONFIG_DIR}`,
    `[ -f ${INSTALL_MARKER} ] || printf '%s\\n' ${quoteShellArgument(INSTALL_MARKER_TEXT)} > ${INSTALL_MARKER}`,
  ];
}

function copyProgram(copyNode: boolean): string[] {
  const core = join(STAGING_DIR, "packages", "core");
  return [
    `echo "2/6 Copying the built program to ${SYSTEM_PROGRAM_DIR}"`,
    `rm -rf ${STAGING_DIR}`,
    `mkdir -p ${core}`,
    `touch ${join(STAGING_DIR, MARKER_NAME)}`,
    `cp -a "$SOURCE/package.json" "$SOURCE/node_modules" ${STAGING_DIR}/`,
    `cp -a "$SOURCE/packages/core/package.json" "$SOURCE/packages/core/dist" ${core}/`,
    `if [ -d "$SOURCE/packages/core/node_modules" ]; then cp -a "$SOURCE/packages/core/node_modules" ${core}/; fi`,
    `if [ -d "$SOURCE/apps/web/dist" ]; then mkdir -p ${STAGING_DIR}/apps/web && cp -a "$SOURCE/apps/web/dist" ${STAGING_DIR}/apps/web/; fi`,
    ...(copyNode ? [`mkdir -p ${STAGING_DIR}/bin`, `cp "$NODE" ${STAGING_DIR}/bin/node`] : []),
    `chown -R root:root ${STAGING_DIR}`,
    `chmod -R u+rwX,go+rX,go-w ${STAGING_DIR}`,
    `systemctl stop ${SYSTEM_UNIT_NAME} 2>/dev/null || true`,
    `rm -rf ${SYSTEM_PROGRAM_DIR}`,
    `mv ${STAGING_DIR} ${SYSTEM_PROGRAM_DIR}`,
  ];
}

function copyConfigAndKeys(): string[] {
  return [
    `echo "3/6 Config in ${SYSTEM_CONFIG_PATH}, provider keys in ${SYSTEM_ENV_FILE}"`,
    `if [ -f "$CONFIG" ]; then`,
    `  CONFIG_COPY=$(mktemp ${CONFIG_STAGING_TEMPLATE})`,
    `  trap 'rm -f "$CONFIG_COPY"' EXIT`,
    "  trap 'exit 1' INT TERM HUP",
    `  runuser -u "$OWNER" -- sh -c ${quoteShellArgument(CONFIG_READER)} annex-config "$CONFIG" ${quoteShellArgument(SHARED_WORK_DIR)} > "$CONFIG_COPY" || { echo "Could not copy the config $CONFIG as $OWNER." >&2; exit 1; }`,
    `  install -o root -g ${SYSTEM_ACCOUNT} -m 0640 "$CONFIG_COPY" ${SYSTEM_CONFIG_PATH}`,
    `  rm -f "$CONFIG_COPY"`,
    "  trap - EXIT INT TERM HUP",
    "else",
    `  echo "No config at $CONFIG, so the core keeps ${SYSTEM_CONFIG_PATH} if there is one, else starts with defaults."`,
    "fi",
    `if [ ! -e ${SYSTEM_ENV_FILE} ]; then`,
    `  if [ -f "$OWNER_HOME/.config/annex/env" ]; then`,
    `    (umask 077; runuser -u "$OWNER" -- cat "$OWNER_HOME/.config/annex/env" > ${SYSTEM_ENV_FILE})`,
    "  else",
    `    (umask 077; printf '%s' ${quoteShellArgument(ENV_FILE_HEADER)} > ${SYSTEM_ENV_FILE})`,
    "  fi",
    "fi",
  ];
}

function trustSharedRepositories(): string[] {
  const pattern = quoteShellArgument(join(SHARED_WORK_DIR, EVERY_REPO));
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
    `    echo "Warning: $(git --version) is older than ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR}, so the service cannot trust every repository in ${SHARED_WORK_DIR} at once. For each repository you add there, run:"`,
    `    echo "  sudo ${RUN_AS_SERVICE} git config --global --add safe.directory ${SHARED_WORK_DIR}/<repo>"`,
    "  fi",
    "fi",
  ];
}

function makeSharedFolder(): string[] {
  return [
    `echo "4/6 Making the shared folder ${SHARED_WORK_DIR} for you and the service"`,
    `install -d -o "$OWNER" -g ${SYSTEM_ACCOUNT} -m 2770 ${SHARED_WORK_DIR}`,
    `usermod -a -G ${SYSTEM_ACCOUNT} "$OWNER"`,
    "if command -v setfacl >/dev/null 2>&1; then",
    `  setfacl -m "g:${SYSTEM_ACCOUNT}:rwX,d:g:${SYSTEM_ACCOUNT}:rwX,u:$OWNER:rwX,d:u:$OWNER:rwX" ${SHARED_WORK_DIR}`,
    "else",
    `  echo "setfacl is not installed (package acl), so files you add to ${SHARED_WORK_DIR} need group write for the service to change them."`,
    "fi",
    ...trustSharedRepositories(),
  ];
}

function startService(unit: string): string[] {
  const staged = `${SYSTEM_UNIT_PATH}.tmp`;
  return [
    `echo "5/6 Starting ${SYSTEM_UNIT_NAME} as ${SYSTEM_ACCOUNT}"`,
    `cat > ${staged} <<'${UNIT_END_MARKER}'`,
    unit.trimEnd(),
    UNIT_END_MARKER,
    `chmod 0644 ${staged}`,
    `mv -f ${staged} ${SYSTEM_UNIT_PATH}`,
    "systemctl daemon-reload",
    `systemctl enable ${SYSTEM_UNIT_NAME}`,
    `systemctl reset-failed ${SYSTEM_UNIT_NAME} 2>/dev/null || true`,
    `systemctl restart ${SYSTEM_UNIT_NAME}`,
  ];
}

export function refuseLinkedToken(tokenPath: string): string[] {
  const quoted = quoteShellArgument(tokenPath);
  return [
    `if [ -L ${quoted} ] || { [ -e ${quoted} ] && [ ! -f ${quoted} ]; }; then`,
    `  echo "Refusing to copy ${tokenPath}: it is a link or not a regular file." >&2; exit 1`,
    "fi",
  ];
}

function handOverToken(): string[] {
  const copy = `"$OWNER_HOME/${OWNER_TOKEN_COPY}"`;
  return [
    `echo "6/6 Giving $OWNER a copy of the owner token"`,
    "waited=0",
    `while [ ! -s ${SYSTEM_TOKEN_PATH} ] && [ "$waited" -lt ${TOKEN_WAIT_SECONDS} ]; do sleep 1; waited=$((waited + 1)); done`,
    `systemctl is-active --quiet ${SYSTEM_UNIT_NAME} || { echo "The service is not running. See: journalctl -u ${SYSTEM_UNIT_NAME}" >&2; exit 1; }`,
    ...refuseLinkedToken(SYSTEM_TOKEN_PATH),
    `if [ -s ${SYSTEM_TOKEN_PATH} ]; then`,
    `  runuser -u "$OWNER" -- mkdir -p "$OWNER_HOME/.config/annex"`,
    `  runuser -u ${SYSTEM_ACCOUNT} -- cat ${SYSTEM_TOKEN_PATH} | runuser -u "$OWNER" -- sh -c 'umask 077; rm -f "$1"; cat > "$1"' annex-token ${copy}`,
    `  [ -s ${copy} ] || { echo "Could not copy the owner token to ${copy}." >&2; exit 1; }`,
    `  echo "Done. The core runs as ${SYSTEM_ACCOUNT}, and annex on this machine finds the token in ${copy}."`,
    "else",
    `  echo "Done, but there is no owner token at ${SYSTEM_TOKEN_PATH}: your config turns auth off or moves dataDir. Copy the token by hand if it has one."`,
    "fi",
    `echo "Log out and back in once so $OWNER joins the ${SYSTEM_ACCOUNT} group. Logs: journalctl -u ${SYSTEM_UNIT_NAME}"`,
  ];
}

export function buildSystemInstallScript(host: ServiceHost, options: SystemInstallOptions): string {
  const owner = serviceOwner(host);
  const source = repoRoot(host);
  const config = chooseConfigPath(host, options.config).path ?? join(source, "config.yaml");
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["home folder", host.home]] as const) {
    refuseControlCharacters(what, value);
  }
  const nodePath = systemNodePath(host);
  return [
    ...scriptHeader(owner),
    `SOURCE=${quoteShellArgument(source)}`,
    `CONFIG=${quoteShellArgument(config)}`,
    `NODE=${quoteShellArgument(host.nodePath)}`,
    `[ -f "$SOURCE/packages/core/dist/main.js" ] || { echo "The core is not built: run npm run build in $SOURCE first." >&2; exit 1; }`,
    ...refusePerUserServices(ownerConfigHomes(host)),
    ...refuseUnsafeConfig(),
    ...refuseForeignFiles(options.force),
    ...makeAccount(),
    ...copyProgram(nodePath === SYSTEM_NODE_COPY),
    ...copyConfigAndKeys(),
    ...makeSharedFolder(),
    ...startService(buildSystemUnit(nodePath)),
    ...handOverToken(),
    "",
  ].join("\n");
}

function refusePurgeOfForeignAccount(): string[] {
  return [
    `if ${ACCOUNT_EXISTS} && [ ! -f ${INSTALL_MARKER} ]; then`,
    `  echo "The ${SYSTEM_ACCOUNT} account, ${SYSTEM_HOME} or ${SYSTEM_CONFIG_DIR} was not made by annex install (there is no ${INSTALL_MARKER}), so --purge leaves them. Nothing was changed." >&2; exit 1`,
    "fi",
  ];
}

function purgeAccount(): string[] {
  return [
    `echo "Removing the ${SYSTEM_ACCOUNT} account, ${SYSTEM_HOME} and ${SYSTEM_CONFIG_DIR}"`,
    `rm -rf ${SYSTEM_HOME} ${SYSTEM_CONFIG_DIR}`,
    `gpasswd -d "$OWNER" ${SYSTEM_ACCOUNT} >/dev/null 2>&1 || true`,
    `if id -u ${SYSTEM_ACCOUNT} >/dev/null 2>&1; then userdel ${SYSTEM_ACCOUNT}; fi`,
    `if getent group ${SYSTEM_ACCOUNT} >/dev/null; then groupdel ${SYSTEM_ACCOUNT}; fi`,
    `echo "Kept ${SHARED_WORK_DIR}: it holds your work. Its files now show a numeric group."`,
  ];
}

function keepAccount(): string[] {
  return [
    `echo "Kept the ${SYSTEM_ACCOUNT} account, its data in ${SYSTEM_HOME}, ${SYSTEM_ENV_FILE} and ${SHARED_WORK_DIR}. Use --purge to remove all but the shared folder."`,
  ];
}

function removeProgram(): string[] {
  return [STAGING_DIR, SYSTEM_PROGRAM_DIR].map(
    (dir) => `if [ -f ${join(dir, MARKER_NAME)} ]; then rm -rf ${dir}; elif [ -e ${dir} ]; then echo "Left ${dir}: annex install did not make it."; fi`,
  );
}

export function buildSystemUninstallScript(host: ServiceHost, options: SystemUninstallOptions): string {
  return [
    ...scriptHeader(serviceOwner(host)),
    `if [ -e ${SYSTEM_UNIT_PATH} ] && ! grep -qx ${quoteShellArgument(`Description=${SYSTEM_DESCRIPTION}`)} ${SYSTEM_UNIT_PATH}; then`,
    `  echo "${SYSTEM_UNIT_PATH} was not made by annex install, so it was left alone." >&2; exit 1`,
    "fi",
    ...(options.purge ? refusePurgeOfForeignAccount() : []),
    `echo "Stopping and removing ${SYSTEM_UNIT_NAME} and ${SYSTEM_PROGRAM_DIR}"`,
    `if [ -e ${SYSTEM_UNIT_PATH} ]; then`,
    `  systemctl disable --now ${SYSTEM_UNIT_NAME}`,
    `  rm -f ${SYSTEM_UNIT_PATH}`,
    "  systemctl daemon-reload",
    "fi",
    ...removeProgram(),
    `rm -f "$OWNER_HOME/${OWNER_TOKEN_COPY}"`,
    ...(options.purge ? purgeAccount() : keepAccount()),
    "",
  ].join("\n");
}

function needsRootMessage(command: string): string {
  return [
    `annex ${command} --system changes the system, so it needs root. Run:`,
    `  sudo annex ${command} --system`,
    "or, if sudo cannot find annex, check the script and pipe it to sudo:",
    `  annex ${command} --system --print | sudo sh`,
  ].join("\n");
}

function macosSteps(host: ServiceHost, command: "install" | "uninstall"): string[] {
  const script = join(repoRoot(host), MACOS_SCRIPT);
  if (command === "uninstall") return ["On macOS the own-account service comes from a script. To go back to running as you:", `  sudo bash ${quoteShellArgument(script)} --undo`];
  const perUser = existsSync(launchAgentPath(host)) ? ["Run annex uninstall first: the per-user LaunchAgent would take the same port."] : [];
  return [
    "On macOS the core moves to its own account with a script:",
    ...perUser,
    "1. Make a standard user called agent in System Settings > Users & Groups.",
    `2. Run: sudo bash ${quoteShellArgument(script)}`,
    "It copies ~/agent-platform to /Users/agent, starts it as a LaunchDaemon with UserName agent, and makes /Users/Shared/agent-work for you both.",
    "It expects Node at /opt/homebrew/bin/node and ~/.annex/lab3-key; read it first.",
  ];
}

async function runScript(host: ServiceHost, command: string, script: string): Promise<string[]> {
  const result = await host.run("/bin/sh", ["-c", script]);
  if (result.status !== 0) throw new RequestError(`annex ${command} --system failed with exit status ${result.status}${result.output ? `:\n${result.output}` : ""}`);
  return result.output ? [result.output] : [];
}

export async function installSystemService(host: ServiceHost, options: SystemInstallOptions): Promise<string[]> {
  if (host.platform === "darwin") {
    if (options.print) return macosSteps(host, "install");
    throw new RequestError(["annex install --system does not set this up by itself on macOS yet.", ...macosSteps(host, "install")].join("\n"));
  }
  if (host.platform !== "linux") throw new RequestError(manualStartMessage(host, "install --system"));
  const script = buildSystemInstallScript(host, options);
  if (options.print) return [script];
  if (host.uid !== 0) throw new RequestError(needsRootMessage("install"));
  if (!existsSync(host.corePath)) throw new RequestError(`The core is not built: ${host.corePath} is missing. Run "npm run build" first.`);
  const explicitConfig = options.config === undefined ? undefined : chooseConfigPath(host, options.config).path;
  if (explicitConfig !== undefined && !existsSync(explicitConfig)) throw new UsageError(`The config file ${explicitConfig} does not exist`);
  return runScript(host, "install", script);
}

export async function uninstallSystemService(host: ServiceHost, options: SystemUninstallOptions): Promise<string[]> {
  if (host.platform === "darwin") return macosSteps(host, "uninstall");
  if (host.platform !== "linux") throw new RequestError(manualStartMessage(host, "uninstall --system"));
  const script = buildSystemUninstallScript(host, options);
  if (options.print) return [script];
  if (host.uid !== 0) throw new RequestError(needsRootMessage("uninstall"));
  return runScript(host, "uninstall", script);
}
