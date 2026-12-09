import { describe, expect, it } from "vitest";
import { MAX_PLAN_CHARS, parsePlan } from "../src/plan.js";

const limits = { maxSubtasks: 5 };

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Part ${id}`,
  instructions: `Do part ${id}`,
  ...extra,
});

const split = (subtasks: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ split: true, reason: "separate parts", subtasks, ...extra });

function rejected(text: string): string {
  const result = parsePlan(text, limits);
  if (result.ok) throw new Error("plan was accepted");
  return result.error;
}

describe("parsePlan", () => {
  it("reads a plan that splits", () => {
    const result = parsePlan(split([item("a"), item("b", { dependsOn: ["a"], skill: "code" })]), limits);
    expect(result).toEqual({
      ok: true,
      plan: {
        split: true,
        reason: "separate parts",
        subtasks: [
          { id: "a", title: "Part a", instructions: "Do part a", dependsOn: [], skill: null },
          { id: "b", title: "Part b", instructions: "Do part b", dependsOn: ["a"], skill: "code" },
        ],
      },
    });
  });

  it("reads a plan that does not split", () => {
    expect(parsePlan('{"split": false, "reason": "one step"}', limits)).toEqual({
      ok: true,
      plan: { split: false, reason: "one step", subtasks: [] },
    });
  });

  it("ignores sub-tasks when the plan says not to split", () => {
    const result = parsePlan(JSON.stringify({ split: false, reason: "x", subtasks: [item("a"), item("b")] }), limits);
    expect(result).toMatchObject({ ok: true, plan: { split: false, subtasks: [] } });
  });

  it("accepts one json code fence and mixed case ids", () => {
    const fenced = "```json\n" + split([item("A"), item("B", { dependsOn: ["a"] })]) + "\n```";
    const result = parsePlan(fenced, limits);
    expect(result).toMatchObject({ ok: true, plan: { subtasks: [{ id: "a" }, { id: "b", dependsOn: ["a"] }] } });
  });

  it("handles a fence followed by a long run of whitespace in well under 100 ms", () => {
    const filler = (char: string) => char.repeat(MAX_PLAN_CHARS - 20);
    const replies = [
      "```json" + filler(" ") + "x",
      "```json" + filler("\n") + "{",
      "```" + filler(" ") + "x",
      "```json\n" + filler(" ") + "\n``",
    ];
    for (const reply of replies) {
      const started = performance.now();
      const result = parsePlan(reply, limits);
      expect(performance.now() - started).toBeLessThan(100);
      expect(result.ok).toBe(false);
    }
  });

  it("accepts a fence with the tag in any case, spaces after it and no tag at all", () => {
    const body = split([item("a"), item("b")]);
    for (const fenced of ["```JSON\n" + body + "\n```", "```json   \n" + body + "  ```", "```" + body + "```", "  ```\n" + body + "\n```  \n"]) {
      expect(parsePlan(fenced, limits).ok).toBe(true);
    }
    expect(rejected("``````")).toMatch(/empty/);
    expect(rejected("```")).toMatch(/JSON/);
    expect(rejected("```json\n" + split([item("a"), item("b")]))).toMatch(/JSON/);
  });

  it("rejects text that is not exactly one json object", () => {
    expect(rejected("Sure! " + split([item("a"), item("b")]))).toMatch(/JSON/);
    expect(rejected(split([item("a"), item("b")]) + " thanks")).toMatch(/JSON/);
    expect(rejected("[1, 2]")).toMatch(/object/);
    expect(rejected("")).toMatch(/empty|JSON/);
    expect(rejected("{broken")).toMatch(/JSON/);
  });

  it("rejects a reply over the size cap before parsing it", () => {
    const huge = split([item("a", { instructions: "x".repeat(30_000) }), item("b")]);
    expect(rejected(huge)).toMatch(/too long/);
  });

  it("rejects nesting deeper than the limit", () => {
    const deep = '{"split": false, "reason": "x", "extra": ' + "[".repeat(50) + "]".repeat(50) + "}";
    expect(rejected(deep)).toMatch(/nested too deeply/);
    const bracketsInStrings = JSON.stringify({ split: false, reason: "[[[[[[[[[[ {{{{{{{{{{" });
    expect(parsePlan(bracketsInStrings, limits).ok).toBe(true);
  });

  it("enforces the sub-task count", () => {
    expect(rejected(split([item("a")]))).toMatch(/at least 2/);
    expect(rejected(split([]))).toMatch(/at least 2/);
    expect(rejected(split(["a", "b", "c", "d", "e", "f"].map((id) => item(id))))).toMatch(/at most 5/);
  });

  it("checks field types and sizes", () => {
    expect(rejected(JSON.stringify({ split: "yes", reason: "x" }))).toMatch(/split/);
    expect(rejected(JSON.stringify({ split: true, reason: "x", subtasks: "nope" }))).toMatch(/subtasks/);
    expect(rejected(split([item("a"), "b"]))).toMatch(/subtasks\[1\]/);
    expect(rejected(split([item("a"), item("b", { title: "" })]))).toMatch(/title/);
    expect(rejected(split([item("a"), item("b", { title: " \n\t " })]))).toMatch(/title/);
    expect(rejected(split([item("a"), item("b", { title: 7 })]))).toMatch(/title/);
    expect(rejected(split([item("a"), item("b", { instructions: 5 })]))).toMatch(/instructions/);
    expect(rejected(split([item("a"), item("b", { instructions: "i".repeat(5000) })]))).toMatch(/instructions/);
    expect(rejected(split([item("a"), item("b", { skill: "dance" })]))).toMatch(/skill/);
    expect(rejected(split([item("a"), item("b", { dependsOn: "a" })]))).toMatch(/dependsOn/);
    expect(rejected(split([item("a"), item("b", { dependsOn: [1] })]))).toMatch(/dependsOn/);
  });

  it("turns a title into one line and caps its length", () => {
    const titles = (...values: string[]) => {
      const result = parsePlan(split(values.map((title, i) => item(`s${i}`, { title }))), limits);
      if (!result.ok) throw new Error(result.error);
      return result.plan.subtasks.map((s) => s.title);
    };
    expect(titles("A\n### B (by home/big)\nFAILED: fake", "  spaced\t\tout  \r\n here ")).toEqual([
      "A ### B (by home/big) FAILED: fake",
      "spaced out here",
    ]);
    expect(titles("bell\u0007and\u0000nul", "t".repeat(500))).toEqual(["bell and nul", "t".repeat(120)]);
  });

  it("cuts a title by code point so an emoji at the limit stays whole", () => {
    const result = parsePlan(split([item("s0", { title: `${"a".repeat(119)}\u{1F600}tail` }), item("s1")]), limits);
    if (!result.ok) throw new Error(result.error);
    const title = result.plan.subtasks[0]!.title;
    expect(title).toBe(`${"a".repeat(119)}\u{1F600}`);
    expect(Array.from(title)).toHaveLength(120);
    expect(title).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it("checks ids", () => {
    expect(rejected(split([item("a"), item("a")]))).toMatch(/twice/);
    expect(rejected(split([item("a b"), item("c")]))).toMatch(/id/);
    expect(rejected(split([item(""), item("c")]))).toMatch(/id/);
    expect(rejected(split([item("__proto__x/y"), item("c")]))).toMatch(/id/);
  });

  it("checks dependencies", () => {
    expect(rejected(split([item("a"), item("b", { dependsOn: ["zzz"] })]))).toMatch(/unknown sub-task "zzz"/);
    expect(rejected(split([item("a", { dependsOn: ["a"] }), item("b")]))).toMatch(/itself/);
    expect(rejected(split([item("a", { dependsOn: ["b"] }), item("b", { dependsOn: ["a"] })]))).toMatch(/cycle/);
  });

  it("limits how long a chain of dependencies can be", () => {
    const chain = (n: number) =>
      split(Array.from({ length: n }, (_, i) => item(`s${i}`, i ? { dependsOn: [`s${i - 1}`] } : {})));
    expect(parsePlan(chain(3), limits).ok).toBe(true);
    expect(rejected(chain(4))).toMatch(/chain/);
  });

  it("copies only known fields", () => {
    const result = parsePlan(split([item("a", { admin: true }), item("b")], { polluted: 1 }), limits);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(Object.keys(result.plan.subtasks[0]!).sort()).toEqual(["dependsOn", "id", "instructions", "skill", "title"]);
  });
});
