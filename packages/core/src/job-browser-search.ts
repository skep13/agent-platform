const SPACE = /[\t\n\v\f\r\p{Z}+]/u;
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const ONE_CODE = /%([0-9a-f]{2})/iy;
const CODE_OF_CODES = /%(?:25)*([0-9a-f]{2})/iy;
const MAX_LAYERS = 4;
const CODE_UNITS = 0x10000;
const ASCII_END = 0x80;
const BAD_CHAR = "\uFFFD";

interface Chars {
  chars: string[];
  from: number[];
  to: number[];
}

export interface Found {
  from: number;
  to: number;
  form: string;
}

function charsOf(text: string): Chars {
  const all: Chars = { chars: [], from: [], to: [] };
  let at = 0;
  for (const char of text) {
    all.chars.push(char);
    all.from.push(at);
    all.to.push((at += char.length));
  }
  return all;
}

function folded(char: string): string {
  return char.charCodeAt(0) < ASCII_END ? char.toLowerCase() : char.toUpperCase().toLowerCase();
}

function compared({ chars, from, to }: Chars): { text: string; from: number[]; to: number[] } {
  const units: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let isAfterSpace = false;
  chars.forEach((char, i) => {
    const isSpace = SPACE.test(char);
    if (isSpace && isAfterSpace) return void (ends[ends.length - 1] = to[i]!);
    if (!isSpace && UNSEEN.test(char)) return;
    isAfterSpace = isSpace;
    for (const unit of (isSpace ? " " : folded(char)).split("")) {
      units.push(unit);
      starts.push(from[i]!);
      ends.push(to[i]!);
    }
  });
  return { text: units.join(""), from: starts, to: ends };
}

export const formOf = (text: string): string => compared(charsOf(text)).text;

const bytesFrom = (firstByte: number): number => (firstByte < 0xc0 ? 1 : firstByte < 0xe0 ? 2 : firstByte < 0xf0 ? 3 : 4);

function decodedAt(text: string, at: number, code: RegExp): { char: string; end: number } | undefined {
  const bytes: number[] = [];
  let end = at;
  do {
    code.lastIndex = end;
    const found = code.exec(text);
    if (!found) return undefined;
    bytes.push(parseInt(found[1]!, 16));
    end = code.lastIndex;
  } while (bytes.length < bytesFrom(bytes[0]!));
  const char = Buffer.from(bytes).toString();
  return char.includes(BAD_CHAR) ? undefined : { char, end };
}

function decoded({ chars, from, to }: Chars, code: RegExp): Chars | undefined {
  const text = chars.join("");
  if (!text.includes("%")) return undefined;
  const indexAt: number[] = [];
  chars.forEach((char, i) => {
    for (let unit = 0; unit < char.length; unit++) indexAt.push(i);
  });
  const all: Chars = { chars: [], from: [], to: [] };
  let isChanged = false;
  for (let at = 0; at < text.length; ) {
    const i = indexAt[at]!;
    const found = chars[i] === "%" ? decodedAt(text, at, code) : undefined;
    const end = found?.end ?? at + chars[i]!.length;
    all.chars.push(found?.char ?? chars[i]!);
    all.from.push(from[i]!);
    all.to.push(to[indexAt[end - 1]!]!);
    isChanged ||= found !== undefined;
    at = end;
  }
  return isChanged ? all : undefined;
}

function layersOf(text: string): Chars[] {
  const layers = [charsOf(text)];
  for (let next = decoded(layers[0]!, ONE_CODE); next; next = decoded(next, layers.length < MAX_LAYERS ? ONE_CODE : CODE_OF_CODES)) {
    layers.push(next);
    if (layers.length > MAX_LAYERS) break;
  }
  return layers;
}

export class ManyWordSearch {
  #next = new Map<number, number>();
  #parents = [0];
  #units = [0];
  #depths = [0];
  #forms = new Map<number, string>();
  #alone: Set<string>;
  #longestAlone: number;
  #fallbacks: Int32Array;
  #longestHere: Int32Array;

  constructor(inside: Iterable<string>, alone: Iterable<string>) {
    for (const form of inside) this.#add(form);
    this.#alone = new Set(alone);
    this.#longestAlone = Math.max(0, ...[...this.#alone].map((form) => form.length));
    this.#fallbacks = new Int32Array(this.#parents.length);
    this.#longestHere = new Int32Array(this.#parents.length);
    for (const state of this.#shallowFirst()) {
      const parent = this.#parents[state]!;
      const fallback = parent === 0 ? 0 : this.#after(this.#fallbacks[parent]!, this.#units[state]!);
      this.#fallbacks[state] = fallback;
      this.#longestHere[state] = this.#forms.has(state) ? state : this.#longestHere[fallback]!;
    }
  }

  find(text: string): Found[] {
    return layersOf(text).flatMap((layer) => {
      const { text: written, from, to } = compared(layer);
      return [...this.#insideOf(written), ...this.#aloneIn(written)].map(({ from: first, to: end, form }) => ({ from: from[first]!, to: to[end - 1]!, form }));
    });
  }

  #add(form: string): void {
    let state = 0;
    for (let i = 0; i < form.length; i++) {
      const key = state * CODE_UNITS + form.charCodeAt(i);
      let next = this.#next.get(key);
      if (next === undefined) {
        next = this.#parents.length;
        this.#next.set(key, next);
        this.#parents.push(state);
        this.#units.push(form.charCodeAt(i));
        this.#depths.push(i + 1);
      }
      state = next;
    }
    if (state) this.#forms.set(state, form);
  }

  #shallowFirst(): number[] {
    const byDepth: number[][] = [];
    this.#depths.forEach((depth, state) => (byDepth[depth] ??= []).push(state));
    return byDepth.slice(1).flat();
  }

  #after(state: number, unit: number): number {
    for (let from = state; ; from = this.#fallbacks[from]!) {
      const next = this.#next.get(from * CODE_UNITS + unit);
      if (next !== undefined) return next;
      if (from === 0) return 0;
    }
  }

  #insideOf(text: string): Found[] {
    const found: Found[] = [];
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      state = this.#after(state, text.charCodeAt(i));
      const longest = this.#longestHere[state]!;
      if (longest) found.push({ from: i + 1 - this.#depths[longest]!, to: i + 1, form: this.#forms.get(longest)! });
    }
    return found;
  }

  #aloneIn(text: string): Found[] {
    const found: Found[] = [];
    if (!this.#alone.size) return found;
    const isInWord = (at: number): boolean => WORD_CHAR.test(text[at] ?? "");
    for (let from = 0; from < text.length; from++) {
      if (isInWord(from - 1)) continue;
      for (let to = from + 1; to <= Math.min(text.length, from + this.#longestAlone); to++) {
        const form = text.slice(from, to);
        if (this.#alone.has(form) && !isInWord(to)) found.push({ from, to, form });
      }
    }
    return found;
  }
}
