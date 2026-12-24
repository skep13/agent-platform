import { describe, expect, it } from "vitest";
import type { Line } from "../src/chat-lib.js";
import { blocksOf, doingNow, sumUp, type Step } from "../src/steps.js";

const step = (text: string, more: Partial<Step> = {}): Step => ({ kind: "tool", text, ok: true, ...more });

describe("what the steps come to", () => {
  it("says it in one sentence", () => {
    expect(sumUp([step("list_files ."), step("read_file src/budget.py"), step("read_file src/budget.py"), step("read_file test_budget.py"), step("edit_file src/budget.py"), step("run_command python3 -m unittest")]))
      .toBe("Looked through the files, read budget.py and test_budget.py, changed budget.py, ran python3 -m unittest");
  });
  it("counts when there are many, and owns up to what failed", () => {
    expect(sumUp([..."abc"].map((n) => step(`read_file ${n}.ts`)).concat(step("run_command a"), step("run_command b", { ok: false })))).toBe("Read 3 files, ran 2 commands, 1 step didn't work");
    expect(sumUp([step("web_search snow"), step("remember x")])).toBe('Searched the web for "snow", remembered "x"');
  });
  it("leaves out the step that is still running", () => {
    expect(sumUp([step("read_file a.ts"), step("edit_file a.ts", { running: true })])).toBe("Read a.ts");
  });
});

it("groups steps that follow each other, and nothing else", () => {
  const lines: Line[] = [{ kind: "you", text: "go" }, step("read_file a"), step("read_file b"), { kind: "agent", text: "Found it." }, step("edit_file a")];
  expect(blocksOf(lines).map((b) => ("steps" in b ? b.steps.length : b.line.kind))).toEqual(["you", 2, "agent", 1]);
});

it("says what it is doing this moment", () => {
  expect(doingNow([{ kind: "you", text: "go" }])).toBe("Thinking");
  expect(doingNow([step("edit_file a.ts", { running: true })])).toBe("Editing a.ts");
  expect(doingNow([step("edit_file a.ts")])).toBe("Deciding what to do next");
});
