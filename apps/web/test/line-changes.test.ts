import { describe, expect, it } from "vitest";
import { lineChanges } from "../src/line-changes.js";

describe("what a changed skill shows", () => {
  it("marks the lines that go and come, and leaves far lines out", () => {
    const before = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
    expect(lineChanges(before, before.replace("five", "FIVE\nand more"))).toBe("@@\n three\n four\n-five\n+FIVE\n+and more\n six\n seven");
  });
  it("shows a change at the start, at the end, and from nothing", () => {
    expect(lineChanges("a\nb", "b\nc")).toBe("-a\n b\n+c");
    expect(lineChanges("", "a")).toBe("-\n+a");
    expect(lineChanges("a", "a")).toBe("@@");
  });
});
