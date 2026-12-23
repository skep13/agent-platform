import { posix, win32 } from "node:path";

export const SUBSCRIPTION_IDS = ["claude-code", "codex-cli", "opencode", "artycode"] as const;
export const TASK_PLACEHOLDER = "{task}";
const END_OF_OPTIONS = "--";
const SETTING_SOURCES = "--setting-sources";
const USER_SETTINGS_ONLY = "user";
const STRICT_MCP_CONFIG = "--strict-mcp-config";
const OPENCODE_RUN = "run";
const OWN_SERVER = "--standalone";
const OPENCODE_OPTIONS = [OWN_SERVER, "--model", "-m", "--agent", "--format", "--file", "-f", "--title", "--thinking", "--log-level", "--print-logs"];
const OFF_UNTIL_CORRECTED = "This worker is off; correct the entry and restart the core.";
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
  problem?: string;
}

export type SubscriptionConfig = Record<SubscriptionId, SubscriptionSettings>;

const COMMON = { enabled: false, runsPerHour: 4, runsPerDay: 20, maxRunTimeMs: 1_200_000, maxOutputBytes: 1_048_576, allowUnsandboxed: false };

export const DEFAULT_SUBSCRIPTIONS: SubscriptionConfig = {
  "claude-code": { ...COMMON, command: "claude", args: ["-p", "--input-format", "text", "--permission-mode", "acceptEdits", "--permission-prompts", "none", SETTING_SOURCES, USER_SETTINGS_ONLY, STRICT_MCP_CONFIG, "--output-format", "text"], routeLabel: "Claude subscription via Claude Code" },
  "codex-cli": { ...COMMON, command: "codex", args: ["-a", "never", "exec", "--color", "never", "--sandbox", "workspace-write", "-"], routeLabel: "ChatGPT subscription via Codex CLI" },
  // opencode's documented one-shot form is `opencode run "<prompt>"`; reading the prompt from stdin is not documented.
  opencode: { ...COMMON, command: "opencode", args: [OPENCODE_RUN, OWN_SERVER, END_OF_OPTIONS, TASK_PLACEHOLDER], routeLabel: "opencode with your own sign-ins" },
  // ArtyCode's `-p` takes the prompt as its value; joined to the flag, a task that starts with "-" stays the prompt.
  // auto-edit lets it edit without asking but not run commands, since a -p run cannot answer a question.
  artycode: { ...COMMON, command: "arty", args: ["--permission-mode", "auto-edit", "--rules", "off", `-p${TASK_PLACEHOLDER}`], routeLabel: "ArtyCode on your Arty brain" },
};

function taskArgumentFollowsEndOfOptions(args: string[]): boolean {
  const standalone = args.indexOf(TASK_PLACEHOLDER);
  return standalone < 0 || args.slice(0, standalone).includes(END_OF_OPTIONS);
}

function settingSourcesOf(args: string[]): (string | undefined)[] {
  return args.flatMap((arg, index) => (arg === SETTING_SOURCES ? [args[index + 1]] : arg.startsWith(`${SETTING_SOURCES}=`) ? [arg.slice(SETTING_SOURCES.length + 1)] : []));
}

function keepsRepositorySettingsOut(id: SubscriptionId, args: string[]): boolean {
  if (id !== "claude-code") return true;
  const sources = settingSourcesOf(args);
  return sources.length > 0 && sources.every((source) => source === USER_SETTINGS_ONLY) && args.includes(STRICT_MCP_CONFIG);
}

function ownServerChoices(args: string[]): boolean[] {
  return args.flatMap((arg, index) => {
    if (arg === OWN_SERVER) return [args[index + 1] !== "false"];
    return arg.startsWith(`${OWN_SERVER}=`) ? [arg === `${OWN_SERVER}=true`] : [];
  });
}

function beforeEndOfOptions(args: string[]): string[] {
  const end = args.indexOf(END_OF_OPTIONS);
  return end < 0 ? args : args.slice(0, end);
}

function startsItsOwnServer(id: SubscriptionId, args: string[]): boolean {
  if (id !== "opencode" || !args.includes(OPENCODE_RUN)) return true;
  return ownServerChoices(beforeEndOfOptions(args.slice(args.indexOf(OPENCODE_RUN) + 1))).at(-1) === true;
}

function namesOpencode(word: string): boolean {
  return word.split(/[\\/]/).at(-1)!.startsWith("opencode");
}

function wordsForOpencode(command: string, args: string[]): string[] {
  const words = beforeEndOfOptions(args);
  const run = words.indexOf(OPENCODE_RUN);
  const program = [command, ...(run < 0 ? words : words.slice(0, run))].findIndex(namesOpencode);
  if (program >= 0) return words.slice(program);
  return run < 0 ? [] : words.slice(run + 1);
}

