import { describe, expect, it } from "vitest";
import { neverStarted } from "@agent-platform/agents";
import { CheckWatch } from "../src/harness.js";

const NODE_24 = "Error: Cannot find module '/work/shop/test'\n    at Module._resolveFilename\n✖ test (42ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1\n";

describe("a test command that ran no test", () => {
  it("is known by what Node says about the folder", () => {
    for (const command of ["node --test test/", "node --test test", "node --test ./test/"]) expect(neverStarted(command, NODE_24)).toBe(true);
    // A test that ran and could not load its own code is a real failure.
    expect(neverStarted("node --test", NODE_24)).toBe(false);
    expect(neverStarted("node --test test/a.test.js", NODE_24.replace("/shop/test'", "/shop/src/a.js'"))).toBe(false);
    expect(neverStarted("node --test test/", NODE_24.replace("pass 0", "pass 3"))).toBe(false);
    expect(neverStarted("npm test", NODE_24)).toBe(false);
  });

  it("is no failed check, and no check either", () => {
    const watch = new CheckWatch();
    watch.note("edit_file", { path: "src/a.js" }, true);
    watch.note("run_command", { command: "node --test test/" }, false, NODE_24);
    expect(watch.report()?.state).toBe("not_run");
    watch.note("run_command", { command: "npm test" }, true);
    watch.note("run_command", { command: "node --test test/" }, false, NODE_24);
    expect(watch.report()).toMatchObject({ state: "passed", command: "npm test" });
  });
});
