import { hiddenSecretNamed } from "./mask.js";

export interface NamedValue {
  name: string;
  value: string;
}

const FRAGMENT_CHARS = 12;
const SHORTEST_FORM = 8;
const SHORTEST_LINE = 16;
const BYTE_VALUES = 256;
const BASE64_GROUP = 3;
const BITS_PER_BYTE = 8;
const BITS_PER_BASE64_CHAR = 6;
const MAY_BE_ESCAPED = /[%&\\+\n]/;
const PRINTABLE = /^[\x20-\x7e]+$/;
const BASE64_TEXT = /^[A-Za-z0-9+/_-]+={0,2}$/;
const NAMED_ENTITIES: Record<string, string> = { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "apos" };

const inPattern = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const hexInAnyCase = (hex: string): string => hex.replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
const hexOf = (value: number, digits: number): string => hexInAnyCase(value.toString(16).padStart(digits, "0"));
const mixesLettersAndDigits = (text: string): boolean => /\d/.test(text) && /[A-Za-z]/.test(text);

function anyFormOf(char: string): string {
  if (char === "\n") return "(?:(?:\\r?\\n|(?:\\\\{1,4}r)?\\\\{1,4}n)(?:[ \\t]*\\d{1,6}\\t)?|(?:%0[dD])?%0[aA])";
  const code = char.codePointAt(0)!;
  const forms = [
    ...(/[^\w\s]/.test(char) ? [`\\\\{0,4}${inPattern(char)}`] : [inPattern(char)]),
    [...Buffer.from(char, "utf8")].map((byte) => `%${hexOf(byte, 2)}`).join(""),
    `&#0{0,6}${code};`,
    `&#[xX]0{0,6}${hexInAnyCase(code.toString(16))};`,
    ...(code < 0x10000 ? [`\\\\{1,4}u${hexOf(code, 4)}`] : []),
    ...(code < BYTE_VALUES ? [`\\\\{1,4}x${hexOf(code, 2)}`] : []),
    ...(NAMED_ENTITIES[char] ? [`&${NAMED_ENTITIES[char]};`] : []),
    ...(char === " " ? ["\\+"] : []),
  ];
  return `(?:${forms.join("|")})`;
}

function base64Cores(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((before) => {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64");
    const first = Math.ceil((before * BITS_PER_BYTE) / BITS_PER_BASE64_CHAR);
    const last = Math.floor(((before + bytes.length) * BITS_PER_BYTE) / BITS_PER_BASE64_CHAR);
    const core = encoded.slice(first, last);
    return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
  });
}

function decodedParts(value: string): string[] {
  if (!BASE64_TEXT.test(value) || value.replace(/=+$/, "").length % (BASE64_GROUP + 1) === 1) return [];
  const decoded = Buffer.from(value, "base64").toString("latin1");
  if (!PRINTABLE.test(decoded)) return [];
  return [decoded, ...(decoded.includes(":") ? [decoded.slice(decoded.indexOf(":") + 1)] : [])];
}

function encodedForms(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const hex = bytes.toString("hex");
  return [...base64Cores(bytes), hex, hex.toUpperCase()];
}

interface HiddenValue {
  mark: string;
  forms: string[];
  escaped: RegExp;
}

function plainTexts(value: string): string[] {
  const lines = value.includes("\n") ? value.split(/\r?\n/).filter((line) => line.length >= SHORTEST_LINE && !line.startsWith("-----")) : [];
  return [value, ...lines, ...decodedParts(value)].filter((text) => text.length >= SHORTEST_FORM);
}

export class SecretMask {
  private values = new Map<string, HiddenValue[]>();
  private fragments = new Map<string, string>();
  private starts = new Uint8Array(BYTE_VALUES * BYTE_VALUES);

  add({ name, value }: NamedValue): void {
    const mark = hiddenSecretNamed(name);
    const texts = plainTexts(value);
    const hidden = texts.map((text) => ({ mark, forms: [...new Set([text, ...encodedForms(text)])].filter((form) => form.length >= SHORTEST_FORM), escaped: new RegExp([...text.replaceAll("\r\n", "\n")].map(anyFormOf).join(""), "g") }));
    this.values.set(value, hidden);
    for (const text of texts) {
      this.addFragments(text, mark, mixesLettersAndDigits);
      for (const form of encodedForms(text)) this.addFragments(form, mark, () => true);
    }
  }

  private startOf(text: string, at: number): number {
    return (text.charCodeAt(at) % BYTE_VALUES) * BYTE_VALUES + (text.charCodeAt(at + 1) % BYTE_VALUES);
  }

  private addFragments(form: string, mark: string, isTelling: (fragment: string) => boolean): void {
    for (let at = 0; at + FRAGMENT_CHARS <= form.length; at++) {
      const fragment = form.slice(at, at + FRAGMENT_CHARS);
      if (!isTelling(fragment)) continue;
      this.fragments.set(fragment, mark);
      this.starts[this.startOf(fragment, 0)] = 1;
    }
  }

  readonly hide = (text: string): string => {
    if (!this.values.size || text.length < SHORTEST_FORM) return text;
    let out = text;
    for (const { mark, forms, escaped } of [...this.values.values()].flat()) {
      for (const form of forms) if (out.includes(form)) out = out.replaceAll(form, () => mark);
      if (MAY_BE_ESCAPED.test(out)) out = out.replace(escaped, () => mark);
    }
    return this.hideFragments(out);
  };

  private hideFragments(text: string): string {
    const kept: string[] = [];
    let done = 0;
    let at = 0;
    while (at + FRAGMENT_CHARS <= text.length) {
      const mark = this.starts[this.startOf(text, at)] ? this.fragments.get(text.slice(at, at + FRAGMENT_CHARS)) : undefined;
      if (mark === undefined) {
        at++;
        continue;
      }
      let end = at + FRAGMENT_CHARS;
      while (this.fragments.has(text.slice(end - FRAGMENT_CHARS + 1, end + 1))) end++;
      kept.push(text.slice(done, at), mark);
      done = at = end;
    }
    return done === 0 ? text : kept.join("") + text.slice(done);
  }

  readonly hideIn = <T>(value: T): T => (this.values.size ? (this.hideDeep(value) as T) : value);

  private hideDeep(value: unknown): unknown {
    if (typeof value === "string") return this.hide(value);
    if (Array.isArray(value)) return value.map((inner) => this.hideDeep(inner));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, this.hideDeep(inner)]));
  }
}
