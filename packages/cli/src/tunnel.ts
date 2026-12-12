import { existsSync, statSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, posix } from "node:path";
import { RequestError, UsageError } from "./errors.js";
import { configHome, escapeXml, launchdDomain, quoteSystemd, readIfPresent, runChecked, unloadLaunchAgent, writeReplacing, type ServiceHost } from "./install.js";

const { dirname, join, resolve } = posix;

export const TUNNEL_UNIT_NAME = "annex-tunnel.service";
export const TUNNEL_LAUNCHD_LABEL = "ai.annex.tunnel";
const TUNNEL_DESCRIPTION = "Annex Cloudflare Tunnel";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const TUNNEL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const PRIVATE_FILE = 0o600;
const DEFAULT_HTTP_PORT = "80";
const DOWNLOADS_PAGE = "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";
const SERVICE_GUIDE = "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/as-a-service/";

export interface SetupCommand {
  name: "setup";
  tunnel?: string;
  hostname?: string;
  credentials?: string;
  service: boolean;
  print: boolean;
}

export interface AllowedHostChange {
  path: string;
  before: string[];
  after: string[];
  added: boolean;
}

export interface SetupChecks {
  auth: () => Promise<"token" | "off">;
  isOwner: () => Promise<boolean>;
  allowHost: (host: string) => Promise<AllowedHostChange>;
}

export type Ask = (question: string) => Promise<string>;

const HOSTNAME_QUESTION = "Host name for the tunnel, on a domain in your Cloudflare account (such as annex.example.com): ";
const NEEDS_HOSTNAME = "--tunnel needs --hostname with a full host name, such as annex.example.com";

export function installSteps(platform: NodeJS.Platform): string[] {
  const own =
    platform === "darwin"
      ? ["  brew install cloudflared"]
      : platform === "win32"
        ? ["  winget install --id Cloudflare.cloudflared"]
        : ["  Debian and Ubuntu: add Cloudflare's package repository from https://pkg.cloudflare.com/ and run: sudo apt install cloudflared", "  Other Linux: the .deb, .rpm or binary from the downloads page below"];
  return ["cloudflared is not installed (it was not found on PATH). Annex does not download it for you. Install it from Cloudflare:", ...own, `  All systems: ${DOWNLOADS_PAGE}`, "Then run annex setup again."];
}

