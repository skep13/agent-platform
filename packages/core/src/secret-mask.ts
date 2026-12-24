import { hiddenSecretNamed } from "./mask.js";
import { decodedText, mayBeEscaped } from "./secret-forms.js";

export interface NamedValue {
  name: string;
  value: string;
}

interface Span {
  from: number;
  to: number;
  mark: string;
}

type Range = [from: number, to: number];

const FRAGMENT_CHARS = 12;
const SHORTEST_FORM = 8;
const SHORTEST_LINE = 16;
const BYTE_VALUES = 256;
const BASE64_GROUP = 3;
const BITS_PER_BYTE = 8;
const BITS_PER_BASE64_CHAR = 6;
const PRINTABLE = /^[\x20-\x7e]+$/;
const BASE64_TEXT = /^[A-Za-z0-9+/_-]+={0,2}$/;
const KEY_FILE_BORDER = /^-----.*$/gm;
const SIGN_IN_ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@([^/?#]*)/i;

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

function plainTexts(value: string): string[] {
  const lines = value.includes("\n") ? value.split(/\r?\n/).filter((line) => line.length >= SHORTEST_LINE && !line.startsWith("-----")) : [];
  return [value, ...lines, ...decodedParts(value)].filter((text) => text.length >= SHORTEST_FORM);
}

function publicParts(text: string): Range[] {
  const borders = [...text.matchAll(KEY_FILE_BORDER)].map((match): Range => [match.index, match.index + match[0].length]);
  const address = SIGN_IN_ADDRESS.exec(text);
  if (!address) return borders;
  const end = address[0].length;
  return [...borders, [0, address[1]!.length], [end - address[2]!.length, end]];
}

const isOneCharRepeated = (text: string): boolean => text === text[0]!.repeat(text.length);

class PieceIndex {
  private readonly pieces = new Map<string, string>();
  private readonly starts = new Uint8Array(BYTE_VALUES * BYTE_VALUES);
  private readonly wholes = new Map<string, string>();

  private startOf(text: string, at: number): number {
    return (text.charCodeAt(at) % BYTE_VALUES) * BYTE_VALUES + (text.charCodeAt(at + 1) % BYTE_VALUES);
  }

  addWhole(text: string, mark: string): void {
    if (text.length >= SHORTEST_FORM) this.wholes.set(text, mark);
  }

  addPieces(text: string, mark: string, isPublic: (from: number, to: number) => boolean = () => false): void {
    if (text.length < FRAGMENT_CHARS) return this.addWhole(text, mark);
    for (let at = 0; at + FRAGMENT_CHARS <= text.length; at++) {
      const piece = text.slice(at, at + FRAGMENT_CHARS);
      if (isOneCharRepeated(piece) || isPublic(at, at + FRAGMENT_CHARS)) continue;
      this.pieces.set(piece, mark);
      this.starts[this.startOf(piece, 0)] = 1;
    }
  }

  find(text: string): Span[] {
    const found: Span[] = [];
    for (const [whole, mark] of this.wholes) {
      for (let at = text.indexOf(whole); at !== -1; at = text.indexOf(whole, at + whole.length)) found.push({ from: at, to: at + whole.length, mark });
    }
    for (let at = 0; at + FRAGMENT_CHARS <= text.length; at++) {
      const mark = this.starts[this.startOf(text, at)] ? this.pieces.get(text.slice(at, at + FRAGMENT_CHARS)) : undefined;
      if (mark === undefined) continue;
      let to = at + FRAGMENT_CHARS;
      while (this.pieces.has(text.slice(to - FRAGMENT_CHARS + 1, to + 1))) to++;
      found.push({ from: at, to, mark });
      at = to - 1;
    }
    return found;
  }
}

function withMarks(text: string, found: Span[]): string {
  const kept: string[] = [];
  let done = 0;
  for (const { from, to, mark } of found.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (from >= done) kept.push(text.slice(done, from), mark);
    done = Math.max(done, to);
  }
  return kept.join("") + text.slice(done);
}

export class SecretMask {
  private readonly asWritten = new PieceIndex();
  private readonly unescaped = new PieceIndex();
  private isEmpty = true;

  get hidesSomething(): boolean {
    return !this.isEmpty;
  }

  add({ name, value }: NamedValue): void {
    const mark = hiddenSecretNamed(name);
    this.isEmpty = false;
    for (const text of plainTexts(value)) {
      const open = publicParts(text);
      const isPublic = (from: number, to: number): boolean => open.some(([first, last]) => from >= first && to <= last);
      this.asWritten.addWhole(text, mark);
      this.asWritten.addPieces(text, mark, isPublic);
      for (const form of encodedForms(text)) this.asWritten.addPieces(form, mark);
      const plain = decodedText(text);
      this.unescaped.addWhole(plain.text, mark);
      this.unescaped.addPieces(plain.text, mark, (from, to) => isPublic(plain.from[from]!, plain.to[to - 1]!));
    }
  }

  readonly hide = (text: string): string => {
    if (this.isEmpty || text.length < SHORTEST_FORM) return text;
    const found = this.asWritten.find(text);
    if (mayBeEscaped(text)) {
      const plain = decodedText(text);
      for (const { from, to, mark } of this.unescaped.find(plain.text)) found.push({ from: plain.from[from]!, to: plain.to[to - 1]!, mark });
    }
    return found.length ? withMarks(text, found) : text;
  };

  readonly hideIn = <T>(value: T): T => (this.isEmpty ? value : (this.hideDeep(value) as T));

  private hideDeep(value: unknown): unknown {
    if (typeof value === "string") return this.hide(value);
    if (Array.isArray(value)) return value.map((inner) => this.hideDeep(inner));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, this.hideDeep(inner)]));
  }
}
