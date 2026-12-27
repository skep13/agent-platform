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

  it("says when a file named without a folder went into one", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-made-"));
    mkdirSync(join(root, "lists"));
    writeFileSync(join(root, "lists", "a.csv"), "x\n");
    const madeWith = (request: string) => {
      rmSync(join(root, "lists", "all.csv"), { force: true });
      const made = new MadeFiles(root, request);
      writeFileSync(join(root, "lists", "all.csv"), "name\nAnn\n");
      return made.ask()!;
    };
    expect(madeWith("Merge lists/ into one all.csv.")).toContain("yours is lists/all.csv");
    expect(madeWith("Merge them into lists/all.csv")).not.toContain("yours is");
    expect(madeWith("Merge them into overall.csv")).not.toContain("yours is");
  });

  it("points at a readme until it was read", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-made-"));
    writeFileSync(join(root, "README.md"), "restocked is 1 when done\n");
    const make = (earlier = "") => new MadeFiles(root, "Fix it", earlier);
    const change = () => writeFileSync(join(root, "new.txt"), `${Math.random()}\n`);
    const unread = make();
    expect(unread.hint()).toContain("This folder has README.md");
    rmSync(join(root, "new.txt"), { force: true });
    change();
    expect(unread.ask()).toContain("You have not read README.md");
    const read = make();
    read.note({ tool: "run_command", args: { command: "cat README.md" }, call: "", ok: true, output: "" } as never);
    rmSync(join(root, "new.txt"));
    change();
    expect(read.ask() ?? "").not.toContain("You have not read");
    expect(make("read_file README.md").hint()).toBe("");
  });

  it("names an address that stands in nothing it read", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-made-"));
    writeFileSync(join(root, "a.txt"), "Ann <Ann.Lee@Example.com>\n");
    const made = new MadeFiles(root, "Add bob@example.com too");
    made.note({ tool: "run_command", args: { command: "query" }, call: "", ok: true, output: "cara@example.com" } as never);
    const write = (text: string) => writeFileSync(join(root, "all.csv"), text);
    write("ann.lee@example.com\nbob@example.com\ncara@example.com\n");
    expect(made.ask()).not.toContain("letter by letter");
    write("ann@example.com\nbob@example.com\n");
    made.note({ tool: "read_file", args: { path: "all.csv" }, call: "", ok: true, output: "ann@example.com" } as never);
    expect(made.ask()).toContain("given or read: ann@example.com (all.csv).");
  });
});
