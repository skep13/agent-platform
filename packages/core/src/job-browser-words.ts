import { looksSecret } from "./browser.js";
import { A_PASSWORD, characters, cutTo, kindWords, type Hide, type SeenPasswords } from "./job-browser-passwords.js";

export type Shape = "one line" | "lines" | "exact";

const UNSEEN = /[\p{C}\p{Z}\s]+/gu;
const ODD_SPACES = /[\t\r\v\f\p{Zl}\p{Zp}]/gu;
const UNSEEN_BUT_LINES = /[^\P{C}\n]/gu;
const UNSEEN_BUT_SPACES = /[^\P{C}]|[^\P{Z} ]/gu;
const MANY_LINES = /\n{3,}/g;
const HELD_NOTE = " (the page holds this, or a part of it, as a password)";
const OTHER_PASSWORD = "(a password, but not one the page held when you were asked";

const codeOf = (char: string): string => `\\u{${char.codePointAt(0)!.toString(16)}}`;

const SHAPED: Record<Shape, (text: string) => string> = {
  "one line": (text) => text.replace(UNSEEN, " ").trim(),
  lines: (text) => text.replace(ODD_SPACES, " ").replace(UNSEEN_BUT_LINES, "").replace(MANY_LINES, "\n\n"),
  exact: (text) => JSON.stringify(text).replace(UNSEEN_BUT_SPACES, codeOf),
};

export function fromPage(text: unknown, maxChars: number, shape: Shape = "one line"): string {
  return cutTo(SHAPED[shape](typeof text === "string" ? text : ""), maxChars);
}

export const quotedFromPage = (text: unknown, maxChars = Infinity): string => JSON.stringify(fromPage(text, maxChars));

const PASSWORD_WORD = /^(?:pin|pass|passe|pw|cvc|cvv|csc|credentials?)$|(?:pwd|passwords?|passwd|passwort|motdepasse|passord|passphrase|passcode|passkey|secrets?|token|otp|loginpw|userpw)$/;
const PASSWORD_IN_PIECES = /pass(?:words?|wd|phrase|code|key)$/;
const OWNER_OF_A_CODE = "2fa|access|activation|admin|api|auth|authentication|authorization|backup|client|confirm|confirmation|db|device|email|encryption|gift|login|master|mfa|my|new|oauth|old|onetime|otp|pin|private|recovery|reset|root|secret|security|session|sign|signing|sms|ssh|tfa|totp|unlock|user|verification|verify|voucher|wifi";
const CODE_IN_ONE_WORD = new RegExp(`^(?:${OWNER_OF_A_CODE})(?:codes?|keys?|pass|pin|pw)$`);
const CODE_OWNER = new RegExp(`^(?:${OWNER_OF_A_CODE}|fa|time)$`);
const ORDINARY_KEY = /^(?:answer|cache|foreign|group|item|map|music|order|partition|primary|public|row|song|sort)$/;
const ORDINARY_PASS = /^(?:boarding|bus|day|museum|park|season|ski|train|travel)$/;
const MEASURE = /^(?:count|length|limit|max|min|total|type)$/;
const WORD_STARTS = /([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g;
const NOT_LETTERS = /[^\p{L}]+/gu;

function areWordsOfAPassword(words: string[]): boolean {
  const last = words.at(-1) ?? "";
  const others = words.slice(0, -1);
  if (words.some((word) => MEASURE.test(word))) return false;
  if (last === "pass") return !others.some((word) => ORDINARY_PASS.test(word));
  if (/^keys?$/.test(last)) return !others.some((word) => ORDINARY_KEY.test(word));
  if (/^codes?$/.test(last) && (!others.length || others.some((word) => CODE_OWNER.test(word)))) return true;
  return words.some((word) => PASSWORD_WORD.test(word) || CODE_IN_ONE_WORD.test(word)) || PASSWORD_IN_PIECES.test(words.join(""));
}

export function isPasswordName(name: string): boolean {
  const words = name.replace(WORD_STARTS, "$1$2 ").toLowerCase().split(NOT_LETTERS);
  return areWordsOfAPassword(words.filter(Boolean)) || looksSecret({ tag: "input", type: "", wasPassword: false, inputMode: "", maxLength: 0, names: name.toLowerCase() });
}

export interface SentView {
  hide: Hide;
  isHeld: (value: string) => boolean;
  isSeen: (value: string) => boolean;
  otherWords: (value: string) => string;
  isJudged: (name: string, value: string) => boolean;
  isShown: (name: string, value: string) => boolean;
}

const MEDIA_TYPE = /^[\w.+-]+\/[\w.+-]+$/;
const USUAL_CHARSET = /^charset=utf-8$/i;
const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(?:;|$)/i;
const PARTS_TYPE = /^multipart\/form-data\s*;(?:.*;)?\s*boundary="?([^";]+)"?/i;
const PLAIN_PART = /^\r\nContent-Disposition: form-data; name="([^"\r\n]*)"\r\n\r\n([^]*)\r\n$/i;
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*|true|false|null|[{}[\],]/g;
const PLAIN_NAME = /^[\w-]+$/;
const MAX_JSON_LINES = 10;
const MAX_JSON_NAME_CHARS = 80;
const NOTHING = "(nothing in it)";
const ADDRESS_PARTS = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#[^]*)?$/i;
const NAME_AND_PASSWORD = /^[^]*@/;

