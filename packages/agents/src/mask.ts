import type { ChatMessage } from "@agent-platform/registry";
import type { AgentMessage } from "./turns.js";
import { hidePrivateKeys } from "./private-keys.js";

export const HIDDEN_SECRET = "[secret hidden from this model]";
const NAMED_SECRET = "[secret hidden: ";
export const hiddenSecretNamed = (name: string): string => `${NAMED_SECRET}${name}]`;

const WHOLE_SECRETS = [
  /(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|xox[abeoprs]-[\w-]{10,}|xapp-[\w-]{20,}|AIza[\w-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}(?!\w))/g,
  /(?<![\w-])(?:SG\.[\w-]{16,64}\.[\w-]{16,64}|GOCSPX-[\w-]{20,}|hv[sbr]\.[\w-]{20,}|AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]{40,})/g,
  /(?<![\w-])(?:ABSK[A-Za-z0-9+/]{60,}={0,2}|bedrock-api-key-[A-Za-z0-9+/]{40,}={0,2}|ya29\.[\w.-]{20,})/g,
  /(?<![\w.-])[MNO][\w-]{23,27}\.[\w-]{6}\.(?=[\w-]{0,45}\d)[\w-]{27,45}(?![\w-])/g,
  /(?<![\w-])sk-(?=[\w-]{0,200}\d)[\w-]{20,}/g,
  /(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g,
  /(?<![\w:])\d{8,10}:(?=[\w-]{0,34}[A-Za-z])[\w-]{35}(?![\w-])/g,
];

