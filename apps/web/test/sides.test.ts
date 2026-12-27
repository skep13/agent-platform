import { describe, expect, it } from "vitest";
import type { Summary } from "../src/chat-lib";
import { groupsOf, sideOf } from "../src/sides";

const SHARED = "/home/ann/annex";
const chat = (id: string, repo: string, updated = new Date().toISOString()) => ({ id, repo, updated, title: id }) as Summary;

describe("Chat and Code", () => {
  it("puts a chat on the shared files in Chat and one on a project in Code", () => {
    expect(sideOf(SHARED, SHARED)).toBe("chat");
    expect(sideOf("/home/ann/code/shop", SHARED)).toBe("code");
  });

  it("lists Chat by day and leaves projects out", () => {
    const groups = groupsOf([chat("a", SHARED), chat("b", "/code/shop"), chat("c", SHARED, "2020-03-01T12:00:00Z")], "chat", SHARED);
    expect(groups.map(([, list]) => list.map((c) => c.id))).toEqual([["a"], ["c"]]);
    expect(groups[0]![0]).toBe("Today");
  });

  it("lists Code by project, and keeps two folders with one name apart", () => {
    const groups = groupsOf([chat("a", "/one/shop"), chat("b", "/two/shop"), chat("c", "/one/shop"), chat("d", SHARED)], "code", SHARED);
    expect(groups.map(([title, list]) => [title, list.map((c) => c.id)])).toEqual([["shop", ["a", "c"]], ["shop", ["b"]]]);
  });
});
