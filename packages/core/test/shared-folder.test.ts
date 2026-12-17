import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { opensOnSharedFolder, wasOnSharedFolder } from "../src/shared-folder.js";

const tmp = () => mkdtempSync(join(tmpdir(), "annex-shared-folder-"));
const NAMES_IGNORE_CASE = true;

const swapCase = (path: string): string => [...path].map((letter) => (letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase())).join("");

describe("telling whether a chat folder is on the shared folder", () => {
  it("matches the shared folder itself and folders inside it, not a neighbour", () => {
    const root = tmp();
    const shared = join(root, "shared");
    mkdirSync(join(shared, "inner"), { recursive: true });
    mkdirSync(join(root, "other"));
    expect(opensOnSharedFolder(shared, shared)).toBe(true);
    expect(opensOnSharedFolder(join(shared, "inner"), shared)).toBe(true);
    expect(opensOnSharedFolder(root, shared)).toBe(true);
    expect(opensOnSharedFolder(join(root, "other"), shared)).toBe(false);
  });

  it("matches a differently cased path where names ignore case", () => {
    const shared = tmp();
    expect(opensOnSharedFolder(swapCase(shared), shared, NAMES_IGNORE_CASE)).toBe(true);
    expect(wasOnSharedFolder(shared, swapCase(shared), NAMES_IGNORE_CASE)).toBe(true);
  });

  it("follows a link to the shared folder", () => {
    const shared = tmp();
    const link = join(tmp(), "link");
    symlinkSync(shared, link, "junction");
    expect(opensOnSharedFolder(link, shared)).toBe(true);
    expect(wasOnSharedFolder(link, shared)).toBe(true);
    expect(opensOnSharedFolder(shared, link)).toBe(true);
  });

  it("fails closed for an unmarked chat when a folder cannot be found", () => {
    const folder = tmp();
    expect(wasOnSharedFolder(folder, join(tmp(), "gone"))).toBe(true);
    expect(wasOnSharedFolder(join(tmp(), "gone"), folder)).toBe(true);
    expect(wasOnSharedFolder(folder, tmp())).toBe(false);
  });
});
