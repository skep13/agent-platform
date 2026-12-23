const KEY_MARK = /-----(BEGIN|END) (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_HEADERS = /(?:\b|(?<=\\[nrt]))(?:(?:Proc-Type|DEK-Info): ?[\w,-]{1,80}|(?:Version|Comment|Hash|Charset): [^\\\r\n]{0,100})/g;
const MOST_KEY_LINES = 500;
const MOST_EMPTY_LINES = 8;
const MOST_PREFIX_CHARS = 300;
const KEY_LINE_CHARS = 16;
const UNMISTAKABLE_CHARS = 32;
const MOST_PADDING = 2;
const FEWEST_KEY_CHARS = 16;

const KEY_CHAR = /[A-Za-z0-9+/]/;
const AFTER_A_LINE = /[\s"'`,;\\)\]|*>.…]/;
const BEFORE_A_LINE = /[\s"'`,;:#*+\-|<>!%/.\d]/;
const PIECE_GAP = /\s+|\\[nrt]/g;

interface KeyText {
  end: number;
  text: string;
  prefix: string;
}

type Reading = "key" | "empty" | "other";

interface Place {
  beforeMark: string;
  isAfterKey: boolean;
  isLast: boolean;
}

const withoutHeaders = (line: string): string => line.replace(KEY_HEADERS, (header) => " ".repeat(header.length));
const shapeOf = (prefix: string): string => prefix.slice(-MOST_PREFIX_CHARS).replace(/\d+/g, "0").trim();

function endOfKeyText(line: string): number {
  let end = line.length;
  while (end > 0) {
    const last = line[end - 1]!;
    const before = line[end - 2] ?? "";
    if (/[nrt]/.test(last) && before === "\\") end -= 2;
    else if (AFTER_A_LINE.test(last) || (/[+/]/.test(last) && AFTER_A_LINE.test(before))) end -= 1;
    else break;
  }
  return end;
}

function lastKeyText(line: string): KeyText {
  const end = endOfKeyText(line);
  let start = end;
  while (start > 0 && end - start < MOST_PADDING && line[start - 1] === "=") start--;
  while (start > 0 && KEY_CHAR.test(line[start - 1]!)) start--;
  return { end, text: line.slice(start, end), prefix: line.slice(0, start) };
}

function isLinePrefix(prefix: string): boolean {
  let end = prefix.length;
  while (end > 0 && BEFORE_A_LINE.test(prefix[end - 1]!)) end--;
  if (end === 0) return true;
  if (end > MOST_PREFIX_CHARS) return false;
  const [name, marks] = [prefix.slice(0, end), prefix.slice(end)];
  return /^[brfu]$/i.test(name) ? /^["'`]/.test(marks) : /[:\-|\t]/.test(marks) && !/[(){}=]/.test(name);
}

const isUnmistakable = (text: string): boolean => text.length >= UNMISTAKABLE_CHARS && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);
const isWord = (text: string): boolean => /^[A-Za-z]?[a-z]*$/.test(text);

function readingOf({ text, prefix }: KeyText, { beforeMark, isAfterKey, isLast }: Place): Reading {
  if (isUnmistakable(text)) return "key";
  if (!isLinePrefix(prefix) && shapeOf(prefix) !== beforeMark) return "other";
  if (text.length >= KEY_LINE_CHARS) return "key";
  if (/^(?:\d{0,7}|[+/=]*)$/.test(text)) return "empty";
  return isAfterKey && (isLast || !isWord(text)) ? "key" : "other";
}

function* piecesOf(line: string): Generator<{ start: number; piece: string }> {
  let start = 0;
  for (const gap of line.matchAll(PIECE_GAP)) {
    yield { start, piece: line.slice(start, gap.index) };
    start = gap.index + gap[0].length;
  }
  yield { start, piece: line.slice(start) };
}

function readInPieces(line: string, place: Place): { reading: Reading; end: number } {
  let end = 0;
  let hasFullLine = false;
  for (const { start, piece } of piecesOf(line)) {
    const found = lastKeyText(piece);
    const reading = readingOf(found, { ...place, isAfterKey: place.isAfterKey || end > 0, isLast: place.isLast && start + piece.length === line.length });
    if (reading === "other") return { reading, end: hasFullLine ? end : 0 };
    hasFullLine ||= found.text.length >= KEY_LINE_CHARS;
    if (reading === "key") end = start + found.end;
  }
  if (end > 0 && !hasFullLine) return { reading: "other", end: 0 };
  return { reading: end > 0 ? "key" : "empty", end };
}

function isOnlyPrefix(line: string, beforeMark: string): boolean {
  const shape = shapeOf(line);
  return line.length <= MOST_PREFIX_CHARS && shape.startsWith(beforeMark) && !/[A-Za-z0-9]/.test(shape.slice(beforeMark.length).replace(/\\[nrt]/g, ""));
}

function readLine(line: string, place: Place): { reading: Reading; end: number } {
  if (isOnlyPrefix(line, place.beforeMark)) return { reading: "empty", end: 0 };
  const whole = lastKeyText(line);
  const reading = readingOf(whole, place);
  return reading === "other" ? readInPieces(line, place) : { reading, end: reading === "key" ? whole.end : 0 };
}

function endOfUnclosedKey(text: string, mark: number, from: number, to: number): number | undefined {
  let keyEnd: number | undefined;
  let start = from;
  let empty = 0;
  const beforeMark = shapeOf(text.slice(Math.max(0, mark - MOST_PREFIX_CHARS), mark).split("\n").at(-1)!);
  for (const raw of text.slice(from, to).split("\n", MOST_KEY_LINES)) {
    const stop = start + raw.length;
    const line = withoutHeaders(raw);
    const isMarkLine = start === from;
    const { reading, end } = readLine(line, { beforeMark, isAfterKey: keyEnd !== undefined, isLast: stop === text.length });
    if (end > 0) keyEnd = start + end;
    if (reading === "key") empty = 0;
    else if (reading === "empty") empty += isMarkLine ? 0 : 1;
    else if (end > 0 || !isMarkLine) break;
    if (empty > MOST_EMPTY_LINES) break;
    start = stop + 1;
  }
  return keyEnd;
}

const holdsAKey = (between: string): boolean => between.replace(/[^A-Za-z0-9+/=]+/g, "").length >= FEWEST_KEY_CHARS;

function endOfKey(text: string, mark: RegExpExecArray, next: RegExpExecArray | undefined): number | undefined {
  const afterMark = mark.index + mark[0].length;
  if (next?.[1] !== "END") return endOfUnclosedKey(text, mark.index, afterMark, next?.index ?? text.length);
  return holdsAKey(text.slice(afterMark, next.index)) ? next.index + next[0].length : undefined;
}

export function hidePrivateKeys(text: string, hidden: string): string {
  const marks = [...text.matchAll(KEY_MARK)];
  const kept: string[] = [];
  let done = 0;
  marks.forEach((mark, i) => {
    if (mark[1] !== "BEGIN") return;
    const end = endOfKey(text, mark, marks[i + 1]);
    if (end === undefined) return;
    kept.push(text.slice(done, mark.index), hidden);
    done = end;
  });
  return done === 0 ? text : kept.join("") + text.slice(done);
}
