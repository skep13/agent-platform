import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { dataView } from "../src/data-policy.js";
import { ABOUT_OWNER_MAX, aboutOwnerPrompt, knowledgePrompt, knowledgeTools, MEMORY_MAX, readMemory, saveNote, writeMemory } from "../src/knowledge.js";
import { forgetTool } from "../src/owner-tools.js";

const LOCAL = dataView("local-only");
const OPEN = dataView("allow");

describe("notes that keep themselves tidy", () => {
  let home: string;
  beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "annex-memory-"))));
  const rememberIn = (view = OPEN) => knowledgeTools(home, true, undefined, view).find((t) => t.spec.name === "remember")!;
  const remember = (args: Record<string, unknown>, view = OPEN) => rememberIn(view).run(args, {} as never);

  it("replaces an out-of-date note in the same step", async () => {
    writeMemory(home, "- The site deploys from branch main\n- The printer is upstairs\n");
    const r = await remember({ note: "The site deploys from branch release", replaces: ["deploys from branch"] });
    expect(r).toMatchObject({ ok: true });
    expect(r.output).toContain("The site deploys from branch main");
    expect(readMemory(home)).toBe("- The printer is upstairs\n- The site deploys from branch release\n");
  });

  it("takes one phrase as well as a list, as small models send it", async () => {
    writeMemory(home, "- Uses tabs\n");
    await remember({ note: "Uses spaces", replaces: "uses tabs" });
    expect(readMemory(home)).toBe("- Uses spaces\n");
  });

  it("changes nothing when the words fit no note, or more than one", async () => {
    const before = "- Backup runs at 02:00\n- Backup goes to the attic\n";
    writeMemory(home, before);
    expect((await remember({ note: "Backup runs at 05:00", replaces: ["backup"] })).output).toMatch(/2 notes contain/);
    expect((await remember({ note: "Backup runs at 05:00", replaces: ["restore"] })).output).toMatch(/No note contains/);
    expect(readMemory(home)).toBe(before);
  });

  it("points at an older note that says much the same, and leaves it", async () => {
    writeMemory(home, "- The test server listens on port 4000\n");
    const r = await remember({ note: "The test server listens on port 5000" });
    expect(r.output).toContain('"The test server listens on port 4000"');
    expect(readMemory(home).split("\n")).toHaveLength(3);
  });

  it("says how to make room when full, and does it in one step", async () => {
    const line = (i: number) => `- filler number ${i} ${"x".repeat(80)}`;
    writeMemory(home, `${Array.from({ length: 58 }, (_, i) => line(i)).join("\n")}\n`);
    const before = readMemory(home);
    const long = "y".repeat(280);
    const refused = await remember({ note: long });
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/full .*replaces/s);
    expect(readMemory(home)).toBe(before);
    expect((await remember({ note: long, replaces: ["filler number 11 ", "filler number 12 ", "filler number 13 "] })).ok).toBe(true);
    expect(readMemory(home).length).toBeLessThanOrEqual(MEMORY_MAX);
    expect(readMemory(home)).not.toContain("filler number 12 ");
  });

  it("warns before the list is full, not only after", () => {
    expect(rememberIn().spec.description).not.toMatch(/% full/);
    writeMemory(home, `- ${"x".repeat(MEMORY_MAX * 0.85)}\n`);
    expect(rememberIn().spec.description).toMatch(/Memory is 85% full/);
  });

  it("never lets a merge make a private note less private", () => {
    writeMemory(home, "- [local-only] Clinic visit on Tuesday\n");
    saveNote(home, "Clinic visit moved to Friday", LOCAL, "work", ["clinic visit"]);
    expect(readMemory(home)).toBe("- [local-only] Clinic visit moved to Friday\n");
  });

  it("does not reveal or replace a note the chat may not see", async () => {
    writeMemory(home, "- [local-only] Clinic visit on Tuesday\n");
    const r = await remember({ note: "Clinic visit on Friday morning", replaces: ["clinic visit"] });
    expect(r.ok).toBe(false);
    expect(r.output).not.toContain("Tuesday");
    expect((await remember({ note: "Clinic visit on Tuesday afternoon" })).output).toBe("Remembered.");
    expect(readMemory(home)).toContain("- [local-only] Clinic visit on Tuesday\n");
  });

  it("keeps what it learns about the owner in a list of its own", async () => {
    writeMemory(home, "- The site is built with Vite\n");
    await remember({ note: "Prefers short answers", about: "owner" });
    expect(readMemory(home, "owner")).toBe("- Prefers short answers\n");
    expect(readMemory(home)).toBe("- The site is built with Vite\n");
    expect(aboutOwnerPrompt(home)).toContain("Prefers short answers");
    expect(knowledgePrompt(home)).not.toContain("Prefers short answers");
    writeMemory(home, `- ${"x".repeat(ABOUT_OWNER_MAX - 20)}\n`, "owner");
    expect((await remember({ note: "Works best in the mornings", about: "owner" })).ok).toBe(false);
    expect((await remember({ note: "The API is written in Go" })).ok).toBe(true);
  });

  it("offers no owner list in a project, whose notes stay its own", async () => {
    const project = { id: "alpha", home: mkdtempSync(join(tmpdir(), "annex-memory-project-")), view: OPEN };
    const tool = knowledgeTools(home, true, undefined, OPEN, project).find((t) => t.spec.name === "remember")!;
    expect(JSON.stringify(tool.spec)).not.toContain('"about"');
    await tool.run({ note: "Alpha ships on Friday", about: "owner" }, {} as never);
    expect(readMemory(project.home)).toBe("- Alpha ships on Friday\n");
    expect(readMemory(home, "owner")).toBe("");
    expect(readMemory(home)).toBe("");
  });

  it("forgets from both lists, and in a project only from its own", async () => {
    writeMemory(home, "- Tea at four\n- Uses Vite\n");
    writeMemory(home, "- Drinks tea\n", "owner");
    expect((await forgetTool(home, OPEN, ["work"]).run({ text: "drinks" }, {} as never)).output).toMatch(/No remembered note/);
    expect((await forgetTool(home).run({ text: "tea" }, {} as never)).output).toContain("2 notes");
    expect(readMemory(home)).toBe("- Uses Vite\n");
    expect(readMemory(home, "owner")).toBe("");
  });
});
