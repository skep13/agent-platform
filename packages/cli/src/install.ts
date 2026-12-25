import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname as nativeDirname, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestError, UsageError } from "./errors.js";

const { dirname, join, resolve } = posix;

export const SYSTEMD_UNIT_NAME = "annex.service";
export const SYSTEM_UNIT_PATH = join("/etc/systemd/system", SYSTEMD_UNIT_NAME);
export const LAUNCHD_LABEL = "ai.annex.core";
export const SYSTEM_LAUNCH_DAEMON_PATH = join("/Library/LaunchDaemons", `${LAUNCHD_LABEL}.plist`);
const SYSTEMD_DESCRIPTION = "Annex job runner";
const CONFIG_ENV = "AGENT_PLATFORM_CONFIG";
const RESTART_DELAY_SECONDS = 5;
const START_LIMIT_INTERVAL_SECONDS = 60;
const START_LIMIT_BURST = 5;
const LAUNCHD_THROTTLE_SECONDS = 10;
const LAUNCHD_NO_SUCH_DOMAIN = 125;
const UNLOAD_POLL_ATTEMPTS = 20;
const UNLOAD_POLL_INTERVAL_MS = 250;
export const ENV_FILE_HEADER = "# One NAME='value' per line, in single quotes, with no export. Read the same by systemd and macOS.\n";
const GROUP_OR_WORLD_ACCESS = 0o077;
export const SOURCE_ENV_AND_RUN = '[ -f "$1" ] && { set -a; . "$1"; set +a; }; shift; exec "$@"';

export interface RunResult {
  status: number;
  output: string;
}

export type ShowLine = (line: string) => void;

export type CommandRunner = (command: string, args: string[], show?: ShowLine) => Promise<RunResult>;

export interface ServiceHost {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  nodePath: string;
  corePath: string;
  uid: number;
  cwd: string;
  run: CommandRunner;
  sleep: (ms: number) => Promise<void>;
  show?: ShowLine;
  systemUnitPath?: string;
}

export interface InstallOptions {
  print: boolean;
  force: boolean;
  config?: string;
}

export interface Service {
  filePath: string;
  content: string;
  envFilePath: string;
  configPath: string | undefined;
  logDir?: string;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export const runCommand: CommandRunner = (command, args, show) =>
  new Promise((done) => {
    const child = execFile(command, args, { encoding: "utf8", ...(show ? { maxBuffer: Infinity } : {}) }, async (error, stdout, stderr) => {
      if (child.pid !== undefined) await allShown;
      const output = `${show ? "" : stdout}${stderr}`.trim();
      if (!error) return done({ status: 0, output });
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === "number") return done({ status: code, output });
      done({ status: 127, output: output || error.message });
    });
    const allShown = show && child.stdout ? showLines(child.stdout, show) : Promise.resolve();
  });

function showLines(stream: NodeJS.ReadableStream, show: ShowLine): Promise<void> {
  return new Promise((done) => {
    createInterface({ input: stream }).on("line", show).once("close", done);
  });
}