function refusedOpencodeOption(id: SubscriptionId, command: string, args: string[]): string | undefined {
  if (id !== "opencode") return undefined;
  const options = wordsForOpencode(command, args).filter((word) => word.startsWith("-")).map((word) => word.split("=")[0]!);
  return options.find((option) => !OPENCODE_OPTIONS.includes(option));
}

function bareNameOrAbsolutePath(command: string): boolean {
  return posix.isAbsolute(command) || win32.isAbsolute(command) || !/[\\/]/.test(command);
}

function section(raw: unknown, name: string): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${name} must be a settings map`);
  return raw as Record<string, unknown>;
}

function readWorker(id: SubscriptionId, raw: unknown): SubscriptionSettings {
  const value = section(raw, `subscriptions.${id}`);
  for (const key of Object.keys(value)) if (!(key in DEFAULT_SUBSCRIPTIONS[id])) throw new Error(`subscriptions.${id}.${key} is not a known setting`);
  const settings = { ...DEFAULT_SUBSCRIPTIONS[id], ...value };
  for (const key of ["enabled", "allowUnsandboxed"] as const) if (typeof settings[key] !== "boolean") throw new Error(`subscriptions.${id}.${key} must be true or false`);
  for (const key of ["command", "routeLabel"] as const) if (typeof settings[key] !== "string" || !settings[key].trim() || /[\0\r\n]/.test(settings[key])) throw new Error(`subscriptions.${id}.${key} must be non-empty text without line breaks`);
  if (!bareNameOrAbsolutePath(settings.command)) throw new Error(`subscriptions.${id}.command must be a program name found on PATH or an absolute path`);
  if (!Array.isArray(settings.args) || settings.args.some((a) => typeof a !== "string" || a.includes("\0"))) throw new Error(`subscriptions.${id}.args must be a list of arguments`);
  if (!keepsRepositorySettingsOut(id, settings.args)) throw new Error(`subscriptions.${id}.args must keep "${SETTING_SOURCES} ${USER_SETTINGS_ONLY}" and "${STRICT_MCP_CONFIG}", so files in a repository cannot change Claude Code's permissions, hooks or MCP servers`);
  const refusedOption = refusedOpencodeOption(id, settings.command, settings.args);
  if (refusedOption) throw new Error(`subscriptions.${id}.args has "${refusedOption}", which is not one of the options a job may use (${OPENCODE_OPTIONS.join(", ")}). Others can send the work to another server, folder or session, or skip opencode's questions`);
  if (!startsItsOwnServer(id, settings.args)) throw new Error(`subscriptions.${id}.args must have "${OWN_SERVER}" after "${OPENCODE_RUN}", so the work never runs in opencode's background service, where the stop button and the time limit cannot reach it`);
  if (!taskArgumentFollowsEndOfOptions(settings.args)) throw new Error(`subscriptions.${id}.args must put "--" before a ${TASK_PLACEHOLDER} argument, or leave ${TASK_PLACEHOLDER} out to send the task on stdin`);
  for (const [key, max] of [["runsPerHour", 10000], ["runsPerDay", 100000], ["maxRunTimeMs", 86_400_000], ["maxOutputBytes", 16_777_216]] as const) {
    if (!Number.isSafeInteger(settings[key]) || settings[key] < 1 || settings[key] > max) throw new Error(`subscriptions.${id}.${key} must be a whole number from 1 to ${max}`);
  }
  return { ...settings, args: [...settings.args] };
}

function isSwitchedOff(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== "object" || Array.isArray(raw)) return false;
  const { enabled } = raw as { enabled?: unknown };
  return enabled === undefined || enabled === false;
}

export function normalizeSubscriptions(raw: unknown): SubscriptionConfig {
  const given = section(raw, "subscriptions");
  return Object.fromEntries(SUBSCRIPTION_IDS.map((id) => {
    try {
      return [id, readWorker(id, given[id] ?? undefined)];
    } catch (error) {
      return [id, { ...DEFAULT_SUBSCRIPTIONS[id], enabled: !isSwitchedOff(given[id]), problem: `${(error as Error).message}. ${OFF_UNTIL_CORRECTED}` }];
    }
  })) as SubscriptionConfig;
}

export function unknownWorkerProblems(raw: unknown): string[] {
  const unknown = Object.entries(section(raw, "subscriptions")).filter(([id, entry]) => !SUBSCRIPTION_IDS.includes(id as SubscriptionId) && !isSwitchedOff(entry));
  return unknown.map(([id]) => `subscriptions.${id} is not a worker Annex knows; the names are ${SUBSCRIPTION_IDS.join(", ")}. ${OFF_UNTIL_CORRECTED}`);
}
