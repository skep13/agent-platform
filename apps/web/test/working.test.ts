import { describe, expect, it } from "vitest";
import { waitingText } from "../src/working";

describe("what a busy chat says", () => {
  it("counts after ten seconds, and explains a long silence", () => {
    expect(waitingText(3)).toBe("Working");
    expect(waitingText(12)).toBe("Working, 12 s");
    expect(waitingText(75)).toMatch(/^Waiting for the model, 1 min 15 s\. It may be loading/);
  });
});
