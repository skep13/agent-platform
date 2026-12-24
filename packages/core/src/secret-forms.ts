export interface DecodedText {
  text: string;
  from: Uint32Array;
  to: Uint32Array;
}

const MAX_LAYERS = 8;
const LAST_ASCII = 0x7f;
const LAST_CODE_POINT = 0x10ffff;
const HEX = 16;
const NOT_ASCII = /[^\x00-\x7f]/;
const MAY_BE_ESCAPED = /[%&\\+\n]/;
const ESCAPED = /\\+(?:u([0-9a-f]{4})|x([0-9a-f]{2})|([nrt]))?|%(?:25)*([0-9a-f]{2})|&(?:#0*(\d{1,7})|#x0*([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));|\r?\n(?:[ \t]*\d{1,6}\t)?|\r/gi;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const LETTER_ESCAPES: Record<string, string> = { n: "\n", r: "", t: "\t" };

export const mayBeEscaped = (text: string): boolean => MAY_BE_ESCAPED.test(text);

const inBytes = (text: string): string => (NOT_ASCII.test(text) ? Buffer.from(text, "utf8").toString("latin1") : text);

function meaningOf(match: RegExpExecArray): string {
  const [all, unicode, byte, letter, percent, decimal, hex, entity] = match;
  const code = unicode ?? byte ?? hex;
  if (code !== undefined || decimal !== undefined) {
    const point = code === undefined ? Number(decimal) : parseInt(code, HEX);
    return point <= LAST_CODE_POINT ? inBytes(String.fromCodePoint(point)) : "";
  }
  if (letter !== undefined) return LETTER_ESCAPES[letter.toLowerCase()]!;
  if (percent !== undefined) return String.fromCharCode(parseInt(percent, HEX));
  if (entity !== undefined) return ENTITIES[entity.toLowerCase()]!;
  return all.includes("\n") ? "\n" : "";
}

class Rewriter {
  private readonly parts: string[] = [];
  private readonly from: Uint32Array;
  private readonly to: Uint32Array;
  private length = 0;

  constructor(
    private readonly source: DecodedText,
    capacity: number,
  ) {
    this.from = new Uint32Array(capacity);
    this.to = new Uint32Array(capacity);
  }

  keep(first: number, end: number): void {
    if (end <= first) return;
    this.parts.push(this.source.text.slice(first, end));
    this.from.set(this.source.from.subarray(first, end), this.length);
    this.to.set(this.source.to.subarray(first, end), this.length);
    this.length += end - first;
  }

  replace(first: number, end: number, text: string): void {
    this.parts.push(text);
    this.from.fill(this.source.from[first]!, this.length, this.length + text.length);
    this.to.fill(this.source.to[end - 1]!, this.length, this.length + text.length);
    this.length += text.length;
  }

  finish(): DecodedText {
    return { text: this.parts.join(""), from: this.from.subarray(0, this.length), to: this.to.subarray(0, this.length) };
  }
}

function asWritten(text: string): DecodedText {
  const from = Uint32Array.from({ length: text.length }, (_, at) => at);
  const plain: DecodedText = { text, from, to: from.map((at) => at + 1) };
  if (!NOT_ASCII.test(text)) return plain;
  const bytes = new Rewriter(plain, Buffer.byteLength(text, "utf8"));
  for (let at = 0; at < text.length; ) {
    const point = text.codePointAt(at)!;
    const end = at + (point > 0xffff ? 2 : 1);
    if (point <= LAST_ASCII) bytes.keep(at, end);
    else bytes.replace(at, end, inBytes(text.slice(at, end)));
    at = end;
  }
  return bytes.finish();
}

function withoutOneLayer(source: DecodedText): DecodedText {
  const next = new Rewriter(source, source.text.length);
  let done = 0;
  for (const match of source.text.matchAll(ESCAPED)) {
    next.keep(done, match.index);
    done = match.index + match[0].length;
    next.replace(match.index, done, meaningOf(match));
  }
  next.keep(done, source.text.length);
  return next.finish();
}

export function decodedText(text: string): DecodedText {
  let decoded = asWritten(text);
  for (let layer = 0; layer < MAX_LAYERS; layer++) {
    const next = withoutOneLayer(decoded);
    if (next.text === decoded.text) break;
    decoded = next;
  }
  return { ...decoded, text: decoded.text.replaceAll("+", " ") };
}
