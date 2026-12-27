import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backupFolder } from "../src/backup.js";

const pause = () => new Promise((r) => setTimeout(r, 30));

describe("the copy of the shared folder", () => {
  it("is made again only after something changed, and the last few are kept", async () => {
    const folder = mkdtempSync(join(tmpdir(), "oriel-shared-"));
    const home = mkdtempSync(join(tmpdir(), "oriel-home-"));
    const copies = () => readdirSync(join(home, "backups"));
    let day = 1;
    const back = () => backupFolder(folder, home, new Date(Date.UTC(2026, 0, day++)));
    expect(back()).toBeNull();
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, "notes", "a.txt"), "one");
    await pause();
    const first = back()!;
    expect(readFileSync(join(first, "notes", "a.txt"), "utf8")).toBe("one");
    expect(back()).toBe(first);
    await pause();
    writeFileSync(join(folder, "notes", "a.txt"), "two");
    const second = back()!;
    expect(second).not.toBe(first);
    expect(readFileSync(join(first, "notes", "a.txt"), "utf8")).toBe("one");
    await pause();
    rmSync(join(folder, "notes", "a.txt"));
    expect(back()).not.toBe(second);
    for (let i = 0; i < 12; i++) {
      await pause();
      writeFileSync(join(folder, "b.txt"), String(i));
      back();
    }
    expect(copies()).toHaveLength(10);
    expect(copies().some((name) => name.endsWith(".unfinished"))).toBe(false);
  });
});
