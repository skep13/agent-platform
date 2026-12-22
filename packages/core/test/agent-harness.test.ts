import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HARNESS_MARK, parseTextAction, runAgent, type AgentOptions } from "../src/agent.js";
import { exploreTool } from "../src/explore.js";
import { CheckWatch, describeChecks, dropOldOutput, isCheckCommand, isContextOverflow, isTransient, projectChecks, retryWait } from "../src/harness.js";
import { ModelHttpError, type AgentMessage, type Turn, type TurnFn, type TurnRequest } from "../src/llm.js";
import { DEFAULT_COMMAND_POLICY, TOOLS } from "../src/tools.js";

const provider = { id: "fake", baseUrl: "http://127.0.0.1:1/v1" };
const folder = (files: Record<string, string> = {}): string => {
  const root = mkdtempSync(join(tmpdir(), "annex-loop-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
};
let n = 0;
const call = (name: string, args: unknown): Turn => ({ content: "", toolCalls: [{ id: `c${n++}`, name, arguments: typeof args === "string" ? args : JSON.stringify(args) }] });
const say = (content: string, cut = false): Turn => ({ content, toolCalls: [], ...(cut ? { cut } : {}) });

/** Plays the replies in order; an Error is thrown. The last one repeats. */
function scripted(replies: (Turn | Error)[]): { turn: TurnFn; seen: TurnRequest[] } {
  const seen: TurnRequest[] = [];
  let i = 0;
  const turn: TurnFn = async (req) => {
    seen.push({ ...req, messages: structuredClone(req.messages) });
    const reply = replies[Math.min(i++, replies.length - 1)]!;
    if (reply instanceof Error) throw reply;
    return structuredClone(reply);
  };
  return { turn, seen };
}
const run = (root: string, turn: TurnFn, more: Partial<AgentOptions> = {}) => runAgent({ provider, model: "m", turn, task: "do it", root, retryWaitsMs: [1, 1, 1], ...more });
const http = (status: number, body = "", after?: number) => new ModelHttpError(`fake/m: HTTP ${status} ${body}`, status, after);

describe("when the model fails", () => {
  it("tries again after a passing failure, says so, and does not spend a step on it", async () => {
    const { turn } = scripted([http(503), new TypeError("fetch failed"), say("hello")]);
    const notices: string[] = [];
    const r = await run(folder(), turn, { onNotice: (t) => notices.push(t), maxTurns: 1 });
    expect(r).toMatchObject({ summary: "hello", stopReason: "finished", turns: 1 });
    expect(notices).toHaveLength(2);
  });

  it("does not retry a refusal, and gives up on a server that asks for a long wait", async () => {
    const { turn, seen } = scripted([http(401)]);
    await expect(run(folder(), turn)).rejects.toThrow("401");
    expect(seen).toHaveLength(1);
    expect(retryWait(http(429, "", 3_600_000), 0)).toBeNull();
    expect(retryWait(http(429, "", 9_000), 0)).toBe(9_000);
    expect(isTransient(new Error("claude: HTTP 529 (overloaded_error)"))).toBe(true);
    expect(isTransient(new Error("over budget"))).toBe(false);
  });

  it("does not wait for a try that would come after the time is up", async () => {
    const { turn, seen } = scripted([http(503), say("too late")]);
    await expect(run(folder(), turn, { maxMillis: 1_000, retryWaitsMs: [3_000] })).rejects.toThrow("503");
    expect(seen).toHaveLength(1);
  });

  it("keeps the work done so far when asked to", async () => {
    const root = folder({ "a.txt": "one" });
    const { turn } = scripted([call("read_file", { path: "a.txt" }), http(500), http(500), http(500), http(500)]);
    const r = await run(root, turn, { keepWorkOnError: true });
    expect(r.stopReason).toBe("model_error");
    expect(r.error).toContain("500");
    expect(r.messages.at(-1)).toMatchObject({ role: "tool", content: "one" });
  });

  it("makes room and carries on when the server says the conversation is too long", async () => {
    const root = folder({ "a.txt": "x".repeat(5_000) });
    const replies: (Turn | Error)[] = [1, 2, 3, 4].map((offset) => call("read_file", { path: "a.txt", offset: 1, limit: offset }));
    const { turn, seen } = scripted([...replies, http(400, "request exceeds the available context size"), say("the summary"), say("done")]);
    const r = await run(root, turn);
    expect(r.summary).toBe("done");
    expect(JSON.stringify(seen.at(-1)!.messages)).toContain("word for word:\\ndo it");
    expect(isContextOverflow(http(401, "context length"))).toBe(false);
  });
});

describe("half replies", () => {
  it("asks again after an empty reply, and gives up politely", async () => {
    const back = scripted([say(""), say("here")]);
    expect((await run(folder(), back.turn)).summary).toBe("here");
    expect(back.seen[1]!.messages.at(-1)!.content).toContain(HARNESS_MARK);
    const never = scripted([say("")]);
    expect(await run(folder(), never.turn)).toMatchObject({ summary: "The model gave no answer.", stopReason: "finished" });
    expect(never.seen).toHaveLength(3);
  });

  it("joins an answer that was cut off, with more room the next time", async () => {
    const { turn, seen } = scripted([say("The first half", true), say(" and the rest.")]);
    expect((await run(folder(), turn)).summary).toBe("The first half and the rest.");
    expect(seen[1]!.maxTokens).toBeGreaterThan(4096);
  });

  it("explains a tool call that was cut off instead of calling it bad JSON", async () => {
    const { turn, seen } = scripted([{ ...call("write_file", '{"path":"a.txt","content":"abc'), cut: true }, say("ok")]);
    await run(folder(), turn);
    expect(seen[1]!.messages.at(-1)!.content).toContain("length limit");
  });

  it("reads calls a server left in the text", () => {
    expect(parseTextAction("<tool_call>\n<function=read_file>\n<parameter=path>\nsrc/a.ts\n</parameter>\n<parameter=limit>\n20\n</parameter>\n</function>\n</tool_call>")).toEqual({ tool: "read_file", args: { path: "src/a.ts", limit: 20 } });
    expect(parseTextAction('<tool_call>{"name":"list_files","arguments":{"path":"."}}</tool_call>\n<tool_call>{"name":"read_file","arguments":{"path":"a"}}</tool_call>')).toEqual({ tool: "list_files", args: { path: "." } });
    expect(parseTextAction("<function=format_disk></function>")).toBeNull();
  });
});

describe("a text made to hold it up", () => {
  const soon = async (work: () => unknown) => {
    const from = performance.now();
    await work();
    expect(performance.now() - from).toBeLessThan(500);
  };

  it.each(["<tool_call>", "<function=read_file>", "<function=read_file><parameter=path>", "<parameter=path>", "<function=read_file>\n"])("reads 100,000 characters of %j at once", async (mark) => {
    await soon(() => parseTextAction(mark.repeat(100_000 / mark.length)));
    await soon(() => parseTextAction(`<function=read_file>${mark.repeat(100_000 / mark.length)}`));
  });

  it("looks for a passage in a file of like lines at once", async () => {
    const root = folder({ "a.txt": "a \n".repeat(33_000) });
    const edit = TOOLS.find((t) => t.spec.name === "edit_file")!;
    await soon(async () => expect((await edit.run({ path: "a.txt", old_text: `${"a\n".repeat(6_000)}b`, new_text: "" }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1_000 })).output).toContain("not found"));
  });
});

describe("going round in circles", () => {
  it("warns, then stops, and asks for a last word", async () => {
    const root = folder({ "a.txt": "same" });
    const again = call("read_file", { path: "a.txt" });
    const { turn, seen } = scripted([again, again, again, again, again, say("I could not find it.")]);
    const r = await run(root, turn);
    expect(r).toMatchObject({ stopReason: "stuck", summary: "I could not find it.", steps: 5 });
    expect(seen[2]!.messages.at(-1)!.content).toBe("same");
    expect(seen[3]!.messages.at(-1)!.content).toContain("exact call 3 times");
  });

  it("lets the same check run again after each edit", async () => {
    const root = folder({ "a.js": "0" });
    const steps = [0, 1, 2, 3, 4, 5].flatMap((i) => [call("edit_file", { path: "a.js", old_text: String(i), new_text: String(i + 1) }), call("run_command", { command: "ls" })]);
    const { turn } = scripted([...steps, say("done"), say("done")]);
    expect((await run(root, turn)).stopReason).toBe("finished");
  });

  it("says where things stand when it runs out of steps", async () => {
    const root = folder({ "a.txt": "a", "b.txt": "b" });
    const { turn } = scripted([call("read_file", { path: "a.txt" }), call("read_file", { path: "b.txt" }), say("Read both, nothing changed yet.")]);
    expect(await run(root, turn, { maxTurns: 2 })).toMatchObject({ stopReason: "max_turns", summary: "Read both, nothing changed yet." });
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("checks", () => {
  const project = () => folder({ "package.json": JSON.stringify({ scripts: { test: "node test.js", lint: "eslint ." } }), "test.js": 'process.exit(require("fs").readFileSync("a.js", "utf8") === "good" ? 0 : 1);', "a.js": "old" });

  it("sends a model back once when it changed code and ran nothing, and reports what really ran", async () => {
    const { turn, seen } = scripted([call("write_file", { path: "a.js", content: "good" }), say("All done, tests pass!"), call("run_command", { command: "node test.js" }), say("Now they do.")]);
    const r = await run(project(), turn);
    expect(seen[2]!.messages.at(-1)!.content).toContain("npm test, npm run lint");
    expect(r).toMatchObject({ summary: "Now they do.", checks: { state: "passed", command: "node test.js" } });
  });

  it("does not take the model's word for it", async () => {
    const { turn } = scripted([call("write_file", { path: "a.js", content: "bad" }), call("run_command", { command: "node test.js" }), say("Tests pass!")]);
    expect((await run(project(), turn)).checks).toEqual({ state: "failed", command: "node test.js" });
  });

  it("leaves notes, questions and projects without checks alone", async () => {
    const notes = scripted([call("write_file", { path: "README.md", content: "hi" }), say("done")]);
    expect((await run(project(), notes.turn)).checks).toBeNull();
    const bare = scripted([call("write_file", { path: "a.js", content: "x" }), say("done")]);
    expect((await run(folder(), bare.turn)).checks).toEqual({ state: "not_run" });
    expect(bare.seen).toHaveLength(2);
  });

  const afterEdit = (...ran: [command: string, ok: boolean][]) => {
    const w = new CheckWatch();
    w.note("edit_file", { path: "a.ts" }, true);
    for (const [command, ok] of ran) w.note("run_command", { command }, ok);
    return w.report();
  };

  it("does not take a question for a check, nor another check for the one that failed", () => {
    for (const no of ["npm ls vitest", "npm test --help", "npm view jest", "npm install vitest", "npm run", "npm run test --if-present", "npx vitest list", "npx vitest --version", "pytest --collect-only", "node gen.js test", "node -e test", "make -n test", "cargo test --no-run", "ruff format ."])
      expect(isCheckCommand(no), no).toBe(false);
    for (const yes of ["pytest -v", "go test -v ./...", "npm -w packages/core run check", "npm run -w core test:unit", "yarn workspace core test", "pnpm --filter core vitest run", "npm exec -- vitest run", "node --import tsx --test a.ts", "python3 -W error -m unittest", "python3 manage.py test", "uv run pytest", "cargo fmt --check", "./gradlew clean test", "tox"])
      expect(isCheckCommand(yes), yes).toBe(true);
    const failed = { state: "failed", command: "npm test" };
    for (const next of ["npm ls vitest", "npm test --help", "cat a.ts", "git diff"]) expect(afterEdit(["npm test", false], [next, true]), next).toEqual(failed);
    expect(afterEdit(["npm test", false], ["npm run lint", true])).toEqual(failed);
    expect(afterEdit(["npm test", false], ["npm test", true])).toEqual({ state: "passed", command: "npm test" });
  });

  it("says it does not know when something that may change code ran after the check", async () => {
    const files = { "package.json": JSON.stringify({ scripts: { test: "node test.js" } }), "test.js": "", "a.js": "old", "gen.js": 'require("fs").writeFileSync("a.js", "worse");' };
    const { turn, seen } = scripted([call("write_file", { path: "a.js", content: "good" }), call("run_command", { command: "node test.js" }), call("run_command", { command: "node gen.js" }), say("Tests pass!"), say("As I said.")]);
    const { checks } = await run(folder(files), turn);
    expect(checks).toEqual({ state: "unknown", command: "node test.js", was: "passed", after: "node gen.js" });
    expect(describeChecks(checks)).toBe("Not known: node test.js passed, but node gen.js ran after it and may have changed the code.");
    expect(seen[4]!.messages.at(-1)!.content).toContain("Run node test.js again");
    expect(afterEdit(["npm test", true], ["node gen.js", true], ["npm test", true])!.state).toBe("passed");
    expect(afterEdit(["npm test", true], ["git status", true])!.state).toBe("passed");
  });

  it("does not count a check that never started", async () => {
    vi.stubEnv("PATH", folder());
    const { turn } = scripted([call("write_file", { path: "a.js", content: "x" }), call("run_command", { command: "phpunit" }), call("run_command", { command: "tox" }), say("done")]);
    const { checks } = await run(folder(), turn, { approve: async () => false, policy: { allow: { phpunit: true } } });
    expect(checks).toEqual({ state: "not_run" });
  });

  it("knows a check when it sees one, and forgets it after the next change", () => {
    for (const yes of ["npm test", "npm run check", "npm t", "python3 -m pytest -q", "go vet ./...", "cargo clippy", "make test", "npx tsc --noEmit", "node --test"]) expect(isCheckCommand(yes), yes).toBe(true);
    for (const no of ["ls test", "cat test.js", "git status", "npm install", "node server.js", "tsc --version", "grep -r test ."]) expect(isCheckCommand(no), no).toBe(false);
    const w = new CheckWatch();
    w.note("edit_file", { path: "a.ts" }, true);
    w.note("run_command", { command: "npm test" }, true);
    expect(w.report()!.state).toBe("passed");
    w.note("edit_file", { path: "a.ts" }, true);
    expect(w.report()!.state).toBe("not_run");
    expect(projectChecks(folder({ "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }))).toEqual([]);
  });
});

describe("messages while it works", () => {
  it("reads a note before the next step, and does not finish over one", async () => {
    const root = folder({ "a.txt": "a" });
    const { turn, seen } = scripted([call("read_file", { path: "a.txt" }), say("done"), say("done both")]);
    const waiting: string[][] = [[], ["also b"], ["and c"], [], []];
    const r = await run(root, turn, { takeNotes: () => waiting.shift() ?? [] });
    expect(seen[1]!.messages.at(-1)).toEqual({ role: "user", content: "also b" });
    expect(seen[2]!.messages.at(-1)).toEqual({ role: "user", content: "and c" });
    expect(r.summary).toBe("done both");
  });

  it("answers every call when stopped part way, so the chat can go on", async () => {
    const root = folder({ "a.txt": "a" });
    const stop = new AbortController();
    const two: Turn = { content: "", toolCalls: [...call("read_file", { path: "a.txt" }).toolCalls, ...call("read_file", { path: "a.txt" }).toolCalls] };
    const r = await run(root, scripted([two]).turn, { signal: stop.signal, onStep: () => stop.abort() });
    expect(r.stopReason).toBe("stopped");
    expect(r.steps).toBe(1);
    expect(r.messages.filter((m) => m.role === "tool")).toHaveLength(2);
  });
});

describe("room", () => {
  it("empties old output before summarising anything", async () => {
    const spoken: AgentMessage[] = [{ role: "user", content: "u".repeat(5_000) }, { role: "assistant", content: "a".repeat(5_000) }];
    const messages: AgentMessage[] = [{ role: "system", content: "s" }, ...structuredClone(spoken), { role: "tool", toolCallId: "1", content: "y".repeat(5_000) }, { role: "tool", toolCallId: "2", content: "z".repeat(5_000) }];
    expect(dropOldOutput(messages, 1)).toBeGreaterThan(4_000);
    expect(messages.slice(1, 3)).toEqual(spoken);
    expect(messages[3]!.content).toContain("older output removed");
    expect(messages[4]!.content).toHaveLength(5_000);
  });

  it("gives a small model less of a big file at once", async () => {
    const { turn, seen } = scripted([call("read_file", { path: "big.txt" }), say("ok")]);
    await run(folder({ "big.txt": "x".repeat(29_000) }), turn, { contextTokens: 14_000 });
    expect(seen[1]!.messages.at(-1)!.content!.length).toBeLessThan(13_000);
  });

  it("keeps the end of what a command printed for a small model", async () => {
    const { turn, seen } = scripted([call("run_command", { command: "node long.js" }), say("ok")]);
    await run(folder({ "long.js": "console.log('THE START ' + 'x'.repeat(6000) + ' THE RESULT')" }), turn, { contextTokens: 2_000 });
    const got = seen[1]!.messages.at(-1)!.content!;
    expect(got).toContain("THE START");
    expect(got.trimEnd().endsWith("THE RESULT")).toBe(true);
    expect(got.length).toBeLessThan(4_100);
  });
});

describe("explore", () => {
  it("answers from its own conversation, can only look, and names what it read", async () => {
    const root = folder({ "a.txt": "the port is 81" });
    const { turn, seen } = scripted([call("read_file", { path: "a.txt" }), call("write_file", { path: "b.txt", content: "x" }), say("a.txt:1 sets port 81")]);
    const steps: string[] = [];
    const tool = exploreTool({ provider, model: "m", turn, onStep: (s) => steps.push(s.call) });
    const r = await tool.run({ question: "Which port?" }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000 });
    expect(r.output).toBe("a.txt:1 sets port 81\n\nFiles it read: a.txt.");
    expect(seen[0]!.tools!.map((t) => t.name).sort()).toEqual(["find_files", "list_files", "read_file", "search_text"]);
    expect(seen[2]!.messages.at(-1)!.content).toContain('no tool called "write_file"');
    expect(steps[0]).toBe("explore: read_file a.txt");
  });
});

describe("edit_file", () => {
  const edit = async (text: string, args: Record<string, unknown>) => {
    const root = folder({ "a.py": text });
    const r = await TOOLS.find((t) => t.spec.name === "edit_file")!.run({ path: "a.py", ...args }, { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1000 });
    return { ...r, text: readFileSync(join(root, "a.py"), "utf8") };
  };

  it("forgives line numbers, line-end spaces and Windows line ends", async () => {
    expect((await edit("a = 1\nb = 2\n", { old_text: "1\ta = 1\n2\tb = 2", new_text: "1\ta = 3\n2\tb = 4" })).text).toBe("a = 3\nb = 4\n");
    expect((await edit("a = 1\nb = 2\n", { old_text: "1\ta = 1\n2\tb = 2", new_text: "1\ta = 1\nnew = 5\n2\tb = 2" })).text).toBe("a = 1\nnew = 5\nb = 2\n");
    expect((await edit("a = 1  \nb = 2\n", { old_text: "a = 1\nb = 2", new_text: "c = 3" })).text).toBe("c = 3\n");
    expect((await edit("a\r\nb\r\nc\r\n", { old_text: "a\nb", new_text: "x\ny" })).text).toBe("x\r\ny\r\nc\r\n");
  });

  it("fits a block to the file's indentation, but not one whose shape differs", async () => {
    const file = "class A:\n    def f(self):\n        return 1\n";
    expect((await edit(file, { old_text: "def f(self):\n    return 1", new_text: "def f(self):\n    return 2" })).text).toBe("class A:\n    def f(self):\n        return 2\n");
    const odd = await edit(file, { old_text: "def f(self):\nreturn 1", new_text: "pass" });
    expect(odd.ok).toBe(false);
    expect(odd.text).toBe(file);
  });

  it("changes every place only when told to, and points at the nearest lines on a miss", async () => {
    expect((await edit("x x", { old_text: "x", new_text: "y" })).ok).toBe(false);
    expect((await edit("x x", { old_text: "x", new_text: "y", replace_all: true })).text).toBe("y y");
    const far = `${"filler\n".repeat(40)}total = count_items(basket)\n`;
    expect((await edit(far, { old_text: "total = count_items(cart)", new_text: "" })).output).toContain("total = count_items(basket)");
  });
});