const SECRET_WORD = "(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|auth[_-]?key)";
const NOT_HIDDEN_YET = "(?!\\[secret hidden)";
const ENV_LINE = new RegExp(`(?<![\\w.$-])([A-Z][A-Z0-9_]{0,60}?${SECRET_WORD.toUpperCase().replace(/\[_-\]\?/gi, "_?")}=)(?:(["'])${NOT_HIDDEN_YET}([^"'\\n$]{6,})\\2|${NOT_HIDDEN_YET}((?:(?!\\\\[nrt](?:[A-Za-z_][\\w.-]{0,60} ?[=:]|\\\\|$))[^\\s"'$(]){6,}|[^\\s"'$(]{6,}))`, "g");
const QUOTED_VALUE = new RegExp(`(?<![\\w-])([\\w-]{0,60}?${SECRET_WORD}(?:\\\\{0,8}["'])?\\s{0,4}[:=]\\s{0,4})(\\\\{0,8}["'\`])${NOT_HIDDEN_YET}([^"'\`\\s$]{8,}?)\\2`, "gi");
const PLAIN_VALUE = new RegExp(`(?<![\\w-])([\\w-]{0,60}?${SECRET_WORD}:[ \\t]{1,4})${NOT_HIDDEN_YET}([^\\s"'\`(){}<>,;$]{8,})(?=[ \\t]*(?:\\r?\\n|$))`, "gi");
const URL_PASSWORD = /(:\/\/[^\s:/@"']{0,100}:)(?!\[secret hidden)([^\s:/@"'$]{1,200})(?=@)/g;
const AUTHORIZATION = /(\b(?:Bearer|Basic) )([A-Za-z0-9+/=._~-]{16,})/g;

const LINE_START = "^(?:[ \\t]*\\d{1,6}\\t)?";
const UNQUOTED = "[^\\s\"'`(){}<>\\[\\],;$]";
const SETTING_LINE = new RegExp(`(${LINE_START}([+-]?[ \\t]*)(?:(?:export|set)[ \\t]+)?([\\w.-]{0,60}?${SECRET_WORD})([ \\t]{0,8}=[ \\t]{0,8}))${NOT_HIDDEN_YET}(${UNQUOTED}{4,})(?=[ \\t]*\\r?$)`, "gim");
const FLAG_VALUE = new RegExp(`((?<![\\w-])--[\\w-]{0,60}?(${SECRET_WORD})(=|[ \\t]{1,4}))${NOT_HIDDEN_YET}([^\\s"'\`(){}<>\\[\\],;|$\\\\]{4,})`, "gi");
const INLINE_VALUE = new RegExp(`(?<=[\\s?&;])([\\w-]{0,60}?(${SECRET_WORD})=)${NOT_HIDDEN_YET}([^\\s"'\`(){}<>\\[\\],;|&$\\\\]{6,})([\\s&]|$)?`, "gi");
const NPMRC_LINE = new RegExp(`(${LINE_START}[ \\t]*(?:\\/\\/[^\\s=]{1,200}:)?_(?:authToken|auth|password)[ \\t]{0,8}=[ \\t]{0,8}["']?)${NOT_HIDDEN_YET}([^\\s"'$]{6,})`, "gim");
const AWS_VALUE = new RegExp(`(\\baws_(?:secret_access_key|session_token)[ \\t]{0,40}[=:][ \\t]{0,8}["']?)${NOT_HIDDEN_YET}([A-Za-z0-9/+=]{16,})`, "gi");
const WEBHOOK = /(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)\/|(?:\w{1,10}\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/))([\w-]{3,}\/[\w/-]{10,})/gi;
const WORD_GAP = "\\s{1,8}(?:\\d{1,6}\\t\\s{0,8})?";
const NETRC_ENTRY = new RegExp(`(\\b(?:machine${WORD_GAP}\\S{1,200}|default)${WORD_GAP}login${WORD_GAP}\\S{1,200}(?:${WORD_GAP}account${WORD_GAP}\\S{1,200})?${WORD_GAP}password${WORD_GAP})${NOT_HIDDEN_YET}([^\\s"'$]{1,200})`, "g");
const CURL_USER = new RegExp(`(\\bcurl\\b(?:(?!curl\\b)[^\\n]|\\\\\\n){0,500}?\\s(?:-u|--user|--proxy-user|-U)[ =]?[ \\t]{0,4}["']?[^\\s:"'$]{1,100}:)${NOT_HIDDEN_YET}([^\\s"'$]{1,200})`, "g");

const mixesLettersAndDigits = (value: string): boolean => /\d/.test(value) && /[A-Za-z]/.test(value);
const isCodeReference = (value: string): boolean => /[.[]/.test(value) && /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\[\w+\])?$/.test(value);
const namesASecret = new RegExp(SECRET_WORD, "i");
const isStandIn = (value: string): boolean => /^(?:true|false|null|none|nil|undefined|x{3,}|\*{3,}|\.{3,})$/i.test(value) || /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z]+)$/.test(value) || /^(?:~|\.{0,2})\/|^\w+=/.test(value);
const isVariableName = (value: string): boolean => /^[A-Za-z_]\w*$/.test(value) && (value.includes("_") || namesASecret.test(value));
const isVersion = (value: string): boolean => /^[\^~]?v?\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|next|dev|pre|canary)[\d.]{0,12})?$/.test(value);
const isAddress = (value: string): boolean => /^https?:\/\/[\w.-]+(?::\d{1,5})?(?:\/(?:v\d{1,2}|[A-Za-z_.-]{0,20}))*$/.test(value);
const isNoSecret = (value: string): boolean => !mixesLettersAndDigits(value) || isVersion(value) || isAddress(value);
const isCountOf = (name: string, value: string): boolean => /^\d+$/.test(value) && !/pass/i.test(name);

