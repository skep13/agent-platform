import { formOf, ManyWordSearch, type Found } from "./job-browser-search.js";

export const MAX_PASSWORD_CHARS = 16 * 1024;
export const MAX_PASSWORDS = 500;

const PART_CHARS = 100;
const HIDDEN_INSIDE_WORDS_FROM = 4;
const BITS_PER_BASE64_CHAR = 6;
const BYTE_SHIFTS_IN_BASE64 = [0, 1, 2];
const NUMBER = /^-?\d+(?:\.\d+)?$/;

export const A_PASSWORD = "(a password)";

const CUT = "... (cut)";
const READ_PAST_THE_CUT = 1_000;

export type Hide = (text: string, maxChars?: number) => string;
type OtherWords = (password: string) => string | undefined;

export const cutTo = (text: string, maxChars: number): string => (text.length > maxChars ? `${text.slice(0, maxChars - CUT.length)}${CUT}` : text);

export const characters = (count: number): string => `${count} ${count === 1 ? "character" : "characters"}`;

export const kindWords = (value: string): string => (value === "" ? "(empty)" : `(${NUMBER.test(value) ? "a number" : "text"}, ${characters(value.length)})`);

function partsOf(form: string): string[] {
  if (form.length <= PART_CHARS) return [form];
  const parts = Array.from({ length: Math.floor(form.length / PART_CHARS) }, (_, i) => form.slice(i * PART_CHARS, (i + 1) * PART_CHARS));
  return [...parts, form.slice(-PART_CHARS)];
}

function inBase64(password: string): string[] {
  const bytes = Buffer.from(password);
  return BYTE_SHIFTS_IN_BASE64.flatMap((shift) => {
    const whole = Buffer.concat([Buffer.alloc(shift), bytes]);
    const [from, to] = [Math.ceil((shift * 8) / BITS_PER_BASE64_CHAR), Math.floor((whole.length * 8) / BITS_PER_BASE64_CHAR)];
    return [whole.toString("base64").slice(from, to), whole.toString("base64url").slice(from, to)];
  });
}

const isShort = (password: string): boolean => formOf(password).trim().length < HIDDEN_INSIDE_WORDS_FROM;

function formsOf(password: string): string[] {
  const form = formOf(password);
  if (isShort(password)) return [form.trim()];
  const encoded = [...inBase64(password), Buffer.from(password).toString("hex")].map(formOf);
  return [...new Set([form, form.trim(), ...encoded].flatMap(partsOf))];
}

function joined(found: Found[], otherWordsOf: OtherWords): { from: number; to: number; words: string | undefined }[] {
  const all: { from: number; to: number; words: string | undefined }[] = [];
  for (const { from, to, form } of found.sort((a, b) => a.from - b.from)) {
    const last = all.at(-1);
    if (!last || from > last.to) all.push({ from, to, words: otherWordsOf(form) });
    else {
      last.to = Math.max(last.to, to);
      last.words ??= otherWordsOf(form);
    }
  }
  return all;
}

export class SeenPasswords {
  #seen = new Set<string>();
  #passwordsOf = new Map<string, string[]>();
  #search: ManyWordSearch | undefined;
  #chars = 0;
  #isTooMany = false;

  get isTooMany(): boolean {
    return this.#isTooMany;
  }

  add(passwords: string[]): void {
    for (const password of passwords) {
      if (this.#seen.has(password)) continue;
      this.#chars += password.length;
      if (this.#chars >= MAX_PASSWORD_CHARS || this.#seen.size >= MAX_PASSWORDS) {
        this.#isTooMany = true;
        return;
      }
      this.#seen.add(password);
      this.#search = undefined;
      for (const form of formsOf(password)) {
        if (!form.trim()) continue;
        const sameForm = this.#passwordsOf.get(form);
        if (sameForm) sameForm.push(password);
        else this.#passwordsOf.set(form, [password]);
      }
    }
  }

  has(text: string): boolean {
    return this.#seen.has(text);
  }

  hide(whole: string, maxChars = Infinity, otherWords: OtherWords = () => undefined): string {
    if (this.#isTooMany) return whole && kindWords(whole);
    if (!this.#passwordsOf.size) return cutTo(whole, maxChars);
    const text = whole.slice(0, maxChars + READ_PAST_THE_CUT);
    const known = new Map<string, string | undefined>();
    const otherWordsOf = (form: string): string | undefined => {
      if (!known.has(form)) known.set(form, this.#passwordsOf.get(form)!.map(otherWords).find((words) => words !== undefined));
      return known.get(form);
    };
    let shown = "";
    let at = 0;
    for (const { from, to, words } of joined(this.#searchNow().find(text), otherWordsOf)) {
      if (from >= maxChars) break;
      shown += `${text.slice(at, from)}${words ?? A_PASSWORD}`;
      at = to;
    }
    if (whole.length <= maxChars) return shown + text.slice(at);
    return `${shown}${text.slice(at, Math.max(at, maxChars))}${CUT}`;
  }

  #searchNow(): ManyWordSearch {
    if (this.#search) return this.#search;
    const forms = [...this.#passwordsOf.keys()];
    const isInside = (form: string): boolean => form.trim().length >= HIDDEN_INSIDE_WORDS_FROM;
    this.#search = new ManyWordSearch(forms.filter(isInside), forms.filter((form) => !isInside(form)));
    return this.#search;
  }
}
