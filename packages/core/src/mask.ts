import type { AgentMessage, ChatMessage } from "./llm.js";

export const HIDDEN_SECRET = "[secret hidden from this model]";

const WHOLE_SECRETS = [
  /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|xox[abeoprs]-[\w-]{10,}|xapp-[\w-]{20,}|AIza[\w-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}(?!\w))/g,
  /(?<![\w-])sk-(?=[\w-]{0,200}\d)[\w-]{20,}/g,
  /(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g,
  /(?<![\w:])\d{8,10}:(?=[\w-]{0,34}[A-Za-z])[\w-]{35}(?![\w-])/g,
];

const SECRET_WORD = "(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|auth[_-]?key)";
const NOT_HIDDEN_YET = "(?!\\[secret hidden)";
const ENV_LINE = new RegExp(`(?<![\\w.$-])([A-Z][A-Z0-9_]{0,60}?${SECRET_WORD.toUpperCase().replace(/\[_-\]\?/gi, "_?")}=)(?:(["'])${NOT_HIDDEN_YET}([^"'\\n$]{6,})\\2|${NOT_HIDDEN_YET}([^\\s"'$(]{6,}))`, "g");
const QUOTED_VALUE = new RegExp(`(?<![\\w-])([\\w-]{0,60}?${SECRET_WORD}["']?\\s{0,4}[:=]\\s{0,4})(["'\`])${NOT_HIDDEN_YET}([^"'\`\\s$]{8,})\\2`, "gi");
const PLAIN_VALUE = new RegExp(`(?<![\\w-])([\\w-]{0,60}?${SECRET_WORD}:[ \\t]{1,4})${NOT_HIDDEN_YET}([^\\s"'\`(){}<>,;$]{8,})(?=[ \\t]*(?:\\r?\\n|$))`, "gi");
const URL_PASSWORD = /(:\/\/[^\s:/@"']{0,100}:)(?!\[secret hidden)([^\s:/@"'$]{1,200})(?=@)/g;
const AUTHORIZATION = /(\b(?:Bearer|Basic) )([A-Za-z0-9+/=._~-]{16,})/g;

const mixesLettersAndDigits = (value: string): boolean => /\d/.test(value) && /[A-Za-z]/.test(value);
const isCodeReference = (value: string): boolean => /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(value);

export function maskSecrets(text: string): string {
  const withoutWhole = WHOLE_SECRETS.reduce((masked, pattern) => masked.replace(pattern, HIDDEN_SECRET), text);
  return withoutWhole
    .replace(URL_PASSWORD, `$1${HIDDEN_SECRET}`)
    .replace(AUTHORIZATION, (whole, scheme: string, value: string) => (mixesLettersAndDigits(value) ? `${scheme}${HIDDEN_SECRET}` : whole))
    .replace(ENV_LINE, (_whole, name: string, quote: string | undefined) => `${name}${quote ?? ""}${HIDDEN_SECRET}${quote ?? ""}`)
    .replace(QUOTED_VALUE, (whole, name: string, quote: string, value: string) => (mixesLettersAndDigits(value) ? `${name}${quote}${HIDDEN_SECRET}${quote}` : whole))
    .replace(PLAIN_VALUE, (whole, name: string, value: string) => (mixesLettersAndDigits(value) && !isCodeReference(value) ? `${name}${HIDDEN_SECRET}` : whole));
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

export const mentionsHiddenSecret = (args: Record<string, unknown>): boolean => JSON.stringify(args).includes(HIDDEN_SECRET);
