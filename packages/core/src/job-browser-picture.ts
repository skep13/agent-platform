import { BrowserError } from "./browser.js";

export interface PageSnapshot {
  documents: { nodes: { nodeType?: number[]; nodeValue?: number[] }; layout: { text: number[] } }[];
  strings: string[];
}

export type HideStored = (text: string) => string;

export class PictureRefused extends BrowserError {}

export const PICTURE_OF_A_SECRET = "This page holds a secret the owner stored, and it cannot be hidden in a picture, so none was made.";
export const notChecked = (why: string): string => `No picture was made, because this page could not be checked whole for a secret the owner stored: ${why}.`;

const TEXT_NODE = 3;
const SLICE_CHARS = 256 * 1024;
const LONGEST_VALUE_ESCAPED_CHARS = 16 * 1024;
const APART = "\0";

function textsOf({ documents, strings }: PageSnapshot): string[] {
  const joined = (indexes: number[]): string => indexes.map((index) => strings[index] ?? "").join("");
  const inOrder = documents.flatMap(({ nodes: { nodeType = [], nodeValue = [] }, layout }) => [joined(nodeValue.filter((_, i) => nodeType[i] === TEXT_NODE)), joined(layout.text)]);
  return [...inOrder, strings.join(APART)];
}

const letOthersWork = () => new Promise<void>((done) => setImmediate(done));

export async function holdsStored(snapshot: PageSnapshot, hide: HideStored, mustGoOn: () => void): Promise<boolean> {
  for (const text of textsOf(snapshot)) {
    for (let from = 0; from < text.length; from += SLICE_CHARS) {
      const slice = text.slice(from, from + SLICE_CHARS + LONGEST_VALUE_ESCAPED_CHARS);
      if (hide(slice) !== slice) return true;
      await letOthersWork();
      mustGoOn();
    }
  }
  return false;
}
