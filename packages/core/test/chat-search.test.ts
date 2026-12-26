import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openChat, recentChats, searchChats, wordsOf } from "../src/chat-search.js";
import { dataView } from "../src/data-policy.js";
import type { AgentMessage } from "../src/llm.js";
import { SessionStore, type SavedSession } from "../src/sessions.js";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const long = (id: string) => `chat${id}`;
const talk = (...texts: string[]): AgentMessage[] => texts.map((content, i) => (i % 2 ? { role: "assistant", content, toolCalls: [] } : { role: "user", content }));

describe("searching earlier chats", () => {
  let home: string;
  beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "annex-search-"))));
  const save = (id: string, history: AgentMessage[], more: Partial<SavedSession> = {}) =>
    new SessionStore(home).save({ id: long(id), repo: "/r", sandboxPath: "/r", branch: "", base: "", checkpoints: [], mode: "plan", todos: [], title: id, created: daysAgo(1), updated: daysAgo(1), history, ...more });
  const ids = (found: string) => [...found.matchAll(/^([a-z0-9]+)#\d+/gm)].map((m) => m[1]!.replace(/^chat/, ""));

  it("puts the chat with the telling word before chats with the common ones", () => {
    for (let i = 0; i < 8; i++) save(`noise${i}`, talk("fix the server setup and the server config", "The server setup is fixed."));
    save("wanted", talk("the server needs the wireguard setup", "Done: WireGuard listens on 51820."), { updated: daysAgo(30) });
    expect(ids(searchChats({ home }, "wireguard server setup"))[0]).toBe("wanted");
  });

  it("finds other endings, accents and parts of names", () => {
    save("one", talk("we deployed the parsers to deploy-box3.sh", "ok"));
    save("two", talk("Le café est fermé", "ok"));
    expect(ids(searchChats({ home }, "deploying parser"))).toEqual(["one"]);
    expect(ids(searchChats({ home }, "box3"))).toEqual(["one"]);
    expect(ids(searchChats({ home }, "cafe"))).toEqual(["two"]);
    expect(ids(searchChats({ home }, "eploye"))).toEqual(["one"]);
    expect(wordsOf("deploy-box3.sh")).toContain("deploy-box3.sh");
  });

  it("finds text in scripts written without spaces", () => {
    save("jp", talk("プリンターの住所を覚えて", "はい"));
    expect(ids(searchChats({ home }, "プリンター"))).toEqual(["jp"]);
  });

  it("does not let one long chat fill the results", () => {
    save("long", talk(...Array.from({ length: 20 }, (_, i) => `kiwi harvest plan ${i}`)));
    save("short", talk("a kiwi pie", "Nice."));
    const found = ids(searchChats({ home }, "kiwi"));
    expect(found.filter((id) => id === "long")).toHaveLength(2);
    expect(found).toContain("short");
  });

  it("puts what the owner said before what a scheduled job wrote", () => {
    save("job", talk("disk report", "disk nearly full"), { unattended: true });
    save("mine", talk("disk report", "disk nearly full"), { updated: daysAgo(20) });
    expect(ids(searchChats({ home }, "disk full"))[0]).toBe("mine");
  });

  it("opens the messages around a result", () => {
    save("open", talk("one", "two", "three", "the vault code is under the mat", "five", "six", "seven", "eight", "nine"));
    const [ref] = /^chatopen#\d+/m.exec(searchChats({ home }, "vault"))!;
    const opened = openChat({ home }, ref);
    expect(opened).toContain("#0 owner: one");
    expect(opened).toContain("vault code");
    expect(opened).toContain("seven");
    expect(opened).not.toContain("eight");
    for (const wrong of ["chatopen#99", "nosuch#1", "../x#1", ""]) expect(openChat({ home }, wrong)).toBe("");
  });

  it("lists the latest chats, newest first, without the one asking", () => {
    save("older", talk("a", "b"), { updated: daysAgo(5) });
    save("newer", talk("a", "b"), { updated: daysAgo(2) });
    save("here", talk("a", "b"));
    expect(ids(recentChats({ home, current: long("here") }))).toEqual(["newer", "older"]);
    expect(ids(recentChats({ home, current: long("here"), days: 3 }))).toEqual(["newer"]);
  });

  it("keeps every way in to the chats that may be seen", () => {
    save("private", talk("the heron password hint", "ok"), { data: "local-only" });
    save("project", talk("the heron budget", "ok"), { project: "alpha" });
    save("hidden", talk("the heron nest", "ok"));
    save("old", talk("the heron pond", "ok"), { updated: daysAgo(90) });
    const scope = { home, view: dataView("allow"), shown: (s: SavedSession) => s.id !== long("hidden") };
    expect(searchChats(scope, "heron")).toBe("");
    expect(searchChats(scope, "ero")).toBe("");
    expect(recentChats(scope)).toBe("");
    for (const id of ["private", "project", "hidden", "old"]) expect(openChat(scope, `${long(id)}#0`)).toBe("");
    expect(ids(searchChats({ ...scope, project: "alpha" }, "heron"))).toEqual(["project"]);
    expect(ids(searchChats({ ...scope, view: dataView("local-only") }, "heron"))).toEqual(["private"]);
  });

  it("notices a chat that changed or was deleted", () => {
    save("a", talk("the plum tart", "ok"));
    expect(ids(searchChats({ home }, "plum"))).toEqual(["a"]);
    save("a", talk("the cherry tart instead", "ok"));
    expect(searchChats({ home }, "plum")).toBe("");
    new SessionStore(home).remove(long("a"));
    expect(searchChats({ home }, "cherry")).toBe("");
  });

  it("finds the part of this chat that is now only a summary, and nothing still in front of the model", () => {
    save("here", talk("and now the walnut", "ok"), { earlier: talk("the almond recipe needs 200 g", "Noted.") });
    expect(searchChats({ home, current: long("here") }, "walnut")).toBe("");
    expect(ids(searchChats({ home, current: long("here") }, "almond"))).toEqual(["here"]);
    expect(openChat({ home, current: long("here") }, "chathere#0")).toContain("almond");
    expect(openChat({ home, current: long("here") }, "chathere#0")).not.toContain("walnut");
  });
});
