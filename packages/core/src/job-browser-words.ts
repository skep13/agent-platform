import { looksSecret } from "./browser.js";
import { A_PASSWORD, type Hide, type SeenPasswords } from "./job-browser-passwords.js";

export type Shape = "one line" | "lines" | "exact";

const UNSEEN = /[\p{C}\p{Z}\s]+/gu;
const UNSEEN_BUT_LINES = /[^\P{C}\n]|[\p{Zl}\p{Zp}\r\v\f]/gu;
const UNSEEN_BUT_SPACES = /[^\P{C}]|[^\P{Z} ]/gu;
const MANY_LINES = /\n{3,}/g;
const CUT = "... (cut)";
const OTHER_PASSWORD = "(a password, but not one the page held when you were asked";

const codeOf = (char: string): string => `\\u{${char.codePointAt(0)!.toString(16)}}`;

const SHAPED: Record<Shape, (text: string) => string> = {
  "one line": (text) => text.replace(UNSEEN, " ").trim(),
  lines: (text) => text.replace(/\t/g, " ").replace(UNSEEN_BUT_LINES, "").replace(MANY_LINES, "\n\n"),
  exact: (text) => JSON.stringify(text).replace(UNSEEN_BUT_SPACES, codeOf),
};

export function fromPage(text: unknown, maxChars: number, shape: Shape = "one line"): string {
  const shaped = SHAPED[shape](typeof text === "string" ? text : "");
  return shaped.length > maxChars ? `${shaped.slice(0, maxChars - CUT.length)}${CUT}` : shaped;
}

export const quotedFromPage = (text: unknown, maxChars = Infinity): string => JSON.stringify(fromPage(text, maxChars));

const PASSWORD_WORD = /pwd|pass|secret|token|otp|^(?:pin|pw|key|code)|(?:pin|pw|key|code)s?$/;
const WORD_STARTS = /([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g;
const NOT_LETTERS = /[^\p{L}]+/gu;

export function isPasswordName(name: string): boolean {
  const words = name.replace(WORD_STARTS, "$1$2 ").toLowerCase().split(NOT_LETTERS);
  return [...words, words.join("")].some((word) => PASSWORD_WORD.test(word)) || looksSecret({ tag: "input", type: "", wasPassword: false, inputMode: "", maxLength: 0, names: name.toLowerCase() });
}

export interface SentView {
  hide: Hide;
  isHeld: (value: string) => boolean;
  isSeen: (value: string) => boolean;
  otherWords: (value: string) => string;
  isJudged: (name: string, value: string) => boolean;
}

const NUMBER = /^-?\d+(?:\.\d+)?$/;
const MEDIA_TYPE = /^[\w.+-]+\/[\w.+-]+$/;
const USUAL_CHARSET = /^charset=utf-8$/i;
const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(?:;|$)/i;
const PARTS_TYPE = /^multipart\/form-data\s*;(?:.*;)?\s*boundary="?([^";]+)"?/i;
const PLAIN_PART = /^\r\nContent-Disposition: form-data; name="([^"\r\n]*)"\r\n\r\n([^]*)\r\n$/i;
const JSON_TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|-?\d[\d.eE+-]*|true|false|null/g;
const ADDRESS_PARTS = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#[^]*)?$/i;
const NAME_AND_PASSWORD = /^[^]*@/;

export const characters = (count: number): string => `${count} ${count === 1 ? "character" : "characters"}`;

const kindWords = (value: string): string => (value === "" ? "(empty)" : `(${NUMBER.test(value) ? "a number" : "text"}, ${characters(value.length)})`);

export const otherPasswordWords = (password: string): string => `${OTHER_PASSWORD}: ${characters(password.length)})`;

export const pageView = (passwords: SeenPasswords): SentView => ({
  hide: (text) => passwords.hide(text),
  isHeld: (value) => passwords.has(value),
  isSeen: () => false,
  otherWords: (value) => `(hidden, ${characters(value.length)})`,
  isJudged: () => true,
});

function valueWords(name: string, value: string, asWritten: string, { hide, isHeld, isSeen, otherWords, isJudged }: SentView): string {
  if (value === "") return isJudged(name, value) ? "" : kindWords(value);
  if (isHeld(value)) return A_PASSWORD;
  if (isPasswordName(name) || isSeen(value)) return otherWords(value);
  return isJudged(name, value) ? hide(asWritten) : kindWords(value);
}

function pairWords(pair: string, view: SentView): string {
  const at = pair.indexOf("=");
  if (at < 0) return pair && (view.isJudged(plain(pair), "") ? view.hide(pair) : kindWords(plain(pair)));
  const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
  return `${view.hide(name)}=${valueWords(plain(name), plain(value), value, view)}`;
}

const pairsWords = (pairs: string, view: SentView): string => pairs.split("&").map((pair) => pairWords(pair, view)).join("&");

function partsWords(body: string, boundary: string, view: SentView): string {
  const [before, ...parts] = body.split(`--${boundary}`);
  const plainParts = parts.slice(0, -1).map((part) => PLAIN_PART.exec(part));
  if (before !== "" || !/^--(?:\r\n)?$/.test(parts.at(-1) ?? "") || plainParts.includes(null)) return kindWords(body);
  return plainParts.map((part) => `${view.hide(part![1]!)}=${valueWords(part![1]!, part![2]!, part![2]!, view)}`).join("&");
}

function jsonWords(body: string, view: SentView): string {
  let name = "";
  const words = (token: string, text: string | undefined, colon: string | undefined): string => {
    const value = text === undefined ? token : (JSON.parse(text) as string);
    if (colon === undefined) return valueWords(name, value, token, { ...view, isJudged: () => false });
    name = value;
    return `${JSON.stringify(view.hide(value))}${colon}`;
  };
  return body.replace(JSON_TOKEN, words);
}

function isJson(body: string): boolean {
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

export function bodyWords(body: string, type: string, view: SentView): string {
  const boundary = PARTS_TYPE.exec(type)?.[1];
  if (FORM_TYPE.test(type)) return pairsWords(body, view);
  if (boundary !== undefined) return partsWords(body, boundary, view);
  return isJson(body) ? jsonWords(body, view) : kindWords(body);
}

export function typeWords(type: string, hide: Hide): string {
  const [kind, ...settings] = type.split(";").map((part) => part.trim());
  const settingWords = (setting: string): string => {
    const at = setting.indexOf("=");
    if (USUAL_CHARSET.test(setting)) return setting;
    return at < 0 ? kindWords(setting) : `${hide(setting.slice(0, at))}=${kindWords(setting.slice(at + 1))}`;
  };
  return [MEDIA_TYPE.test(kind!) ? hide(kind!) : kindWords(kind!), ...settings.map(settingWords)].join(";");
}

export function isPlaceHidden(address: string, hide: Hide): boolean {
  const place = ADDRESS_PARTS.exec(address)?.[2] ?? address;
  return hide(place) !== place;
}

export function addressWords(address: string, view: SentView): string {
  const parts = ADDRESS_PARTS.exec(address);
  if (!parts) return view.hide(address);
  const [, scheme, place, path, query, hash = ""] = parts;
  const queryWords = query === undefined ? "" : `?${pairsWords(query.slice(1), view)}`;
  return `${scheme}${view.hide(place!.replace(NAME_AND_PASSWORD, `${A_PASSWORD}@`))}${view.hide(path!)}${queryWords}${view.hide(hash)}`;
}

function plain(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}
