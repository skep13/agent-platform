import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatService } from "../src/chat-service.js";
import { runChat } from "../src/chat.js";
import { normalizeConfig } from "../src/config.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { noteChecks } from "../src/proof.js";
import { Registry } from "../src/registry.js";
import { SessionStore } from "../src/sessions.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `annex-proof-${name}-`));
const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const say = (content: string): Turn => ({ content, toolCalls: [] });
const edit = (path: string, old_text: string, new_text: string) => call("edit_file", { path, old_text, new_text });

const FIX = edit("sum.js", "a - b", "a + b");
const TEST = call("run_command", { command: "node test.js" });
const DONE = say("All done, everything works.");

const PROJECT = {
  "sum.js": "exports.sum = (a, b) => a - b;\n",
  "test.js": 'if (require("./sum.js").sum(1, 2) !== 3) process.exit(1);\n',
  "package.json": '{"name":"p","scripts":{"test":"node test.js"}}\n',
  "README.md": "# p\n",
};

function repo(files: Record<string, string> = PROJECT): string {
  const dir = tmp("repo");
  git(dir, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

/** Plays the given replies in order, and allows every command it asks about. */
async function chatWith(replies: Turn[], dir = repo()) {
  const script = [...replies];
  const turn: TurnFn = async () => script.shift() ?? DONE;
  const home = tmp("home");
  const registry = new Registry(normalizeConfig({ providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } }), async () => ["coder"]);
  await registry.refresh();
  const make = () => new ChatService({ registry, turn, home, sandboxDir: join(home, "sandboxes"), repos: () => [], resolveRepo: () => dir });
  const chats = make();
  const { id } = await chats.create({ repo: dir });
  chats.subscribe(id, 0, (_seq, event) => {
    if (event.type === "approval") queueMicrotask(() => chats.answerApproval(id, event.id, "once"));
  });
  const proof = async () => (await chats.diff(id)).proof;
  const copy = () => new SessionStore(home).load(id)!.sandboxPath;
  return { chats, id, dir, make, proof, copy, ask: (text = "fix it") => chats.ask(id, text) };
}

describe("what the owner can rely on before applying", () => {
  it("counts a check that passed on exactly these files, and writes it into the merge", async () => {
    const c = await chatWith([FIX, TEST, DONE]);
    await c.ask();
    expect(await c.proof()).toMatchObject({ state: "passed", command: "node test.js", ask: false, testsChanged: [], behind: 0, lines: ["Checked: node test.js passed on exactly these files."] });
    await c.chats.apply(c.id);
    expect(git(c.dir, "log", "-1", "--format=%B")).toContain("Checked: node test.js passed on exactly these files.");
    expect(await c.proof()).toBeNull();
  });

  it("does not take the model's word for it", async () => {
    const c = await chatWith([FIX, DONE, DONE]);
    await c.ask();
    expect(await c.proof()).toMatchObject({ state: "not_run", ask: true });
  });

  it("says so when the check failed", async () => {
    const c = await chatWith([edit("sum.js", "a - b", "a * b"), TEST, DONE, DONE]);
    await c.ask();
    expect(await c.proof()).toMatchObject({ state: "failed", ask: true, lines: ["Not passing: node test.js failed."] });
  });

  it("drops the proof when the files change after it, and has it back after an undo", async () => {
    const c = await chatWith([FIX, TEST, DONE, edit("sum.js", "a + b", "a + b + 1"), DONE, DONE]);
    await c.ask();
    await c.ask("now add one");
    expect(await c.proof()).toMatchObject({ state: "not_run", ask: true });
    await c.chats.undo(c.id);
    expect(await c.proof()).toMatchObject({ state: "passed", ask: false });
  });

  it("counts a later turn that only runs the tests", async () => {
    const c = await chatWith([FIX, DONE, DONE, TEST, DONE]);
    await c.ask();
    await c.ask("run the tests");
    expect(await c.proof()).toMatchObject({ state: "passed", ask: false });
  });

  it("notices files changed from outside after the check", async () => {
    const c = await chatWith([FIX, TEST, DONE]);
    await c.ask();
    writeFileSync(join(c.copy(), "sum.js"), "exports.sum = () => 3;\n");
    expect(await c.proof()).toMatchObject({ state: "not_run", ask: true });
  });

  it("points at tests that were changed to make them pass", async () => {
    const c = await chatWith([edit("test.js", "!== 3", "!== -1"), TEST, DONE]);
    await c.ask();
    expect(await c.proof()).toMatchObject({ state: "passed", testsChanged: ["test.js"], ask: true });
  });

  it("points at a test command that was changed, and not at another change to package.json", async () => {
    const script = await chatWith([edit("package.json", "node test.js", "true"), TEST, DONE, DONE]);
    await script.ask();
    expect((await script.proof())?.testsChanged).toEqual(["package.json"]);
    const other = await chatWith([edit("package.json", '"name":"p"', '"name":"q"'), FIX, TEST, DONE]);
    await other.ask();
    expect(await other.proof()).toMatchObject({ testsChanged: [], ask: false });
  });

  it("does not count new tests as changed ones", async () => {
    const c = await chatWith([FIX, call("write_file", { path: "more.test.js", content: "// more\n" }), TEST, DONE]);
    await c.ask();
    expect(await c.proof()).toMatchObject({ testsChanged: [], ask: false });
  });

  it("says that the two together are unchecked once the owner's branch has moved on", async () => {
    const c = await chatWith([FIX, TEST, DONE]);
    await c.ask();
    writeFileSync(join(c.dir, "other.js"), "exports.x = 1;\n");
    git(c.dir, "add", "-A");
    git(c.dir, "commit", "-q", "-m", "mine");
    expect(await c.proof()).toMatchObject({ state: "passed", behind: 1, ask: true });
  });

  it("does not ask about a change with no code in it, or in a project without tests", async () => {
    const words = await chatWith([edit("README.md", "# p", "# q"), DONE]);
    await words.ask();
    expect(await words.proof()).toMatchObject({ state: "none", ask: false });
    const bare = await chatWith([FIX, DONE], repo({ "sum.js": PROJECT["sum.js"] }));
    await bare.ask();
    expect(await bare.proof()).toMatchObject({ state: "not_run", ask: false, lines: ["Not checked: no tests were found in this project."] });
  });

  it("is still there after a restart", async () => {
    const c = await chatWith([FIX, TEST, DONE]);
    await c.ask();
    expect((await c.make().diff(c.id)).proof).toMatchObject({ state: "passed", ask: false });
  });
});

describe("applying in the terminal", () => {
  const session = async (typed: string[], replies: Turn[]) => {
    const dir = repo();
    const script = [...replies];
    const out: string[] = [];
    await runChat([], {
      env: {},
      cwd: dir,
      home: tmp("home"),
      write: (t) => void out.push(t),
      line: (t) => void out.push(`${t}\n`),
      read: async (p) => (out.push(p), p.includes("Allow?") ? "y" : (typed.shift() ?? null)),
      turn: async () => script.shift() ?? DONE,
      providers: [{ id: "fake", baseUrl: "http://fake.invalid/v1" }],
      modelsFor: async () => ["m1"],
      delegates: [],
    });
    return { out: out.join(""), file: readFileSync(join(dir, "sum.js"), "utf8") };
  };

  it("applies checked work without a question", async () => {
    const s = await session(["fix it", "/apply", "/exit"], [FIX, TEST, DONE]);
    expect(s.out).not.toContain("Apply anyway?");
    expect(s.file).toContain("a + b");
  });

  it("asks before it applies unchecked work, and a no changes nothing", async () => {
    const s = await session(["fix it", "/apply", "n", "/exit", "k"], [FIX, DONE, DONE]);
    expect(s.out).toContain("Not checked: no test or check has run on these files as they are now.\nApply anyway?");
    expect(s.file).toContain("a - b");
  });
});

describe("a failed check stays failed", () => {
  const failed = { state: "failed", command: "npm test" } as const;

  it("is not replaced by another check that passes on the same files", () => {
    const records = noteChecks(noteChecks([], "t1", failed), "t1", { state: "passed", command: "npm run lint" });
    expect(records).toEqual([{ ...failed, tree: "t1" }]);
  });

  it("is cleared when the same check passes, or the files change", () => {
    const again = noteChecks(noteChecks([], "t1", failed), "t1", { state: "passed", command: "npm test" });
    expect(again.at(-1)).toMatchObject({ state: "passed", tree: "t1" });
    const changed = noteChecks(noteChecks([], "t1", failed), "t2", { state: "passed", command: "npm run lint" });
    expect(changed.at(-1)).toMatchObject({ state: "passed", tree: "t2" });
  });
});
