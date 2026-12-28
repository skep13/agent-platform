import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");
const files = readdirSync(SRC).filter((f) => /\.(tsx?|css)$/.test(f));
/** Emoji, and the arrows, shapes and ticks that look different on every computer. */
const GLYPH = /[\u2190-\u21ff\u2300-\u23ff\u25a0-\u27bf\u2b00-\u2bff\ufe0f\uff0b\u2039\u203a\u{1f000}-\u{1faff}]|>\s*[×+]\s*</u;

describe("icons in the app", () => {
  it.each(files)("%s draws them, with no emoji or symbols", (file) => {
    const found = readFileSync(join(SRC, file), "utf8").split("\n").flatMap((line, i) => (GLYPH.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(found).toEqual([]);
  });

  it("has a drawing for every icon that is named", () => {
    const drawn = new Set([...readFileSync(join(SRC, "tool-look.tsx"), "utf8").matchAll(/^ {2}(\w+): </gm)].map((m) => m[1]!));
    const named = files.flatMap((f) => [...readFileSync(join(SRC, f), "utf8").matchAll(/(?:<Icon name|<Step icon)=(?:"(\w+)"|\{[^}?]*\? "(\w+)" : "(\w+)"\})/g)].flatMap((m) => m.slice(1).filter(Boolean)));
    expect(named.length).toBeGreaterThan(30);
    expect(named.filter((n) => !drawn.has(n))).toEqual([]);
  });
});
