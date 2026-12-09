import { chmodSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Auth, OWNER_TOKEN_FILE } from "../src/auth.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, chmodSync: vi.fn(actual.chmodSync) };
});

const posix = process.platform !== "win32";
const tempDir = () => mkdtempSync(join(tmpdir(), "tether-dir-"));
const modeOf = (path: string) => statSync(path).mode & 0o777;

afterEach(() => {
  vi.restoreAllMocks();
});

describe.runIf(posix)("tightening the data directory only when it is ours (L11)", () => {
  it("tightens a directory the process owns, without a warning", () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    new Auth(dir);
    expect(modeOf(dir)).toBe(0o700);
    expect(warn).not.toHaveBeenCalled();
  });

  it("starts with one warning, and leaves the mode alone, when another user owns the directory", () => {
    const dir = tempDir();
    chmodSync(dir, 0o775);
    vi.spyOn(process as { getuid: () => number }, "getuid").mockReturnValue(statSync(dir).uid + 1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const chmod = vi.mocked(fs.chmodSync);
    chmod.mockClear();
    const auth = new Auth(dir);
    expect(chmod).not.toHaveBeenCalled();
    expect(modeOf(dir)).toBe(0o775);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]![0]);
    expect(message).toContain(dir);
    expect(message).toContain("775");
    expect(modeOf(join(dir, OWNER_TOKEN_FILE))).toBe(0o600);
    expect(readFileSync(auth.ownerTokenPath, "utf8").trim().length).toBeGreaterThanOrEqual(43);
  });

  it("starts with one warning when chmod fails with EPERM", () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fs.chmodSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    new Auth(dir);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]![0]);
    expect(message).toContain(dir);
    expect(message).toContain("755");
    expect(modeOf(join(dir, OWNER_TOKEN_FILE))).toBe(0o600);
  });

  it("still fails on a chmod error that is not EPERM", () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fs.chmodSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    });
    expect(() => new Auth(dir)).toThrow(/EIO/);
  });

  it("does not warn for a private directory", () => {
    const dir = tempDir();
    chmodSync(dir, 0o700);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    new Auth(dir);
    expect(warn).not.toHaveBeenCalled();
  });
});
