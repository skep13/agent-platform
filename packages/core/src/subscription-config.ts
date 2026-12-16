import { posix, win32 } from "node:path";

export const SUBSCRIPTION_IDS = ["claude-code", "codex-cli"] as const;
export const TASK_PLACEHOLDER = "{task}";
const END_OF_OPTIONS = "--";
export type SubscriptionId = typeof SUBSCRIPTION_IDS[number];

export interface SubscriptionSettings {
  enabled: boolean;
  command: string;
  args: string[];
  routeLabel: string;
  runsPerHour: number;
  runsPerDay: number;
  maxRunTimeMs: number;
  maxOutputBytes: number;
  allowUnsandboxed: boolean;
}

export type SubscriptionConfig = Record<SubscriptionId, SubscriptionSettings>;

const COMMON = { enabled: false, runsPerHour: 4, runsPerDay: 20, maxRunTimeMs: 1_200_000, maxOutputBytes: 1_048_576, allowUnsandboxed: false };

export const DEFAULT_SUBSCRIPTIONS: SubscriptionConfig = {
  "claude-code": { ...COMMON, command: "claude", args: ["-p", "--input-format", "text", "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--output-format", "text"], routeLabel: "Claude subscription via Claude Code" },
  "codex-cli": { ...COMMON, command: "codex", args: ["-a", "never", "exec", "--color", "never", "--sandbox", "workspace-write", "-"], routeLabel: "ChatGPT subscription via Codex CLI" },
};

function taskArgumentFollowsEndOfOptions(args: string[]): boolean {
  const standalone = args.indexOf(TASK_PLACEHOLDER);
  return standalone < 0 || args.slice(0, standalone).includes(END_OF_OPTIONS);
}

function bareNameOrAbsolutePath(command: string): boolean {
  return posix.isAbsolute(command) || win32.isAbsolute(command) || !/[\\/]/.test(command);
}

function section(raw: unknown, name: string): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${name} must be a settings map`);
  return raw as Record<string, unknown>;
}

export function normalizeSubscriptions(raw: unknown): SubscriptionConfig {
  const given = section(raw, "subscriptions");
  for (const id of Object.keys(given)) if (!SUBSCRIPTION_IDS.includes(id as SubscriptionId)) throw new Error(`Unknown subscription CLI: ${id}`);
  return Object.fromEntries(SUBSCRIPTION_IDS.map((id) => {
    const value = section(given[id], `subscriptions.${id}`);
    for (const key of Object.keys(value)) if (!(key in DEFAULT_SUBSCRIPTIONS[id])) throw new Error(`subscriptions.${id}.${key} is not a known setting`);
    const settings = { ...DEFAULT_SUBSCRIPTIONS[id], ...value };
    for (const key of ["enabled", "allowUnsandboxed"] as const) if (typeof settings[key] !== "boolean") throw new Error(`subscriptions.${id}.${key} must be true or false`);
    for (const key of ["command", "routeLabel"] as const) if (typeof settings[key] !== "string" || !settings[key].trim() || /[\0\r\n]/.test(settings[key])) throw new Error(`subscriptions.${id}.${key} must be non-empty text without line breaks`);
    if (!bareNameOrAbsolutePath(settings.command)) throw new Error(`subscriptions.${id}.command must be a program name found on PATH or an absolute path`);
    if (!Array.isArray(settings.args) || settings.args.some((a) => typeof a !== "string" || a.includes("\0"))) throw new Error(`subscriptions.${id}.args must be a list of arguments`);
    if (!taskArgumentFollowsEndOfOptions(settings.args)) throw new Error(`subscriptions.${id}.args must put "--" before a ${TASK_PLACEHOLDER} argument, or leave ${TASK_PLACEHOLDER} out to send the task on stdin`);
    for (const [key, max] of [["runsPerHour", 10000], ["runsPerDay", 100000], ["maxRunTimeMs", 86_400_000], ["maxOutputBytes", 16_777_216]] as const) {
      if (!Number.isSafeInteger(settings[key]) || settings[key] < 1 || settings[key] > max) throw new Error(`subscriptions.${id}.${key} must be a whole number from 1 to ${max}`);
    }
    return [id, { ...settings, args: [...settings.args] }];
  })) as SubscriptionConfig;
}
