import { looksSecret } from "./browser.js";

export type Shape = "one line" | "lines" | "exact";

const UNSEEN = /[\p{C}\p{Z}\s]+/gu;
const UNSEEN_BUT_LINES = /[^\P{C}\n]|[\p{Zl}\p{Zp}\r\v\f]/gu;
const UNSEEN_BUT_SPACES = /[^\P{C}]|[^\P{Z} ]/gu;
const MANY_LINES = /\n{3,}/g;
const CUT = "... (cut)";
const PASSWORD = "(a password)";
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

const isPasswordName = (name: string): boolean => looksSecret({ tag: "input", type: "", wasPassword: false, inputMode: "", maxLength: 0, names: name.toLowerCase() });

type Decode = (value: string) => string;

const fromJson: Decode = (value) => {
  try {
    return String(JSON.parse(value));
  } catch {
    return value;
  }
};

const PASSWORD_PLACES: [RegExp, Decode][] = [
  [/((?:^|&)([^=&]*)=)([^&]*)/g, plain],
  [/("((?:[^"\\]|\\.)*)"\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d[\d.]*)/g, fromJson],
  [/(name="([^"]*)"\r\n(?:[^\r\n]+\r\n)*\r\n)([\s\S]*?)(?=\r\n--)/g, (value) => value],
];

function passwordWords(password: string, isKnown: (password: string) => boolean): string {
  if (!password.includes(OTHER_PASSWORD) && isKnown(password)) return PASSWORD;
  return `${OTHER_PASSWORD}: ${password.length} characters)`;
}

export function withoutPasswords(body: string, isKnown: (password: string) => boolean): string {
  return PASSWORD_PLACES.reduce(
    (text, [place, decode]) => text.replace(place, (all: string, before: string, name: string, value: string) => (isPasswordName(plain(name)) ? `${before}${passwordWords(decode(value), isKnown)}` : all)),
    body,
  );
}

function plain(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}
