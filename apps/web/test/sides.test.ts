import { describe, expect, it } from "vitest";
import { linkedChat, sidesLine, stepsLine, type Summary } from "../src/chat-lib";
import { pullLine } from "../src/pull-panel";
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

  it("puts a side chat under the one that started it, or by itself when that one is not listed", () => {
    const side = { ...chat("s", "/code/shop"), from: "b" };
    const ids = (chats: Summary[]) => groupsOf(chats, "code", SHARED)[0]![1].map((c) => c.id);
    expect(ids([side, chat("a", "/code/shop"), chat("b", "/code/shop"), chat("c", "/code/shop")])).toEqual(["a", "b", "s", "c"]);
    expect(ids([side, chat("a", "/code/shop")])).toEqual(["s", "a"]);
  });

  it("says what the steps, side chats and pull request are at", () => {
    expect(stepsLine([{ text: "Read", status: "done" }, { text: "Test", status: "doing" }])).toBe("Steps 1 of 2: Test");
    expect(sidesLine([{ id: "a", title: "A", status: "waiting" }, { id: "b", title: "B", status: "running" }])).toBe("Side chats: 1 needs you, 1 working");
    expect(sidesLine([{ id: "a", title: "A", status: "idle" }, { id: "b", title: "B", status: "idle" }])).toBe("Side chats: all 2 done");
    expect(pullLine({ slug: "a/b", number: 9, url: "", ci: "failing", state: "open", failing: [], fixes: false })).toBe("PR 9 · checks failed");
    expect(linkedChat("#chat/abc123")).toBe("abc123");
    expect(linkedChat("#chat/../x")).toBeNull();
  });
});
