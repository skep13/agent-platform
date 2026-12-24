export interface SlackSettings {
  enabled: boolean;
  teamId: string;
  ownerIds: string[];
  approverId?: string;
  channelId: string | null;
  appTokenEnv: string;
  botTokenEnv: string;
}

export interface MatrixSettings {
  enabled: boolean;
  homeserver: string;
  roomId: string;
  ownerIds: string[];
  tokenEnv: string;
}

export interface WebhookSettings {
  enabled: boolean;
  url: string;
  ownerIds: string[];
  secretEnv: string;
}

export interface ConnectorSettings {
  slack: SlackSettings | null;
  matrix: MatrixSettings | null;
  webhook: WebhookSettings | null;
}

const MAX_OWNERS = 20;
const LOOPBACK_HOSTS = ["127.0.0.1", "[::1]", "localhost"];
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SLACK_USER = /^[UW][A-Z0-9]+$/;
const MATRIX_USER = /^@[\w.=/+-]{1,200}:[A-Za-z0-9.:[\]-]{1,200}$/;
const MATRIX_ROOM = /^![^\s/?#]{1,254}$/;
const WEBHOOK_USER = /^[\w.:@+-]{1,128}$/;

export function normalizeConnectors(raw: unknown): ConnectorSettings {
  const section = raw === undefined || raw === null ? {} : map(raw, ["slack", "matrix", "webhook"], "connectors");
  return { slack: normalizeSlack(section.slack), matrix: normalizeMatrix(section.matrix), webhook: normalizeWebhook(section.webhook) };
}

function normalizeSlack(raw: unknown): SlackSettings | null {
  if (raw === undefined || raw === null) return null;
  const given = map(raw, ["enabled", "teamId", "ownerIds", "approverId", "channelId", "appTokenEnv", "botTokenEnv"], "connectors.slack");
  const settings: Record<string, unknown> = { enabled: false, channelId: null, appTokenEnv: "ANNEX_SLACK_APP_TOKEN", botTokenEnv: "ANNEX_SLACK_BOT_TOKEN", ...given };
  if (typeof settings.teamId !== "string" || !/^T[A-Z0-9]+$/.test(settings.teamId)) throw new Error("connectors.slack.teamId must be a workspace id");
  if (settings.channelId !== null && (typeof settings.channelId !== "string" || !/^[CG][A-Z0-9]+$/.test(settings.channelId))) throw new Error("connectors.slack.channelId must be a channel id or null");
  const appTokenEnv = variableName(settings.appTokenEnv, "connectors.slack.appTokenEnv");
  const botTokenEnv = variableName(settings.botTokenEnv, "connectors.slack.botTokenEnv");
  if (appTokenEnv === botTokenEnv) throw new Error("Slack app and bot token environment variables must differ");
  const ownerIds = owners(settings.ownerIds, SLACK_USER, "connectors.slack.ownerIds");
  const { approverId } = settings;
  if (approverId !== undefined && (typeof approverId !== "string" || !ownerIds.includes(approverId))) throw new Error("connectors.slack.approverId must be one of connectors.slack.ownerIds");
  return {
    enabled: onOrOff(settings.enabled, "connectors.slack.enabled"),
    teamId: settings.teamId,
    ownerIds,
    ...(approverId === undefined ? {} : { approverId }),
    channelId: settings.channelId,
    appTokenEnv,
    botTokenEnv,
  };
}

function normalizeMatrix(raw: unknown): MatrixSettings | null {
  if (raw === undefined || raw === null) return null;
  const given = map(raw, ["enabled", "homeserver", "roomId", "ownerIds", "tokenEnv"], "connectors.matrix");
  if (typeof given.roomId !== "string" || !MATRIX_ROOM.test(given.roomId)) throw new Error("connectors.matrix.roomId must be a room id, which starts with !, not an alias");
  return {
    enabled: onOrOff(given.enabled ?? false, "connectors.matrix.enabled"),
    homeserver: safeAddress(given.homeserver, "connectors.matrix.homeserver").replace(/\/+$/, ""),
    roomId: given.roomId,
    ownerIds: owners(given.ownerIds, MATRIX_USER, "connectors.matrix.ownerIds"),
    tokenEnv: variableName(given.tokenEnv ?? "ANNEX_MATRIX_TOKEN", "connectors.matrix.tokenEnv"),
  };
}

function normalizeWebhook(raw: unknown): WebhookSettings | null {
  if (raw === undefined || raw === null) return null;
  const given = map(raw, ["enabled", "url", "ownerIds", "secretEnv"], "connectors.webhook");
  return {
    enabled: onOrOff(given.enabled ?? false, "connectors.webhook.enabled"),
    url: safeAddress(given.url, "connectors.webhook.url"),
    ownerIds: owners(given.ownerIds, WEBHOOK_USER, "connectors.webhook.ownerIds"),
    secretEnv: variableName(given.secretEnv ?? "ANNEX_WEBHOOK_SECRET", "connectors.webhook.secretEnv"),
  };
}

function onOrOff(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${name} must be boolean`);
  return value;
}

function owners(value: unknown, shape: RegExp, name: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_OWNERS || value.some((id) => typeof id !== "string" || !shape.test(id))) throw new Error(`${name} must list 1 to ${MAX_OWNERS} owner user ids`);
  return [...new Set(value as string[])];
}

function variableName(value: unknown, name: string): string {
  if (typeof value !== "string" || !VARIABLE_NAME.test(value)) throw new Error(`${name} must name an environment variable`);
  return value;
}

function safeAddress(value: unknown, name: string): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  const isPrivate = url?.protocol === "https:" || (url?.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname));
  if (!url || !isPrivate) throw new Error(`${name} must be an https address, or http on this machine`);
  if (/[?#]/.test(String(value))) throw new Error(`${name} must hold no ? or #, also not at its end`);
  if (url.username || url.password) throw new Error(`${name} must hold no user name or password`);
  return url.href;
}

function map(raw: unknown, keys: string[], name: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => !keys.includes(key))) throw new Error(`${name} must contain only ${keys.join(", ")}`);
  return raw as Record<string, unknown>;
}
