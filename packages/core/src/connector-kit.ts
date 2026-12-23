export const MAX_TEXT = 16_000;
const CLIP_MARGIN = 64;
const TRUNCATED_RESULT = "\n[Truncated, see task timeline]";

export type Answer = { yes: boolean; who: string };
export type RecordValue = Record<string, unknown>;

export function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitText(text: string, size: number): string[] {
  const chunks: string[] = [];
  let current = "";
  const append = (piece: string) => {
    if (current.length + piece.length > size && current) {
      chunks.push(current);
      current = "";
    }
    current += piece;
  };
  for (const { segment } of graphemes.segment(text)) {
    if (segment.length <= size) append(segment);
    else for (const codePoint of segment) append(codePoint);
  }
  if (current) chunks.push(current);
  return chunks;
}

export function clipText(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  return `${splitText(text.slice(0, MAX_TEXT + CLIP_MARGIN), MAX_TEXT - TRUNCATED_RESULT.length)[0]}${TRUNCATED_RESULT}`;
}

export function describeOutcome(answer: Answer, app: string): string {
  if (answer.yes) return `Allowed once by ${answer.who}`;
  if (answer.who) return `Denied by ${answer.who}`;
  return `Closed without a ${app} answer. See the task timeline for the decision.`;
}
