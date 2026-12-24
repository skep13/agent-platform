const CRLF = /\r\n/g;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const INVISIBLE = "\\p{Cf}\\p{Default_Ignorable_Code_Point}";
const ZERO_WIDTH_JOINER = "\u200D";
const ZERO_WIDTH_NON_JOINER = "\u200C";
const TEXT_PRESENTATION_SELECTOR = "\uFE0E";
const EMOJI_PRESENTATION_SELECTOR = "\uFE0F";
const EMOJI_BEFORE_JOINER = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?$/u;
const EMOJI_AFTER_JOINER = /^\p{Extended_Pictographic}/u;
const JOINER_CONTEXT_CHARS = 4;
const FIRST_JOINING_SCRIPT_CODE = 0x2bc;
const BLACK_FLAG = "\u{1F3F4}";
const TAG_BASE_CODE = 0xe0000;
const TAG_END = "\u{E007F}";
const SUBDIVISION_FLAGS = ["gbeng", "gbsct", "gbwls"];
const JOINING_SCRIPTS = ["Arab", "Deva", "Beng", "Gujr", "Guru", "Orya", "Taml", "Telu", "Knda", "Mlym", "Sinh"];

const tagged = (letters: string): string => Array.from(letters, (letter) => String.fromCodePoint(TAG_BASE_CODE + letter.charCodeAt(0))).join("");
const SUBDIVISION_FLAG_SEQUENCES = SUBDIVISION_FLAGS.map((flag) => `${BLACK_FLAG}${tagged(flag)}${TAG_END}`).join("|");
const KEPT_SEQUENCE_OR_INVISIBLE = new RegExp(`[${INVISIBLE}]|${SUBDIVISION_FLAG_SEQUENCES}`, "gu");
const HIDDEN_IN_JSON = new RegExp(`[\\u007f-\\u009f\\u2028\\u2029${INVISIBLE}]`, "gu");
const INVISIBLE_CHARACTER = new RegExp(`^[${INVISIBLE}]$`, "u");
const VISIBLE_BASE = new RegExp(`^[^\\s\\p{Cc}${INVISIBLE}]$`, "u");
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;
const MARK = /^\p{M}$/u;
const ANY_JOINING_SCRIPT = new RegExp(`^[${JOINING_SCRIPTS.map((script) => `\\p{scx=${script}}`).join("")}]$`, "u");
const SCRIPT_MEMBERSHIP = JOINING_SCRIPTS.map((script) => new RegExp(`^\\p{scx=${script}}$`, "u"));
const DELETE_CODE = 0x7f;
const FIRST_C1_CODE = 0x80;
const LAST_C1_CODE = 0x9f;
const CARET_FLIP = 0x40;
const MIN_CODE_POINT_DIGITS = 4;

function controlMarker(code: number): string {
  if (code >= FIRST_C1_CODE) return `\\x${code.toString(16)}`;
  return code === DELETE_CODE ? "^?" : `^${String.fromCharCode(code ^ CARET_FLIP)}`;
}

const isControlCode = (code: number): boolean => (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= DELETE_CODE && code <= LAST_C1_CODE);

const CONTROL_MARKERS = new Map<string, string>(
  Array.from({ length: LAST_C1_CODE + 1 }, (_, code) => code)
    .filter(isControlCode)
    .map((code) => [String.fromCharCode(code), controlMarker(code)]),
);

const codePointMarker = (character: string): string =>
  `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(MIN_CODE_POINT_DIGITS, "0")}>`;

const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

function characterBefore(text: string, at: number): string {
  const unit = text.charCodeAt(at - 1);
  if (Number.isNaN(unit)) return "";
  const startsPair = isLowSurrogate(unit) && isHighSurrogate(text.charCodeAt(at - 2));
  return text.slice(startsPair ? at - 2 : at - 1, at);
}

function characterAfter(text: string, at: number): string {
  const code = text.codePointAt(at + 1);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function isInsideEmoji(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - JOINER_CONTEXT_CHARS), at);
  const after = text.slice(at + 1, at + 1 + JOINER_CONTEXT_CHARS);
  return EMOJI_BEFORE_JOINER.test(before) && EMOJI_AFTER_JOINER.test(after);
}

const mayJoin = (character: string): boolean => character !== "" && character.codePointAt(0)! >= FIRST_JOINING_SCRIPT_CODE;

const isJoiningScriptLetterOrMark = (character: string): boolean =>
  mayJoin(character) && ANY_JOINING_SCRIPT.test(character) && LETTER_OR_MARK.test(character);

const sharesJoiningScript = (first: string, second: string): boolean =>
  isJoiningScriptLetterOrMark(first) && isJoiningScriptLetterOrMark(second) && SCRIPT_MEMBERSHIP.some((script) => script.test(first) && script.test(second));

const endsJoinedSyllable = (before: string, after: string): boolean =>
  isJoiningScriptLetterOrMark(before) && MARK.test(before) && !INVISIBLE_CHARACTER.test(after);

const isBetweenSameScriptLetters = (text: string, at: number): boolean => sharesJoiningScript(characterBefore(text, at), characterAfter(text, at));

const isJoinedSyllableEnd = (text: string, at: number): boolean => endsJoinedSyllable(characterBefore(text, at), characterAfter(text, at));

const followsVisibleCharacter = (text: string, at: number): boolean => VISIBLE_BASE.test(characterBefore(text, at));

function isKept(character: string, at: number, text: string): boolean {
  switch (character) {
    case ZERO_WIDTH_JOINER:
      return isInsideEmoji(text, at) || isBetweenSameScriptLetters(text, at) || isJoinedSyllableEnd(text, at);
    case ZERO_WIDTH_NON_JOINER:
      return isBetweenSameScriptLetters(text, at);
    case TEXT_PRESENTATION_SELECTOR:
    case EMOJI_PRESENTATION_SELECTOR:
      return followsVisibleCharacter(text, at);
    default:
      return false;
  }
}

const isSubdivisionFlag = (match: string): boolean => match.startsWith(BLACK_FLAG);

function showInvisible(match: string, at: number, text: string): string {
  return isSubdivisionFlag(match) || isKept(match, at, text) ? match : codePointMarker(match);
}

export const printable = (text: string): string =>
  text.replace(CRLF, "\n").replace(CONTROL_CHARACTER, (character) => CONTROL_MARKERS.get(character)!).replace(KEPT_SEQUENCE_OR_INVISIBLE, showInvisible);

const unitEscape = (unit: string): string => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

export const printableJson = (value: unknown): string => JSON.stringify(value).replace(HIDDEN_IN_JSON, (character) => character.split("").map(unitEscape).join(""));
