import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MadeFiles } from "../src/made-files.js";

describe("what a turn did to a folder", () => {
  it("is said with the start of each file, and nothing is said when nothing changed", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-made-"));
    writeFileSync(join(root, "old.txt"), "same\n");
    writeFileSync(join(root, "move.txt"), "x\n");
    writeFileSync(join(root, "edit.txt"), "a\n");
    const made = new MadeFiles(root);
    expect(made.ask()).toBeNull();
    mkdirSync(join(root, "out"));
    writeFileSync(join(root, "out", "changed.csv"), "A1,5,8\nB2,0,4\n");
    writeFileSync(join(root, "edit.txt"), "1\n2\n3\n4 not shown\n");
    writeFileSync(join(root, "p.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(join(root, "none.txt"), "");
    writeFileSync(join(root, "good.csv"), "sku,2026 total\nA1,5\n");
    rmSync(join(root, "move.txt"));
    const said = made.ask()!;
    expect(said).toContain("- out/changed.csv (new): 2 lines, the first one is data and not a heading:\n    A1,5,8\n    B2,0,4");
    expect(said).toContain("- edit.txt (changed): 4 lines, beginning:\n    1\n    2\n    3");
    expect(said).toContain("p.bin (new): 3 bytes, not text");
    expect(said).toContain("- good.csv (new): 2 lines:\n");
    expect(said).toContain("none.txt (new): empty");
    expect(said).toContain("no longer there: move.txt");
    expect(said).not.toMatch(/not shown|old\.txt/);
  });
});