export const otherPasswordWords = (password: string): string => `${OTHER_PASSWORD}: ${characters(password.length)})`;

const hiddenWords = (value: string): string => `(hidden, ${characters(value.length)})`;

export const pageView = (passwords: SeenPasswords): SentView => ({
  hide: (text, maxChars) => passwords.hide(text, maxChars),
  isHeld: (value) => passwords.has(value),
  isSeen: () => false,
  otherWords: hiddenWords,
  isJudged: () => true,
  isShown: () => false,
});

export const QUESTION_VIEW: SentView = {
  hide: (text) => text,
  isHeld: () => false,
  isSeen: () => false,
  otherWords: hiddenWords,
  isJudged: () => true,
  isShown: () => false,
};

export const heldNote = (text: string, hide: Hide): string => (hide(text) === text ? "" : HELD_NOTE);

function valueWords(name: string, value: string, asWritten: string, { hide, isHeld, isSeen, otherWords, isJudged, isShown }: SentView): string {
  if (value === "") return isJudged(name, value) ? "" : kindWords(value);
  if (isShown(name, value)) return `${asWritten}${heldNote(asWritten, hide)}`;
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

interface Inside {
  isList: boolean;
  at: number;
  name: string;
  isEmpty: boolean;
}

function whereIn(insides: Inside[], hide: Hide): string {
  const names = insides.map(({ isList, at, name }) => (isList ? `[${at}]` : `.${PLAIN_NAME.test(name) ? hide(name) : quotedFromPage(hide(name))}`));
  return fromPage(names.join("").replace(/^\./, ""), MAX_JSON_NAME_CHARS);
}

function jsonLines(body: string, view: SentView): string[] {
  const lines: string[] = [];
  const insides: Inside[] = [];
  let count = 0;
  let isName = false;
  const add = (value: string, asWritten: string): void => {
    if (++count > MAX_JSON_LINES) return;
    const name = insides.findLast(({ isList }) => !isList)?.name ?? "";
    lines.push(`${whereIn(insides, view.hide)}: ${asWritten === "" ? NOTHING : valueWords(name, value, asWritten, { ...view, isJudged: () => false, isShown: () => false })}`);
  };
  for (const [token] of body.matchAll(JSON_TOKEN)) {
    const inside = insides.at(-1);
    if (token === "}" || token === "]") {
      insides.pop();
      if (inside!.isEmpty && insides.length) add("", "");
    } else if (token === ",") {
      if (inside!.isList) inside!.at++;
      else isName = true;
    } else if (isName && token.startsWith('"')) {
      Object.assign(inside!, { name: JSON.parse(token) as string, isEmpty: false });
      isName = false;
    } else {
      if (inside) inside.isEmpty = false;
      const isOpening = token === "{" || token === "[";
      if (isOpening) insides.push({ isList: token === "[", at: 0, name: "", isEmpty: true });
      else add(token.startsWith('"') ? (JSON.parse(token) as string) : token, token);
      isName = token === "{";
    }
  }
  return count > MAX_JSON_LINES ? [...lines, `and ${count - MAX_JSON_LINES} more`] : lines;
}

function isJson(body: string): boolean {
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

export function bodyWords(body: string, type: string, view: SentView): string | string[] {
  const boundary = PARTS_TYPE.exec(type)?.[1];
  if (FORM_TYPE.test(type)) return pairsWords(body, view);
  if (boundary !== undefined) return partsWords(body, boundary, view);
  return isJson(body) && /^\s*[{[]/.test(body) ? jsonLines(body, view) : kindWords(body);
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

function hashWords(hash: string, view: SentView): string {
  const at = hash.indexOf("?");
  if (at >= 0) return `${hashWords(hash.slice(0, at), view)}?${pairsWords(hash.slice(at + 1), view)}`;
  return hash.includes("=") ? `#${pairsWords(hash.slice(1), view)}` : view.hide(hash);
}

export function addressWords(address: string, view: SentView): string {
  const parts = ADDRESS_PARTS.exec(address);
  if (!parts) return view.hide(address);
  const [, scheme, place, path, query, hash = ""] = parts;
  const queryWords = query === undefined ? "" : `?${pairsWords(query.slice(1), view)}`;
  return `${scheme}${view.hide(place!.replace(NAME_AND_PASSWORD, `${A_PASSWORD}@`))}${view.hide(path!)}${queryWords}${hashWords(hash, view)}`;
}

function plain(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}
