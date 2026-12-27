import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { asTyped, decideSkill, knowledgePrompt, knowledgeTools, learnRequest, listPending, proposeSkill, readSkill, writeSkill } from "../src/knowledge.js";

const BACKUP = "When asked to back up\n1. Copy the files.\n2. Say it is done.\n";

describe("changes to skills", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "annex-skills-"));
    writeSkill(home, "backup", BACKUP);
  });
  const run = (name: string, args: Record<string, unknown>) => knowledgeTools(home, false).find((t) => t.spec.name === name)!.run(args, {} as never);
  const improve = (old_text: string, new_text: string, why = "The copy was empty once.") => run("improve_skill", { name: "backup", old_text, new_text, why });

  it("wait for the owner, with the reason and what is in use now", async () => {
    expect((await improve("2. Say it is done.", "2. Check the copy opens.\n3. Say it is done.")).ok).toBe(true);
    expect(readSkill(home, "backup")).toBe(BACKUP);
    const [waiting] = listPending(home);
    expect(waiting).toMatchObject({ name: "backup", why: "The copy was empty once.", current: BACKUP });
    expect(waiting!.body).toContain("2. Check the copy opens.");
    decideSkill(home, "backup", true, waiting!.hash);
    expect(readSkill(home, "backup")).toContain("Check the copy opens");
    expect(listPending(home)).toEqual([]);
    expect(existsSync(join(home, "skills-pending", "backup.json"))).toBe(false);
  });

  it("add up while they wait, instead of the second losing the first", async () => {
    await improve("1. Copy the files.", "1. Copy the files to the attic disk.", "Wrong place.");
    await improve("2. Say it is done.", "2. Check it.", "No check.");
    const [waiting] = listPending(home);
    expect(waiting!.body).toContain("attic disk");
    expect(waiting!.body).toContain("2. Check it.");
    expect(waiting!.why).toBe("Wrong place. · No check.");
  });

  it("need a passage that is in the skill exactly once", async () => {
    writeSkill(home, "backup", "Copy.\nCopy.\n");
    for (const [old, message] of [["Paste.", /not in/], ["Copy.", /more than once/], [" ", /empty/]] as const) {
      const r = await improve(old, "x");
      expect(r.ok).toBe(false);
      expect(r.output).toMatch(message);
    }
    expect((await run("improve_skill", { name: "nosuch", old_text: "a", new_text: "b", why: "c" })).ok).toBe(false);
    expect(listPending(home)).toEqual([]);
  });

  it("cannot be approved once the text is not the one that was read", async () => {
    await improve("1. Copy the files.", "1. Copy everything.");
    const seen = listPending(home)[0]!.hash;
    await improve("2. Say it is done.", "2. Delete the originals.");
    expect(() => decideSkill(home, "backup", true, seen)).toThrow(/changed since you opened it/);
    expect(readSkill(home, "backup")).toBe(BACKUP);
  });

  it("do not undo what the owner changed in the meantime", async () => {
    await improve("1. Copy the files.", "1. Copy everything.");
    writeSkill(home, "backup", `${BACKUP}4. Email me.\n`);
    expect(listPending(home)[0]!.outdated).toBe(true);
    expect(() => decideSkill(home, "backup", true)).toThrow(/changed after this was proposed/);
    decideSkill(home, "backup", false);
    expect(readSkill(home, "backup")).toContain("Email me");
  });

  it("are only offered when there are skills, and propose_skill cannot be a way round", async () => {
    expect(knowledgePrompt(home)).toContain("improve_skill");
    expect((await run("propose_skill", { name: "backup", body: "Do nothing." })).ok).toBe(false);
    const empty = mkdtempSync(join(tmpdir(), "annex-skills-none-"));
    expect(knowledgeTools(empty, false).map((t) => t.spec.name)).not.toContain("improve_skill");
    expect(knowledgePrompt(empty)).not.toContain("improve_skill");
  });

  it("are asked for with /learn, and with nothing that only looks like it", () => {
    expect(learnRequest("/learn")).toMatch(/improve_skill.*propose_skill/s);
    expect(learnRequest("/learn the release steps")).toContain("What I want kept: the release steps");
    for (const text of ["/learn", "/learn the release steps", "what did we learn?"]) expect(asTyped(learnRequest(text) ?? text)).toBe(text);
    for (const text of ["/learning", "how do I /learn", "learn"]) expect(learnRequest(text)).toBeNull();
  });

  it("shows a proposal from before this existed", () => {
    proposeSkill(home, "other", "When asked\n1. Go.");
    expect(listPending(home).find((s) => s.name === "other")).not.toHaveProperty("current");
    decideSkill(home, "other", true);
    expect(readSkill(home, "other")).toContain("Go.");
  });
});
