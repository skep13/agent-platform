import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, posix } from "node:path";
import { RequestError, UsageError } from "./errors.js";
import { configHome, escapeXml, launchdDomain, quoteSystemd, readIfPresent, runChecked, unloadLaunchAgent, writeReplacing, type ServiceHost } from "./install.js";

const { dirname, join, resolve } = posix;

export const TUNNEL_UNIT_NAME = "cteno-tunnel.service";
export const TUNNEL_LAUNCHD_LABEL = "ai.cteno.tunnel";
const TUNNEL_DESCRIPTION = "Cteno Cloudflare Tunnel";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const TUNNEL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const PRIVATE_FILE = 0o600;
const DEFAULT_HTTP_PORT = "80";
const DOWNLOADS_PAGE = "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";
const SERVICE_GUIDE = "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/as-a-service/";

export interface SetupCommand {
  name: "setup";
  quick: boolean;
  tunnel?: string;
  hostname?: string;
  credentials?: string;
  service: boolean;
  print: boolean;
}

export interface SetupChecks {
  auth: () => Promise<"token" | "off">;
  isOwner: () => Promise<boolean>;
}

export type Foreground = (file: string, args: string[], out: (line: string) => void) => Promise<number>;

export const runForeground: Foreground = (file, args, out) =>
  new Promise((done, fail) => {
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const forward = (chunk: Buffer) => chunk.toString("utf8").split(/\r?\n/).filter(Boolean).forEach(out);
    child.stdout.on("data", forward);
    child.stderr.on("data", forward);
    child.on("error", (e) => fail(new RequestError(`${file} could not start: ${e.message}`)));
    child.on("close", (code) => done(code ?? 1));
  });

export function installSteps(platform: NodeJS.Platform): string[] {
  const own =
    platform === "darwin"
      ? ["  brew install cloudflared"]
      : platform === "win32"
        ? ["  winget install --id Cloudflare.cloudflared"]
        : ["  Debian and Ubuntu: add Cloudflare's package repository from https://pkg.cloudflare.com/ and run: sudo apt install cloudflared", "  Other Linux: the .deb, .rpm or binary from the downloads page below"];
  return ["cloudflared is not installed (it was not found on PATH). Cteno does not download it for you. Install it from Cloudflare:", ...own, `  All systems: ${DOWNLOADS_PAGE}`, "Then run cteno setup again."];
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
    throw new UsageError(`cteno setup points a tunnel at the core on this machine, but --server is ${url.host}. Run it on the machine the core runs on.`);
  }
  return `http://127.0.0.1:${url.port || DEFAULT_HTTP_PORT}`;
}

const REFUSED_AUTH_OFF =
  'Refused: server.auth is "off". Everything that comes through a tunnel arrives as a forwarded request from this machine, and with auth off anyone who has the address would act as the owner (the core refuses forwarded requests in that mode, so the tunnel would not work either). Set server.auth to "token" (the default), restart the core, and run cteno setup again with the owner token.';
const REFUSED_NOT_OWNER = "Refused: cteno setup needs the owner token, because a tunnel opens the core to the internet. Run it with the owner token (the core prints where it is kept at start-up).";

export async function checkReady(checks: SetupChecks): Promise<void> {
  if ((await checks.auth()) !== "token") throw new RequestError(REFUSED_AUTH_OFF);
  if (!(await checks.isOwner())) throw new RequestError(REFUSED_NOT_OWNER);
}

export function tunnelConfigPath(host: ServiceHost): string {
  return join(configHome(host), "cteno", "cloudflared.yml");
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
    "Steps that need your Cloudflare account. Cteno does not run them; run them yourself, in order:",
    "  1. cloudflared tunnel login",
    `  2. cloudflared tunnel create ${name}`,
    "     It prints the path of the tunnel's credentials file. Run cteno setup again with --credentials <that file>.",
    `  3. cloudflared tunnel route dns ${name} ${hostname}`,
    `  4. cloudflared tunnel --config ${configPath} run ${name}`,
    `Then open https://${hostname} and sign in with the owner token.`,
  ];
}

function overview(origin: string): string[] {
  return [
    `Ready: the core at ${origin} uses token auth and you hold the owner token.`,
    "Choose one:",
    "  cteno setup --quick",
    "      A try-out address on trycloudflare.com, made at once and gone when you press Ctrl-C. It is public: anyone who finds the address reaches the sign-in page.",
    "  cteno setup --tunnel <name> --hostname <host.example.com> [--credentials <file>] [--service] [--print]",
    "      A named tunnel on a domain in your Cloudflare account. Writes the ingress config and prints the steps that need your account.",
  ];
}

