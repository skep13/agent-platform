import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adoptLegacy } from "../src/legacy.js";

const fresh = () => mkdtempSync(join(tmpdir(), "cteno-legacy-"));

describe("the earlier name, Annex", () => {
  it("moves ~/.annex to ~/.cteno", () => {
    const home = fresh();
    mkdirSync(join(home, ".annex"));
    writeFileSync(join(home, ".annex", "key"), "k");
    adoptLegacy({}, home);
    expect(readFileSync(join(home, ".cteno", "key"), "utf8")).toBe("k");
  });

  it.runIf(process.platform !== "win32")("leaves ~/.annex as a link, so old config paths still work", () => {
    const home = fresh();
    mkdirSync(join(home, ".annex"));
    writeFileSync(join(home, ".annex", "key"), "k");
    adoptLegacy({}, home);
    expect(lstatSync(join(home, ".annex")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(home, ".annex", "key"), "utf8")).toBe("k");
  });

  it("keeps an existing ~/.cteno and leaves ~/.annex alone", () => {
    const home = fresh();
    mkdirSync(join(home, ".cteno"));
    mkdirSync(join(home, ".annex"));
    adoptLegacy({}, home);
    expect(lstatSync(join(home, ".annex")).isDirectory()).toBe(true);
    expect(existsSync(join(home, ".cteno"))).toBe(true);
  });

  it("copies ANNEX_ settings without overriding CTENO_ ones", () => {
    const env: NodeJS.ProcessEnv = { ANNEX_SERVER: "a", CTENO_DATA_DIR: "keep", ANNEX_DATA_DIR: "no" };
    adoptLegacy(env, fresh());
    expect(env).toMatchObject({ CTENO_SERVER: "a", CTENO_DATA_DIR: "keep" });
  });
});