export function findOnPath(program: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null {
  const names = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean).map((ext) => `${program}${ext.toLowerCase()}`) : [program];
  for (const dir of (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = `${dir}${platform === "win32" ? "\\" : "/"}${name}`;
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

export function localOrigin(server: string): string {
  const url = new URL(server);
  if (!LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new UsageError(`annex setup points a tunnel at the core on this machine, but --server is ${url.host}. Run it on the machine the core runs on.`);
  }
  return `http://127.0.0.1:${url.port || DEFAULT_HTTP_PORT}`;
}

const REFUSED_AUTH_OFF =
  'Refused: server.auth is "off". Everything that comes through a tunnel arrives as a forwarded request from this machine, and with auth off anyone who has the address would act as the owner (the core refuses forwarded requests in that mode, so the tunnel would not work either). Set server.auth to "token" (the default), restart the core, and run annex setup again with the owner token.';
const REFUSED_NOT_OWNER = "Refused: annex setup needs the owner token, because a tunnel opens the core to the internet. Run it with the owner token (the core prints where it is kept at start-up).";

export async function checkReady(checks: SetupChecks): Promise<void> {
  if ((await checks.auth()) !== "token") throw new RequestError(REFUSED_AUTH_OFF);
  if (!(await checks.isOwner())) throw new RequestError(REFUSED_NOT_OWNER);
}

export function tunnelConfigPath(host: ServiceHost): string {
  return join(configHome(host), "annex", "cloudflared.yml");
}

export function buildTunnelConfig(name: string, hostname: string, origin: string, credentials?: string): string {
  return [
    `tunnel: ${name}`,
    ...(credentials ? [`credentials-file: ${JSON.stringify(credentials)}`] : []),
    "ingress:",
    `  - hostname: ${hostname}`,
    `    service: ${origin}`,
    "  - service: http_status:404",
    "",
  ].join("\n");
}

function tunnelRunArgs(configPath: string, name: string): string[] {
  return ["tunnel", "--config", configPath, "run", name];
}

export function buildTunnelUnit(cloudflared: string, configPath: string, name: string): string {
  return [
    "[Unit]",
    `Description=${TUNNEL_DESCRIPTION}`,
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${[cloudflared, ...tunnelRunArgs(configPath, name)].map(quoteSystemd).join(" ")}`,
    "Restart=on-failure",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function buildTunnelPlist(cloudflared: string, configPath: string, name: string, logFile: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${TUNNEL_LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...[cloudflared, ...tunnelRunArgs(configPath, name)].map((a) => `    <string>${escapeXml(a)}</string>`),
    "  </array>",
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

function ownerSteps(name: string, hostname: string, configPath: string): string[] {
  return [
    "Steps that need your Cloudflare account. Annex does not run them; run them yourself, in order:",
    "  1. cloudflared tunnel login",
    `  2. cloudflared tunnel create ${name}`,
    "     It prints the path of the tunnel's credentials file. Run annex setup again with --credentials <that file>.",
    `  3. cloudflared tunnel route dns ${name} ${hostname}`,
    `  4. cloudflared tunnel --config ${configPath} run ${name}`,
    `Then open https://${hostname} and sign in with the owner token.`,
  ];
}

function overview(origin: string): string[] {
  return [
    `Ready: the core at ${origin} uses token auth and you hold the owner token.`,
    "Next:",
    "  annex setup --tunnel <name> --hostname <host.example.com> [--credentials <file>] [--service] [--print]",
    "      A named tunnel on a domain in your Cloudflare account. Writes the ingress config, adds the host name to server.allowedHosts so the core answers it, and prints the steps that need your account.",
  ];
}

const listed = (hosts: string[]) => `[${hosts.join(", ")}]`;

function describeChange(change: AllowedHostChange, host: string): string {
  if (!change.added) return `server.allowedHosts in ${change.path} already lists ${host}. The running core accepts ${host} now.`;
  return `server.allowedHosts in ${change.path}: ${listed(change.before)} -> ${listed(change.after)}. The running core accepts ${host} now.`;
}

async function hostnameFor(command: SetupCommand, ask: Ask | undefined): Promise<string> {
  if (command.hostname !== undefined) return command.hostname;
  if (!ask) throw new UsageError(NEEDS_HOSTNAME);
  const answer = (await ask(HOSTNAME_QUESTION)).trim().toLowerCase();
  if (!HOSTNAME.test(answer)) throw new UsageError(`"${answer}" is not a full host name, such as annex.example.com.`);
  return answer;
}

async function installTunnelService(host: ServiceHost, cloudflared: string, configPath: string, name: string): Promise<string[]> {
  if (host.platform === "linux") {
    const unit = join(configHome(host), "systemd", "user", TUNNEL_UNIT_NAME);
    const existing = await readIfPresent(unit);
    if (existing !== undefined && !existing.includes(`Description=${TUNNEL_DESCRIPTION}`)) throw new RequestError(`${unit} exists and was not made by annex setup, so it was left alone.`);
    await writeReplacing(unit, buildTunnelUnit(cloudflared, configPath, name));
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
    await runChecked(host, "systemctl", ["--user", "enable", TUNNEL_UNIT_NAME]);
    await runChecked(host, "systemctl", ["--user", "restart", TUNNEL_UNIT_NAME]);
    return [`Installed ${unit} and started it, as your own user, next to the core's own service. Logs: journalctl --user -u ${TUNNEL_UNIT_NAME}`];
  }
  if (host.platform === "darwin") {
    const plist = join(host.home, "Library", "LaunchAgents", `${TUNNEL_LAUNCHD_LABEL}.plist`);
    const logFile = join(host.home, "Library", "Logs", "annex", "tunnel.log");
    const existing = await readIfPresent(plist);
    if (existing !== undefined && !existing.includes(`<string>${TUNNEL_LAUNCHD_LABEL}</string>`)) throw new RequestError(`${plist} exists and was not made by annex setup, so it was left alone.`);
    await mkdir(dirname(logFile), { recursive: true });
    await writeReplacing(plist, buildTunnelPlist(cloudflared, configPath, name, logFile));
    await unloadLaunchAgent(host, TUNNEL_LAUNCHD_LABEL);
    await runChecked(host, "launchctl", ["bootstrap", launchdDomain(host), plist]);
    return [`Installed ${plist} and started it, as your own user. Logs: ${logFile}`];
  }
  throw new RequestError("annex setup --service is not supported on this system yet. Run step 4 by hand, or follow Cloudflare's guide to run cloudflared as a service.");
}

function ownAccountNote(configPath: string): string {
  return `To run the tunnel as a system service under its own account instead (needs sudo, so Annex only prints it): copy ${configPath} and the credentials file where root can read them, and follow ${SERVICE_GUIDE}`;
}

export async function setupTunnel(command: SetupCommand, server: string, host: ServiceHost, checks: SetupChecks, out: (line: string) => void, ask?: Ask): Promise<number> {
  const origin = localOrigin(server);
  await checkReady(checks);
  const cloudflared = findOnPath("cloudflared", host.env, host.platform);
  if (!cloudflared) throw new RequestError(installSteps(host.platform).join("\n"));
  const version = await host.run(cloudflared, ["--version"]);
  out(`Found ${version.output.split("\n")[0] || cloudflared}.`);
  if (command.tunnel === undefined) {
    overview(origin).forEach(out);
    return 0;
  }
  const hostname = await hostnameFor(command, ask);
  const configPath = tunnelConfigPath(host);
  const credentials = command.credentials === undefined ? undefined : resolve(host.cwd, command.credentials);
  const config = buildTunnelConfig(command.tunnel, hostname, origin, credentials);
  if (command.print) {
    out(`# ${configPath}`);
    config.trimEnd().split("\n").forEach(out);
    out(`Without --print, annex setup would add ${hostname} to server.allowedHosts in the core's config; the core refuses requests for a host name not listed there.`);
    ownerSteps(command.tunnel, hostname, configPath).forEach(out);
    out(ownAccountNote(configPath));
    return 0;
  }
  if (command.service && (!credentials || !existsSync(credentials))) {
    throw new RequestError("--service needs --credentials with the credentials file that cloudflared tunnel create made, or the service could not start. Run the steps without --service first.");
  }
  out(describeChange(await checks.allowHost(hostname), hostname));
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, config, { mode: PRIVATE_FILE });
  await chmod(configPath, PRIVATE_FILE);
  out(`Wrote ${configPath}: ${hostname} goes to ${origin}, anything else gets a 404.`);
  ownerSteps(command.tunnel, hostname, configPath).forEach(out);
  if (command.service) (await installTunnelService(host, cloudflared, configPath, command.tunnel)).forEach(out);
  out(ownAccountNote(configPath));
  return 0;
}

export function checkSetupFlags(flags: { tunnel?: string; hostname?: string; credentials?: string; service: boolean; print: boolean }): void {
  const named = flags.tunnel !== undefined;
  if (!named && (flags.hostname !== undefined || flags.credentials !== undefined || flags.service || flags.print)) throw new UsageError("--hostname, --credentials, --service and --print go with --tunnel <name>");
  if (!named) return;
  if (!TUNNEL_NAME.test(flags.tunnel!)) throw new UsageError("--tunnel must be a name of letters, digits, - and _ (up to 64)");
  if (flags.hostname !== undefined && !HOSTNAME.test(flags.hostname)) throw new UsageError(NEEDS_HOSTNAME);
  if (flags.service && flags.print) throw new UsageError("--print writes nothing, so it cannot go with --service");
}
