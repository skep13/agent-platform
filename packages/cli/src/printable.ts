const CRLF = /\r\n/g;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const INVISIBLE_FORMAT = /\p{Cf}/gu;
const ZERO_WIDTH_JOINER = "\u200D";
const EMOJI_BEFORE_JOINER = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?$/u;
const EMOJI_AFTER_JOINER = /^\p{Extended_Pictographic}/u;
const JOINER_CONTEXT_CHARS = 4;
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

function isInsideEmoji(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - JOINER_CONTEXT_CHARS), at);
  const after = text.slice(at + 1, at + 1 + JOINER_CONTEXT_CHARS);
  return EMOJI_BEFORE_JOINER.test(before) && EMOJI_AFTER_JOINER.test(after);
}

function formatMarker(character: string, at: number, text: string): string {
  return character === ZERO_WIDTH_JOINER && isInsideEmoji(text, at) ? character : codePointMarker(character);
}

export const printable = (text: string): string =>
  text.replace(CRLF, "\n").replace(CONTROL_CHARACTER, (character) => CONTROL_MARKERS.get(character)!).replace(INVISIBLE_FORMAT, formatMarker);
