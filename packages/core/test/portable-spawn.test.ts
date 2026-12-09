import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const TEST_DIRS = [import.meta.dirname, resolve(import.meta.dirname, "../../cli/test")];
const BIN_SHIM = /node_modules[\\/]\.bin/;

const testFiles = TEST_DIRS.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => join(dir, f)));

describe("tests spawn processes the portable way (M2)", () => {
  it("finds test files to check", () => {
    expect(testFiles.length).toBeGreaterThan(5);
  });

  it("no test spawns a package bin shim, which cannot start on Windows", () => {
    const offenders = testFiles.filter((file) => BIN_SHIM.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