export function defaultServiceHost(env: Record<string, string | undefined>, cwd: string): ServiceHost {
  return {
    platform: process.platform,
    home: homedir(),
    env,
    nodePath: process.execPath,
    corePath: fileURLToPath(new URL("../../core/dist/main.js", import.meta.url)),
    uid: process.getuid?.() ?? -1,
    cwd,
    run: runCommand,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  };
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function quoteSystemd(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

export const LIBRARY_FOLDERS = ["registry", "router", "agents"];

export const PACKAGE_FOLDERS = [...LIBRARY_FOLDERS, "provider-anthropic", "provider-google", "provider-bedrock", "provider-foundry"];

export function refuseMissingLibraries(): string[] {
  return LIBRARY_FOLDERS.map((name) => `[ -f "$SOURCE/packages/${name}/dist/index.js" ] || { echo "The core is not built: packages/${name} is missing. Run npm run build in $SOURCE first." >&2; exit 1; }`);
}

export function copyBuiltPackages(stagingDir: string): string[] {
  return PACKAGE_FOLDERS.map((name) => {
    const from = `"$SOURCE/packages/${name}`;
    const to = join(stagingDir, "packages", name);
    return `if [ -f ${from}/dist/index.js" ]; then mkdir -p ${to} && cp -a ${from}/package.json" ${from}/dist" ${to}/; fi`;
  });
}

export function quoteShellArgument(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export function quoteSystemdEnvironment(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

function escapeSystemdPath(path: string): string {
  return path.replace(/%/g, "%%");
}

export function refuseControlCharacters(what: string, value: string): void {
  if (CONTROL_CHARACTERS.test(value)) throw new UsageError(`The ${what} contains a control character, which a service file cannot hold`);
}

export function configHome(host: ServiceHost): string {
  return host.env.XDG_CONFIG_HOME?.trim() || join(host.home, ".config");
}

export function systemdUnitPath(host: ServiceHost): string {
  return join(configHome(host), "systemd", "user", SYSTEMD_UNIT_NAME);
}

export function envFilePath(host: ServiceHost): string {
  return join(configHome(host), "annex", "env");
}

export function launchAgentPath(host: ServiceHost): string {
  return join(host.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

export function launchdLogDir(host: ServiceHost): string {
  return join(host.home, "Library", "Logs", "annex");
}

export function buildSystemdUnit(host: ServiceHost, configPath: string | undefined): string {
  const environment = ["Environment=ANNEX_SERVICE=1", ...(configPath === undefined ? [] : [`Environment=${quoteSystemdEnvironment(`${CONFIG_ENV}=${configPath}`)}`])];
  return [
    "[Unit]",
    `Description=${SYSTEMD_DESCRIPTION}`,
    `StartLimitIntervalSec=${START_LIMIT_INTERVAL_SECONDS}`,
    `StartLimitBurst=${START_LIMIT_BURST}`,
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${escapeSystemdPath(dirname(dirname(host.corePath)))}`,
    `EnvironmentFile=-${escapeSystemdPath(envFilePath(host))}`,
    ...environment,
    `ExecStart=${quoteSystemd(host.nodePath)} ${quoteSystemd(host.corePath)}`,
    "Restart=on-failure",
    `RestartSec=${RESTART_DELAY_SECONDS}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function launchWrapperArguments(host: ServiceHost): string[] {
  return ["/bin/sh", "-c", SOURCE_ENV_AND_RUN, "annex", envFilePath(host), host.nodePath, host.corePath];
}

export function buildLaunchAgentPlist(host: ServiceHost, configPath: string | undefined): string {
  const logFile = join(launchdLogDir(host), "annex.log");
  // Tells the core that something starts it again, so it may stop to change to a new version.
  const environment = [
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>ANNEX_SERVICE</key>",
    "    <string>1</string>",
    ...(configPath === undefined ? [] : [`    <key>${CONFIG_ENV}</key>`, `    <string>${escapeXml(configPath)}</string>`]),
    "  </dict>",
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...launchWrapperArguments(host).map((argument) => `    <string>${escapeXml(argument)}</string>`),
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXml(dirname(dirname(host.corePath)))}</string>`,
    ...environment,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    `  <integer>${LAUNCHD_THROTTLE_SECONDS}</integer>`,
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXml(logFile)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXml(logFile)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function manualStartMessage(host: ServiceHost, command: string): string {
  const isWindows = host.platform === "win32";
  const unsupported = `annex ${command} is not supported on ${isWindows ? "Windows" : host.platform} yet`;
  const ownAccount = isWindows ? [`For the service under its own account: annex.cmd ${command} --system`] : [];
  if (command.startsWith("uninstall")) return [`${unsupported}. annex install makes nothing there, so there is nothing to remove.`, ...ownAccount].join("\n");
  return [`${unsupported}.`, `Start the core by hand from ${nativeDirname(nativeDirname(host.corePath))}:`, "  node dist/main.js", ...ownAccount].join("\n");
}

export function chooseConfigPath(host: ServiceHost, config: string | undefined): { path: string | undefined; fromEnv: boolean } {
  const fromFlag = config !== undefined;
  const requested = fromFlag ? config : host.env[CONFIG_ENV]?.trim() || undefined;
  if (requested === undefined) return { path: undefined, fromEnv: false };
  const absolute = resolve(fromFlag ? host.cwd : dirname(dirname(host.corePath)), requested);
  refuseControlCharacters("config path", absolute);
  return { path: absolute, fromEnv: !fromFlag };
}

export function planService(host: ServiceHost, configPath: string | undefined, command: string): Service {
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["home folder", host.home]] as const) {
    refuseControlCharacters(what, value);
  }
  const base = { configPath, envFilePath: envFilePath(host) };
  if (host.platform === "linux") return { ...base, filePath: systemdUnitPath(host), content: buildSystemdUnit(host, configPath) };
  if (host.platform === "darwin") return { ...base, filePath: launchAgentPath(host), content: buildLaunchAgentPlist(host, configPath), logDir: launchdLogDir(host) };
  throw new RequestError(manualStartMessage(host, command));
}

export const launchdDomain = (host: ServiceHost) => `gui/${host.uid}`;
const launchdTarget = (host: ServiceHost, label = LAUNCHD_LABEL) => `${launchdDomain(host)}/${label}`;

export async function runChecked(host: ServiceHost, command: string, args: string[], expected: number[] = [0]): Promise<number> {
  const result = await host.run(command, args);
  if (!expected.includes(result.status)) {
    throw new RequestError(`${[command, ...args].join(" ")} failed with exit status ${result.status}${result.output ? `: ${result.output}` : ""}`);
  }
  return result.status;
}

export async function writeReplacing(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const staging = `${path}.tmp-${process.pid}`;
  await writeFile(staging, content, { mode: 0o644 });
  await rename(staging, path);
}

export async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

const isOurs = (content: string): boolean => content.includes(`Description=${SYSTEMD_DESCRIPTION}`) || content.includes(`<string>${LAUNCHD_LABEL}</string>`);

export function describePrint(service: Service, configNote: string): string {
  return [
    `# ${service.filePath}`,
    service.content.trimEnd(),
    "",
    `# ${service.envFilePath} (made with mode 0600 and a header line if missing; never overwritten)`,
    "# Put NAME='value' lines here for each apiKeyEnv variable your config names.",
    configNote,
  ].join("\n");
}

function describeConfig(configPath: string | undefined, fromEnv: boolean): string {
  if (configPath === undefined) return `# Config: none given, the core looks for ./config.yaml then ../../config.yaml from packages/core.`;
  return `# Config: ${configPath}${fromEnv ? ` (taken from ${CONFIG_ENV} in your shell; pass --config to choose another)` : ""}`;
}

async function ensureEnvFile(path: string): Promise<string[]> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, ENV_FILE_HEADER, { flag: "wx", mode: 0o600 });
    return [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const warnings: string[] = [];
  if ((statSync(path).mode & GROUP_OR_WORLD_ACCESS) !== 0) {
    warnings.push(`Warning: ${path} can be read by other users. Run: chmod 600 ${quoteShellArgument(path)}`);
  }
  return [...warnings, ...envFileWarnings(await readFile(path, "utf8"))];
}

export function envFileWarnings(content: string): string[] {
  const warnings: string[] = [];
  content.split("\n").forEach((line, index) => {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) return;
    const where = `line ${index + 1}`;
    if (/^export\s/.test(text)) {
      warnings.push(`Warning: env file ${where} starts with export, which systemd ignores. Write NAME='value'.`);
      return;
    }
    const value = text.slice(text.indexOf("=") + 1);
    const quoted = /^'[^']*'$/.test(value);
    if (!quoted && /[\s$`"\\]/.test(value)) {
      warnings.push(`Warning: env file ${where} has an unquoted value with a space or special character. Write NAME='value'.`);
    }
  });
  return warnings;
}

async function refuseBrokenEnvFile(host: ServiceHost, path: string): Promise<void> {
  try {
    await readFile(path, "utf8");
  } catch (e) {
    throw new RequestError(`The env file ${path} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const syntax = await host.run("/bin/sh", ["-n", path]);
  if (syntax.status !== 0) {
    const line = /line (\d+)/.exec(syntax.output)?.[1];
    throw new RequestError(`The env file ${path} has a shell syntax error${line ? ` on line ${line}` : ""}, so the service would not start. Fix it, or write NAME='value' lines.`);
  }
}

function assertConfigIsFile(path: string): void {
  if (!existsSync(path)) throw new UsageError(`The config file ${path} does not exist`);
  if (!statSync(path).isFile()) throw new UsageError(`The config path ${path} is not a file`);
}

export async function unloadLaunchAgent(host: ServiceHost, label = LAUNCHD_LABEL): Promise<void> {
  const target = launchdTarget(host, label);
  const bootout = await host.run("launchctl", ["bootout", target]);
  for (let attempt = 0; attempt < UNLOAD_POLL_ATTEMPTS; attempt++) {
    if ((await host.run("launchctl", ["print", target])).status !== 0) return;
    await host.sleep(UNLOAD_POLL_INTERVAL_MS);
  }
  throw new RequestError(`launchctl bootout ${target} exited with status ${bootout.status} and the service is still loaded${bootout.output ? `: ${bootout.output}` : ""}`);
}

function refuseBesideSystemService(host: ServiceHost): void {
  const systemUnit = host.systemUnitPath ?? (host.platform === "darwin" ? SYSTEM_LAUNCH_DAEMON_PATH : SYSTEM_UNIT_PATH);
  if ((host.platform !== "linux" && host.platform !== "darwin") || !existsSync(systemUnit)) return;
  throw new RequestError(`The own-account service is installed (${systemUnit}) and uses the same port. Run sudo annex uninstall --system first, or keep using that one.`);
}

export async function installService(host: ServiceHost, options: InstallOptions): Promise<string[]> {
  const chosen = chooseConfigPath(host, options.config);
  const service = planService(host, chosen.path, "install");
  const configNote = describeConfig(chosen.path, chosen.fromEnv);
  if (options.print) return [describePrint(service, configNote)];
  if (!existsSync(host.corePath)) {
    throw new RequestError(`The core is not built: ${host.corePath} is missing. Run "npm run build" first.`);
  }
  if (chosen.path !== undefined) assertConfigIsFile(chosen.path);
  refuseBesideSystemService(host);
  const existing = await readIfPresent(service.filePath);
  if (existing !== undefined && !isOurs(existing) && !options.force) {
    throw new RequestError(`${service.filePath} exists and was not made by annex install. Move it away, or run annex install --force to replace it.`);
  }
  if (service.logDir) await mkdir(service.logDir, { recursive: true });
  const envWarnings = await ensureEnvFile(service.envFilePath);
  if (host.platform === "darwin") await refuseBrokenEnvFile(host, service.envFilePath);
  await writeReplacing(service.filePath, service.content);
  const common = [
    configNote.replace(/^# /, ""),
    `Provider API keys: put NAME='value' lines in ${service.envFilePath} (mode 0600), then run annex install again to restart. Nothing secret is written to the service file.`,
    ...envWarnings,
    "Run annex install again after changing Node: the service uses the Node that ran this command.",
  ];
  if (host.platform === "linux") {
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
    await runChecked(host, "systemctl", ["--user", "enable", SYSTEMD_UNIT_NAME]);
    await host.run("systemctl", ["--user", "reset-failed", SYSTEMD_UNIT_NAME]);
    await runChecked(host, "systemctl", ["--user", "restart", SYSTEMD_UNIT_NAME]);
    return [
      `Installed ${service.filePath} and started it. It runs as your own user and starts when you log in.`,
      `To start it at boot even when you are logged out, run: loginctl enable-linger`,
      `Logs: journalctl --user -u ${SYSTEMD_UNIT_NAME}`,
      ...common,
    ];
  }
  await unloadLaunchAgent(host);
  const started = await runChecked(host, "launchctl", ["bootstrap", launchdDomain(host), service.filePath], host.uid === 0 ? [0] : [0, LAUNCHD_NO_SUCH_DOMAIN]);
  return [
    ...(started === LAUNCHD_NO_SUCH_DOMAIN
      ? [
          `Installed ${service.filePath}, but it does not run yet. Nobody is signed in at this Mac's screen as you, and macOS starts it only there: it starts when you sign in.`,
          "For a Mac nobody signs in to, run annex uninstall, then sudo annex install --system.",
        ]
      : [`Installed ${service.filePath} and started it. It runs as your own user and starts when you log in.`]),
    `Logs: ${join(service.logDir!, "annex.log")}`,
    ...common,
  ];
}

export async function uninstallService(host: ServiceHost): Promise<string[]> {
  const service = planService(host, undefined, "uninstall");
  const existing = await readIfPresent(service.filePath);
  if (existing === undefined) return [`Nothing to remove: ${service.filePath} does not exist.`];
  if (!isOurs(existing)) throw new RequestError(`${service.filePath} was not made by annex install, so it was left alone`);
  if (host.platform === "linux") {
    await runChecked(host, "systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT_NAME]);
    await rm(service.filePath);
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
  } else {
    await unloadLaunchAgent(host);
    await rm(service.filePath);
  }
  return [`Stopped and removed ${service.filePath}. Your data directory, tokens and ${service.envFilePath} were not touched.`];
}
