import { beforeEach, describe, expect, it, vi } from "vitest";
import { thinkingText, tokens } from "../src/model-menu";
import { inside, recentFolders, rememberFolder } from "../src/place";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});

describe("the menus under the message box", () => {
  it("keep the last five folders, newest first, each once", () => {
    for (const f of ["/a", "/b", "/c", "/d", "/e", "/f", "/c"]) rememberFolder(f);
    expect(recentFolders()).toEqual(["/c", "/f", "/e", "/d", "/b"]);
    localStorage.setItem("folders", "not a list");
    expect(recentFolders()).toEqual([]);
  });

  it("join a folder's name to its path the way its machine writes it", () => {
    expect(inside("/", "srv")).toBe("/srv");
    expect(inside("/home/sam", "code")).toBe("/home/sam/code");
    expect(inside("C:\\Users\\sam", "code")).toBe("C:\\Users\\sam\\code");
  });

  it("say how large a model's context is and whether it thinks", () => {
    expect([tokens(900), tokens(28_000), tokens(131_072)]).toEqual(["900", "28K", "131K"]);
    expect([undefined, true, false].map(thinkingText)).toEqual(["Shown after a reply", "On", "Not used"]);
  });
});
