import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestError, UsageError } from "./errors.js";

export const SYSTEMD_UNIT_NAME = "annex.service";
export const LAUNCHD_LABEL = "ai.annex.core";
const SYSTEMD_DESCRIPTION = "Annex job runner";
const CONFIG_ENV = "AGENT_PLATFORM_CONFIG";
const RESTART_DELAY_SECONDS = 5;

export interface RunResult {
  status: number;
  output: string;
}

export type CommandRunner = (command: string, args: string[]) => Promise<RunResult>;

export interface ServiceHost {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  nodePath: string;
  corePath: string;
  uid: number;
  cwd: string;
  run: CommandRunner;
}

export interface InstallOptions {
  print: boolean;
  config?: string;
}

export interface Service {
  filePath: string;
  content: string;
  logDir?: string;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export const runCommand: CommandRunner = (command, args) =>
  new Promise((done) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim();
      if (!error) return done({ status: 0, output });
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === "number") return done({ status: code, output });
      done({ status: 127, output: output || error.message });
    });
  });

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
  };
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function quoteSystemd(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

function escapeSystemdPath(path: string): string {
  return path.replace(/%/g, "%%");
}

function refuseControlCharacters(what: string, value: string): void {
  if (CONTROL_CHARACTERS.test(value)) throw new UsageError(`The ${what} contains a control character, which a service file cannot hold`);
}

export function systemdUnitPath(host: ServiceHost): string {
  const configHome = host.env.XDG_CONFIG_HOME?.trim() || join(host.home, ".config");
  return join(configHome, "systemd", "user", SYSTEMD_UNIT_NAME);
}

export function launchAgentPath(host: ServiceHost): string {
  return join(host.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

export function launchdLogDir(host: ServiceHost): string {
  return join(host.home, "Library", "Logs", "annex");
}

export function buildSystemdUnit(host: ServiceHost, configPath: string | undefined): string {
  const environment = configPath === undefined ? [] : [`Environment=${quoteSystemd(`${CONFIG_ENV}=${configPath}`)}`];
  return [
    "[Unit]",
    `Description=${SYSTEMD_DESCRIPTION}`,
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${escapeSystemdPath(dirname(dirname(host.corePath)))}`,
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

export function buildLaunchAgentPlist(host: ServiceHost, configPath: string | undefined): string {
  const logFile = join(launchdLogDir(host), "annex.log");
  const environment =
    configPath === undefined
      ? []
      : ["  <key>EnvironmentVariables</key>", "  <dict>", `    <key>${CONFIG_ENV}</key>`, `    <string>${escapeXml(configPath)}</string>`, "  </dict>"];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${escapeXml(host.nodePath)}</string>`,
    `    <string>${escapeXml(host.corePath)}</string>`,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXml(dirname(dirname(host.corePath)))}</string>`,
    ...environment,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXml(logFile)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXml(logFile)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function manualStartMessage(host: ServiceHost): string {
  return `annex install is not supported on ${host.platform === "win32" ? "Windows" : host.platform} yet.\nStart the core by hand from ${dirname(dirname(host.corePath))}:\n  node dist/main.js`;
}

function resolveConfigPath(host: ServiceHost, config: string | undefined): string | undefined {
  if (config === undefined) return undefined;
  const absolute = resolve(host.cwd, config);
  refuseControlCharacters("config path", absolute);
  return absolute;
}

export function planService(host: ServiceHost, config: string | undefined): Service {
  const configPath = resolveConfigPath(host, config);
  for (const [what, value] of [["node path", host.nodePath], ["core path", host.corePath], ["home folder", host.home]] as const) {
    refuseControlCharacters(what, value);
  }
  if (host.platform === "linux") return { filePath: systemdUnitPath(host), content: buildSystemdUnit(host, configPath) };
  if (host.platform === "darwin") return { filePath: launchAgentPath(host), content: buildLaunchAgentPlist(host, configPath), logDir: launchdLogDir(host) };
  throw new RequestError(manualStartMessage(host));
}

const launchdDomain = (host: ServiceHost) => `gui/${host.uid}`;
const launchdTarget = (host: ServiceHost) => `${launchdDomain(host)}/${LAUNCHD_LABEL}`;

async function runChecked(host: ServiceHost, command: string, args: string[]): Promise<void> {
  const result = await host.run(command, args);
  if (result.status !== 0) {
    throw new RequestError(`${[command, ...args].join(" ")} failed with exit status ${result.status}${result.output ? `: ${result.output}` : ""}`);
  }
}

async function writeReplacing(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const staging = `${path}.tmp-${process.pid}`;
  await writeFile(staging, content, { mode: 0o644 });
  await rename(staging, path);
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

const isOurs = (content: string): boolean => content.includes(`Description=${SYSTEMD_DESCRIPTION}`) || content.includes(`<string>${LAUNCHD_LABEL}</string>`);

export function describePrint(service: Service): string {
  return `# ${service.filePath}\n${service.content}`;
}

export async function installService(host: ServiceHost, options: InstallOptions): Promise<string[]> {
  const service = planService(host, options.config);
  if (options.print) return [describePrint(service).trimEnd()];
  if (!existsSync(host.corePath)) {
    throw new RequestError(`The core is not built: ${host.corePath} is missing. Run "npm run build" first.`);
  }
  const configPath = resolveConfigPath(host, options.config);
  if (configPath !== undefined && !existsSync(configPath)) throw new UsageError(`The config file ${configPath} does not exist`);
  if (service.logDir) await mkdir(service.logDir, { recursive: true });
  await writeReplacing(service.filePath, service.content);
  if (host.platform === "linux") {
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
    await runChecked(host, "systemctl", ["--user", "enable", SYSTEMD_UNIT_NAME]);
    await runChecked(host, "systemctl", ["--user", "restart", SYSTEMD_UNIT_NAME]);
    return [
      `Installed ${service.filePath} and started it. It starts when you log in.`,
      `To start it at boot even when you are logged out, run: loginctl enable-linger`,
      `Logs: journalctl --user -u ${SYSTEMD_UNIT_NAME}`,
      "The owner token stays in the data directory. It is not written to the unit.",
    ];
  }
  await host.run("launchctl", ["bootout", launchdTarget(host)]);
  await runChecked(host, "launchctl", ["bootstrap", launchdDomain(host), service.filePath]);
  return [
    `Installed ${service.filePath} and started it. It starts when you log in.`,
    `Logs: ${join(service.logDir!, "annex.log")}`,
    "The owner token stays in the data directory. It is not written to the plist.",
  ];
}

export async function uninstallService(host: ServiceHost): Promise<string[]> {
  const service = planService(host, undefined);
  const existing = await readIfPresent(service.filePath);
  if (existing === undefined) return [`Nothing to remove: ${service.filePath} does not exist.`];
  if (!isOurs(existing)) throw new RequestError(`${service.filePath} was not made by annex install, so it was left alone`);
  if (host.platform === "linux") {
    await runChecked(host, "systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT_NAME]);
    await rm(service.filePath);
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
  } else {
    await host.run("launchctl", ["bootout", launchdTarget(host)]);
    await rm(service.filePath);
  }
  return [`Stopped and removed ${service.filePath}. Your data directory and tokens were not touched.`];
}
