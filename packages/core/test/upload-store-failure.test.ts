import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUpload, UploadStore } from "../src/uploads.js";

const failing = vi.hoisted(() => ({ writes: Infinity }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const writeFileSync: typeof fs.writeFileSync = (path, data, options) => {
    if (failing.writes-- > 0) return fs.writeFileSync(path, data, options);
    fs.writeFileSync(path, (data as Uint8Array).subarray(0, 3), options);
    throw Object.assign(new Error("EFBIG: file too large"), { code: "EFBIG" });
  };
  return { ...fs, default: { ...fs, writeFileSync }, writeFileSync };
});

const text = (value: string) => checkUpload({ name: "a.txt", bytes: new TextEncoder().encode(value) });

afterEach(() => {
  failing.writes = Infinity;
});

describe("a save that fails part way", () => {
  it("leaves no half-written file, and no folder for a task that had none", () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-uploads-"));
    const store = new UploadStore(dir);
    const id = randomUUID();
    failing.writes = 1;
    expect(() => store.save(id, [text("first"), text("second file")], "allow")).toThrow(/EFBIG/);
    expect(existsSync(join(dir, "uploads", id))).toBe(false);
    expect(store.storedBytes).toBe(0);
  });

  it("keeps the files a task already had and drops only the new ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-uploads-"));
    const store = new UploadStore(dir);
    const id = randomUUID();
    const [kept] = store.save(id, [text("kept")], "allow");
    const before = store.storedBytes;
    failing.writes = 0;
    expect(() => store.save(id, [text("lost")], "allow")).toThrow(/EFBIG/);
    expect(readdirSync(join(dir, "uploads", id))).toEqual([kept!.id]);
    expect(store.storedBytes).toBe(before);
    expect(new UploadStore(dir).storedBytes).toBe(before);
  });
});
