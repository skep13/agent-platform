import { looksSecret } from "./browser.js";

export type Shape = "one line" | "lines" | "exact";

const UNSEEN = /[\p{C}\p{Z}\s]+/gu;
const UNSEEN_BUT_LINES = /[^\P{C}\n]|[\p{Zl}\p{Zp}\r\v\f]/gu;
const UNSEEN_BUT_SPACES = /[^\P{C}]|[^\P{Z} ]/gu;
const MANY_LINES = /\n{3,}/g;
const CUT = "... (cut)";
const PASSWORD = "(a password)";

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

const PASSWORD_PLACES = [
  /((?:^|&)([^=&]*)=)([^&]*)/g,
  /("((?:[^"\\]|\\.)*)"\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d[\d.]*)/g,
  /(name="([^"]*)"\r\n(?:[^\r\n]+\r\n)*\r\n)([\s\S]*?)(?=\r\n--)/g,
];

export function withoutPasswords(body: string): string {
  return PASSWORD_PLACES.reduce((text, place) => text.replace(place, (all: string, before: string, name: string) => (isPasswordName(plain(name)) ? `${before}${PASSWORD}` : all)), body);
}

function plain(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
}