const INI_HEADER = /^(?:[ \t]*\d{1,6}\t)?[ \t]*\[[A-Za-z][\w.:@/-]{0,60}(?: [\w."-]{1,60})?\][ \t]*\r?$/m;
const isSettingsText = (text: string): boolean => INI_HEADER.test(text);
const LONG_VALUE_CHARS = 16;

function isSecretSetting(name: string, assign: string, indent: string, value: string, isSettings: () => boolean): boolean {
  if (/^(?:self|this)\./.test(name) || isCodeReference(value) || isStandIn(value) || isCountOf(name, value)) return false;
  const isIndented = /[ \t]/.test(indent);
  if (!isIndented && isSettings()) return true;
  if (isVariableName(value)) return false;
  const isMixed = mixesLettersAndDigits(value);
  if (assign === "=") return !isIndented || (isMixed && value.length >= 6);
  const isUpperCaseName = name === name.toUpperCase();
  return isMixed && (isUpperCaseName || value.length >= LONG_VALUE_CHARS || /[^\w.]/.test(value));
}

function isSecretFlag(name: string, assign: string, value: string): boolean {
  if (isCodeReference(value) || isStandIn(value) || isVariableName(value) || isCountOf(name, value)) return false;
  return assign === "=" || (value.length >= 6 && mixesLettersAndDigits(value) && !value.startsWith("-"));
}

export function maskSecrets(text: string): string {
  let isSettings: boolean | undefined;
  const readsAsSettings = () => (isSettings ??= isSettingsText(text));
  const withoutWhole = WHOLE_SECRETS.reduce((masked, pattern) => masked.replace(pattern, HIDDEN_SECRET), hidePrivateKeys(text, HIDDEN_SECRET));
  return [URL_PASSWORD, WEBHOOK, AWS_VALUE, NPMRC_LINE, NETRC_ENTRY, CURL_USER]
    .reduce((masked, pattern) => masked.replace(pattern, `$1${HIDDEN_SECRET}`), withoutWhole)
    .replace(AUTHORIZATION, (whole, scheme: string, value: string) => (mixesLettersAndDigits(value) ? `${scheme}${HIDDEN_SECRET}` : whole))
    .replace(ENV_LINE, (_whole, name: string, quote: string | undefined) => `${name}${quote ?? ""}${HIDDEN_SECRET}${quote ?? ""}`)
    .replace(SETTING_LINE, (whole, start: string, indent: string, name: string, assign: string, value: string) => (isSecretSetting(name, assign, indent, value, readsAsSettings) ? `${start}${HIDDEN_SECRET}` : whole))
    .replace(FLAG_VALUE, (whole, start: string, name: string, assign: string, value: string) => (isSecretFlag(name, assign, value) ? `${start}${HIDDEN_SECRET}` : whole))
    .replace(INLINE_VALUE, (whole, start: string, name: string, value: string, after: string | undefined) => (after !== undefined && mixesLettersAndDigits(value) && isSecretFlag(name, "=", value) ? `${start}${HIDDEN_SECRET}${after}` : whole))
    .replace(QUOTED_VALUE, (whole, name: string, quote: string, value: string) => (isNoSecret(value) ? whole : `${name}${quote}${HIDDEN_SECRET}${quote}`))
    .replace(PLAIN_VALUE, (whole, name: string, value: string) => (isNoSecret(value) || isCodeReference(value) ? whole : `${name}${HIDDEN_SECRET}`));
}

function maskIn(value: unknown): unknown {
  if (typeof value === "string") return maskSecrets(value);
  if (Array.isArray(value)) return value.map(maskIn);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, maskIn(inner)]));
}

function maskArguments(raw: string): string {
  try {
    const args: unknown = JSON.parse(raw);
    const masked = JSON.stringify(maskIn(args));
    return masked === JSON.stringify(args) ? raw : masked;
  } catch {
    return maskSecrets(raw);
  }
}

export function maskMessages<M extends AgentMessage | ChatMessage>(messages: M[]): M[] {
  return messages.map((m) => ({
    ...m,
    ...(typeof m.content === "string" ? { content: maskSecrets(m.content) } : {}),
    ...("toolCalls" in m ? { toolCalls: m.toolCalls.map((c) => ({ ...c, arguments: maskArguments(c.arguments) })) } : {}),
  }));
}

export function mentionsHiddenSecret(args: Record<string, unknown>): boolean {
  const text = JSON.stringify(args);
  return text.includes(HIDDEN_SECRET) || text.includes(NAMED_SECRET);
}