async function installTunnelService(host: ServiceHost, cloudflared: string, configPath: string, name: string): Promise<string[]> {
  if (host.platform === "linux") {
    const unit = join(configHome(host), "systemd", "user", TUNNEL_UNIT_NAME);
    const existing = await readIfPresent(unit);
    if (existing !== undefined && !existing.includes(`Description=${TUNNEL_DESCRIPTION}`)) throw new RequestError(`${unit} exists and was not made by cteno setup, so it was left alone.`);
    await writeReplacing(unit, buildTunnelUnit(cloudflared, configPath, name));
    await runChecked(host, "systemctl", ["--user", "daemon-reload"]);
    await runChecked(host, "systemctl", ["--user", "enable", TUNNEL_UNIT_NAME]);
    await runChecked(host, "systemctl", ["--user", "restart", TUNNEL_UNIT_NAME]);
    return [`Installed ${unit} and started it, as your own user, next to the core's own service. Logs: journalctl --user -u ${TUNNEL_UNIT_NAME}`];
  }
  if (host.platform === "darwin") {
    const plist = join(host.home, "Library", "LaunchAgents", `${TUNNEL_LAUNCHD_LABEL}.plist`);
    const logFile = join(host.home, "Library", "Logs", "cteno", "tunnel.log");
    const existing = await readIfPresent(plist);
    if (existing !== undefined && !existing.includes(`<string>${TUNNEL_LAUNCHD_LABEL}</string>`)) throw new RequestError(`${plist} exists and was not made by cteno setup, so it was left alone.`);
    await mkdir(dirname(logFile), { recursive: true });
    await writeReplacing(plist, buildTunnelPlist(cloudflared, configPath, name, logFile));
    await unloadLaunchAgent(host, TUNNEL_LAUNCHD_LABEL);
    await runChecked(host, "launchctl", ["bootstrap", launchdDomain(host), plist]);
    return [`Installed ${plist} and started it, as your own user. Logs: ${logFile}`];
  }
  throw new RequestError("cteno setup --service is not supported on this system yet. Run step 4 by hand, or follow Cloudflare's guide to run cloudflared as a service.");
}

function ownAccountNote(configPath: string): string {
  return `To run the tunnel as a system service under its own account instead (needs sudo, so Cteno only prints it): copy ${configPath} and the credentials file where root can read them, and follow ${SERVICE_GUIDE}`;
}

export async function setupTunnel(command: SetupCommand, server: string, host: ServiceHost, checks: SetupChecks, out: (line: string) => void, foreground: Foreground = runForeground): Promise<number> {
  const origin = localOrigin(server);
  await checkReady(checks);
  const cloudflared = findOnPath("cloudflared", host.env, host.platform);
  if (!cloudflared) throw new RequestError(installSteps(host.platform).join("\n"));
  const version = await host.run(cloudflared, ["--version"]);
  out(`Found ${version.output.split("\n")[0] || cloudflared}.`);
  if (command.quick) {
    out(`Warning: this makes a PUBLIC address that reaches the core at ${origin}. Anyone who has it reaches the sign-in page; the owner token still guards everything. Cloudflare offers these for trying out, not for keeping. Press Ctrl-C to close it.`);
    return foreground(cloudflared, ["tunnel", "--url", origin], out);
  }
  if (command.tunnel === undefined) {
    overview(origin).forEach(out);
    return 0;
  }
  const configPath = tunnelConfigPath(host);
  const credentials = command.credentials === undefined ? undefined : resolve(host.cwd, command.credentials);
  const config = buildTunnelConfig(command.tunnel, command.hostname!, origin, credentials);
  if (command.print) {
    out(`# ${configPath}`);
    config.trimEnd().split("\n").forEach(out);
    ownerSteps(command.tunnel, command.hostname!, configPath).forEach(out);
    out(ownAccountNote(configPath));
    return 0;
  }
  if (command.service && (!credentials || !existsSync(credentials))) {
    throw new RequestError("--service needs --credentials with the credentials file that cloudflared tunnel create made, or the service could not start. Run the steps without --service first.");
  }
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, config, { mode: PRIVATE_FILE });
  await chmod(configPath, PRIVATE_FILE);
  out(`Wrote ${configPath}: ${command.hostname} goes to ${origin}, anything else gets a 404.`);
  ownerSteps(command.tunnel, command.hostname!, configPath).forEach(out);
  if (command.service) (await installTunnelService(host, cloudflared, configPath, command.tunnel)).forEach(out);
  out(ownAccountNote(configPath));
  return 0;
}

export function checkSetupFlags(flags: { quick: boolean; tunnel?: string; hostname?: string; credentials?: string; service: boolean; print: boolean }): void {
  if (flags.quick && (flags.tunnel !== undefined || flags.hostname !== undefined || flags.credentials !== undefined || flags.service || flags.print)) {
    throw new UsageError("--quick takes no other setup options");
  }
  const named = flags.tunnel !== undefined;
  if (!named && (flags.hostname !== undefined || flags.credentials !== undefined || flags.service || flags.print)) throw new UsageError("--hostname, --credentials, --service and --print go with --tunnel <name>");
  if (!named) return;
  if (!TUNNEL_NAME.test(flags.tunnel!)) throw new UsageError("--tunnel must be a name of letters, digits, - and _ (up to 64)");
  if (flags.hostname === undefined || !HOSTNAME.test(flags.hostname)) throw new UsageError("--tunnel needs --hostname with a full host name, such as cteno.example.com");
  if (flags.service && flags.print) throw new UsageError("--print writes nothing, so it cannot go with --service");
}
