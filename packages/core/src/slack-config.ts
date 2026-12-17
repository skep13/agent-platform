export interface SlackSettings {
  enabled: boolean;
  teamId: string;
  ownerIds: string[];
  channelId: string | null;
  appTokenEnv: string;
  botTokenEnv: string;
}

export function normalizeConnectors(raw: unknown): { slack: SlackSettings | null } {
  if (raw === undefined || raw === null) return { slack: null };
  const section = map(raw, ["slack"], "connectors");
  if (section.slack === undefined || section.slack === null) return { slack: null };
  const given = map(section.slack, ["enabled", "teamId", "ownerIds", "channelId", "appTokenEnv", "botTokenEnv"], "connectors.slack");
  const settings: Record<string, unknown> = { enabled: false, channelId: null, appTokenEnv: "ANNEX_SLACK_APP_TOKEN", botTokenEnv: "ANNEX_SLACK_BOT_TOKEN", ...given };
  if (typeof settings.enabled !== "boolean") throw new Error("connectors.slack.enabled must be boolean");
  if (typeof settings.teamId !== "string" || !/^T[A-Z0-9]+$/.test(settings.teamId)) throw new Error("connectors.slack.teamId must be a workspace id");
  if (!Array.isArray(settings.ownerIds) || !settings.ownerIds.length || settings.ownerIds.length > 20 || settings.ownerIds.some((id) => typeof id !== "string" || !/^[UW][A-Z0-9]+$/.test(id))) throw new Error("connectors.slack.ownerIds must list 1 to 20 owner user ids");
  if (settings.channelId !== null && (typeof settings.channelId !== "string" || !/^[CG][A-Z0-9]+$/.test(settings.channelId))) throw new Error("connectors.slack.channelId must be a channel id or null");
  for (const key of ["appTokenEnv", "botTokenEnv"] as const) {
    if (typeof settings[key] !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings[key])) throw new Error(`connectors.slack.${key} must name an environment variable`);
  }
  if (settings.appTokenEnv === settings.botTokenEnv) throw new Error("Slack app and bot token environment variables must differ");
  return { slack: {
    enabled: settings.enabled,
    teamId: settings.teamId,
    ownerIds: [...new Set(settings.ownerIds as string[])],
    channelId: settings.channelId as string | null,
    appTokenEnv: String(settings.appTokenEnv),
    botTokenEnv: String(settings.botTokenEnv),
  } };
}

function map(raw: unknown, keys: string[], name: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => !keys.includes(key))) throw new Error(`${name} must contain only ${keys.join(", ")}`);
  return raw as Record<string, unknown>;
}
