import { describe, expect, it } from "vitest";
import { knownResults, timeTaken, TurnWatch } from "../src/turn-facts.js";

const run = (watch: TurnWatch, command: string, ok = true) => watch.note({ tool: "run_command", args: { command }, ok });
const edit = (watch: TurnWatch, path = "a.ts") => watch.note({ tool: "edit_file", args: { path }, ok: true });
const said = (watch: TurnWatch, ...rest: Parameters<TurnWatch["facts"]>) => watch.facts(...rest)?.parts.slice(0, -1);

describe("what a turn came to", () => {
  it("is nothing for a turn that only talked", () => {
    expect(new TurnWatch().facts([])).toBeNull();
    expect(new TurnWatch().facts([{ text: "old", status: "pending" }])).toBeNull();
  });

  it("names the files, the check and the steps", () => {
    const watch = new TurnWatch();
    watch.isListed = true;
    edit(watch);
    edit(watch, "b.ts");
    run(watch, "npm test");
    expect(watch.facts([{ text: "a", status: "done" }, { text: "b", status: "done" }])).toMatchObject({ parts: ["2 files changed", "npm test passed", "all 2 steps done", "1 s"], isOpen: false });
    expect(watch.facts([{ text: "a", status: "done" }, { text: "b", status: "doing" }])).toMatchObject({ isOpen: true, parts: expect.arrayContaining(["1 of 2 steps done"]) });
  });

  it("is open when a check failed, was not run, or ran before the last change", () => {
    const failed = new TurnWatch();
    edit(failed);
    run(failed, "npm test", false);
    expect(failed.facts([])).toMatchObject({ parts: ["1 file changed", "npm test failed", "1 s"], isOpen: true });
    const none = new TurnWatch();
    edit(none);
    expect(none.facts([])).toMatchObject({ parts: ["1 file changed", "no check run", "1 s"], isOpen: true });
  });

  it("counts files from the working copy when it can", () => {
    const watch = new TurnWatch(true);
    run(watch, "sed -i s/a/b/ x.ts");
    expect(said(watch, [], 3)).toEqual(["3 files changed"]);
    expect(said(watch, [], 0)).toEqual(["1 command run"]);
  });

  it("never claims a result that a shell line hides", () => {
    expect(knownResults("npm test 2>&1 | tail -5", true)).toEqual([{ command: "(shell line)", ok: true }]);
    expect(knownResults("npm test || true", true)).toEqual([{ command: "(shell line)", ok: true }]);
    expect(knownResults("npm test; echo done", true)).toEqual([{ command: "(shell line)", ok: true }]);
    expect(knownResults("cd app && npm test 2>&1", false)).toEqual([{ command: "npm test", ok: false }]);
    expect(knownResults("npm run build && npm test", true).map((k) => k.command)).toEqual(["npm run build", "npm test"]);
    expect(knownResults("npm run build && npm test", false)).toEqual([{ command: "(shell line)", ok: false }]);
    expect(knownResults(`/bin/zsh -lc 'cd app && npm test'`, true)).toEqual([{ command: "npm test", ok: true }]);
    const watch = new TurnWatch(true);
    edit(watch);
    run(watch, "npm test | tail -5");
    expect(said(watch, [])).toEqual(["1 file changed"]);
    expect(watch.ran()).toBeNull();
  });

  it("says how long it took", () => {
    expect([400, 59_000, 61_000, 3_900_000].map(timeTaken)).toEqual(["1 s", "59 s", "1 min", "1 h 5 min"]);
  });
});
