import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adoptLegacy } from "../src/legacy.js";

const fresh = () => mkdtempSync(join(tmpdir(), "annex-legacy-"));

describe("a setup made under the name Cteno", () => {
  it("moves ~/.cteno back to ~/.annex", () => {
    const home = fresh();
    mkdirSync(join(home, ".cteno"));
    writeFileSync(join(home, ".cteno", "key"), "k");
    adoptLegacy({}, home);
    expect(readFileSync(join(home, ".annex", "key"), "utf8")).toBe("k");
    expect(lstatSync(join(home, ".annex")).isDirectory()).toBe(true);
  });

  it.runIf(process.platform !== "win32")("replaces the ~/.annex link the Cteno rename left, and links the other way", () => {
    const home = fresh();
    mkdirSync(join(home, ".cteno"));
    writeFileSync(join(home, ".cteno", "key"), "k");
    symlinkSync(join(home, ".cteno"), join(home, ".annex"));
    adoptLegacy({}, home);
    expect(lstatSync(join(home, ".annex")).isDirectory()).toBe(true);
    expect(lstatSync(join(home, ".cteno")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(home, ".cteno", "key"), "utf8")).toBe("k");
    adoptLegacy({}, home); // a second start changes nothing
    expect(readFileSync(join(home, ".annex", "key"), "utf8")).toBe("k");
  });

  it("keeps a real ~/.annex and leaves ~/.cteno alone", () => {
    const home = fresh();
    mkdirSync(join(home, ".cteno"));
    mkdirSync(join(home, ".annex"));
    writeFileSync(join(home, ".annex", "key"), "mine");
    adoptLegacy({}, home);
    expect(readFileSync(join(home, ".annex", "key"), "utf8")).toBe("mine");
    expect(lstatSync(join(home, ".cteno")).isDirectory()).toBe(true);
  });

  it.runIf(process.platform !== "win32")("leaves a ~/.annex link that points somewhere else", () => {
    const home = fresh();
    mkdirSync(join(home, ".cteno"));
    mkdirSync(join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), join(home, ".annex"));
    adoptLegacy({}, home);
    expect(lstatSync(join(home, ".annex")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(home, ".cteno"))).toBe(true);
  });

  it("copies CTENO_ settings without overriding ANNEX_ ones", () => {
    const env: NodeJS.ProcessEnv = { CTENO_SERVER: "a", ANNEX_DATA_DIR: "keep", CTENO_DATA_DIR: "no" };
    adoptLegacy(env, fresh());
    expect(env).toMatchObject({ ANNEX_SERVER: "a", ANNEX_DATA_DIR: "keep" });
  });
});
