export const MAX_PASSWORD_CHARS = 64 * 1024;
export const MAX_PASSWORDS = 500;

const PART_CHARS = 100;
const HIDDEN_INSIDE_WORDS_FROM = 4;
const BITS_PER_BASE64_CHAR = 6;
const BYTE_SHIFTS_IN_BASE64 = [0, 1, 2];
const SPACE = /[\s\p{Z}+]/u;
const ANY_SPACES = "(?:[\\s\\p{Z}+]|%(?:25)*(?:20|09|0a|0b|0c|0d|2b|c2%(?:25)*a0)){1,64}";
const NOT_AFTER_A_WORD = "(?<=^|[^\\p{L}\\p{N}]|%[0-9a-f]{2})";
const NOT_BEFORE_A_WORD = "(?![\\p{L}\\p{N}])";

export const A_PASSWORD = "(a password)";
const LEFT_OUT = "(left out: the pages held more passwords than can be told apart)";

interface Hit {
  from: number;
  to: number;
  passwords: string[];
}

export type Hide = (text: string) => string;

const percentEncoded = (char: string): string => [...Buffer.from(char)].map((byte) => `%(?:25)*${byte.toString(16).padStart(2, "0")}`).join("");

const patternOfChar = (char: string): string => `(?:\\u{${char.codePointAt(0)!.toString(16)}}|${percentEncoded(char)})`;

function patternOf(text: string): string {
  let pattern = "";
  let isAfterSpace = false;
  for (const char of text) {
    const isSpace = SPACE.test(char);
    if (!isSpace) pattern += patternOfChar(char);
    else if (!isAfterSpace) pattern += ANY_SPACES;
    isAfterSpace = isSpace;
  }
  return pattern;
}

function partsOf(text: string): string[] {
  const chars = [...text];
  if (chars.length <= PART_CHARS) return [text];
  const parts = Array.from({ length: Math.floor(chars.length / PART_CHARS) }, (_, i) => chars.slice(i * PART_CHARS, (i + 1) * PART_CHARS).join(""));
  return [...parts, chars.slice(-PART_CHARS).join("")];
}

function inBase64(password: string): string[] {
  const bytes = Buffer.from(password);
  return BYTE_SHIFTS_IN_BASE64.flatMap((shift) => {
    const whole = Buffer.concat([Buffer.alloc(shift), bytes]);
    const [from, to] = [Math.ceil((shift * 8) / BITS_PER_BASE64_CHAR), Math.floor((whole.length * 8) / BITS_PER_BASE64_CHAR)];
    return [whole.toString("base64").slice(from, to), whole.toString("base64url").slice(from, to)];
  });
}

function patternsOf(password: string): RegExp[] {
  if ([...password].length < HIDDEN_INSIDE_WORDS_FROM) return [new RegExp(`${NOT_AFTER_A_WORD}(?=(${patternOf(password)})${NOT_BEFORE_A_WORD})`, "giu")];
  const forms = new Set([password, password.trim(), ...inBase64(password), Buffer.from(password).toString("hex")]);
  return [...new Set([...forms].flatMap(partsOf))].filter((part) => !isOnlySpace(part)).map((part) => new RegExp(`(?=(${patternOf(part)}))`, "giu"));
}

const isOnlySpace = (text: string): boolean => [...text].every((char) => SPACE.test(char));

function joined(hits: Hit[]): Hit[] {
  const all: Hit[] = [];
  for (const { from, to, passwords } of hits.sort((a, b) => a.from - b.from)) {
    const last = all.at(-1);
    if (last && from <= last.to) all[all.length - 1] = { from: last.from, to: Math.max(last.to, to), passwords: [...new Set([...last.passwords, ...passwords])] };
    else all.push({ from, to, passwords });
  }
  return all;
}

export class SeenPasswords {
  #patterns = new Map<string, RegExp[]>();
  #chars = 0;
  #isTooMany = false;

  get isTooMany(): boolean {
    return this.#isTooMany;
  }

  add(passwords: string[]): void {
    for (const password of passwords) {
      if (this.#patterns.has(password) || isOnlySpace(password)) continue;
      this.#chars += password.length;
      if (this.#chars >= MAX_PASSWORD_CHARS || this.#patterns.size >= MAX_PASSWORDS) {
        this.#isTooMany = true;
        return;
      }
      this.#patterns.set(password, patternsOf(password));
    }
  }

  has(text: string): boolean {
    return this.#patterns.has(text);
  }

  hide(text: string, wordsFor: (passwords: string[]) => string = () => A_PASSWORD): string {
    if (this.#isTooMany) return LEFT_OUT;
    const hits = [...this.#patterns].flatMap(([password, patterns]) => patterns.flatMap((pattern) => Array.from(text.matchAll(pattern), (found): Hit => ({ from: found.index, to: found.index + found[1]!.length, passwords: [password] }))));
    let shown = "";
    let at = 0;
    for (const { from, to, passwords } of joined(hits)) {
      shown += `${text.slice(at, from)}${wordsFor(passwords)}`;
      at = to;
    }
    return shown + text.slice(at);
  }
}
