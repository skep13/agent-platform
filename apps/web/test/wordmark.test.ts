import { describe, expect, it } from "vitest";
import { FONT, NAME } from "../src/chat-lib";

describe("the block-letter wordmark", () => {
  it("has a five-row glyph for every letter of the name", () => {
    for (const letter of NAME) {
      expect(FONT[letter], letter).toBeDefined();
      expect(FONT[letter]).toHaveLength(5);
    }
  });
});
