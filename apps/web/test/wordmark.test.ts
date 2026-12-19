import { describe, expect, it } from "vitest";
import { LETTERS as TERMINAL } from "../../../packages/core/src/letters";
import { LETTERS } from "../src/chat-lib";

describe("the block-letter wordmark", () => {
  it("has a five-row glyph for every letter and digit, so any brand.name can be drawn", () => {
    for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") {
      expect(LETTERS[ch], ch).toBeDefined();
      expect(LETTERS[ch]).toHaveLength(5);
      expect(new Set(LETTERS[ch]!.map((row) => row.length)).size, ch).toBe(1);
    }
  });

  it("draws the same letters as the terminal start-up screen", () => {
    expect(LETTERS).toEqual(TERMINAL);
  });
});
