import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCodeArgs, runCode, type CodeIo } from "../src/code.js";
import type { Turn, TurnFn } from "../src/llm.js";
import { normalizeArgs } from "../src/tools.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function buggyRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "tether-code-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  writeFileSync(join(dir, "check.js"), 'const {sum}=require("./sum");if(sum(2,3)!==5){console.error("sum is wrong");process.exit(1)}console.log("ok")\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const call = (name: string, args: Record<string, unknown>): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const scripted = (turns: Turn[]): TurnFn => {
  let i = 0;
  return async () => turns[i++] ?? { content: "done", toolCalls: [] };
};

function harness(repo: string, answers: string[], turns: Turn[]) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const io: CodeIo = {
    env: { TETHER_DATA_DIR: mkdtempSync(join(tmpdir(), "tether-code-data-")) },
    cwd: repo,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ask: async (q) => {
      asked.push(q);
      return answers.shift() ?? "k";
    },
    turn: scripted(turns),
  };
  return { io, out, err, asked };
}

const FIX = [
  call("read_file", { path: "sum.js" }),
  call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" }),
  call("run_command", { command: "node check.js" }),
  { content: "Fixed sum.", toolCalls: [] },
] as Turn[];

const base = ["--base-url", "http://test.invalid/v1", "--model", "m"];

describe("tether-code", () => {
  it("parses options and the task", () => {
    expect(parseCodeArgs(["--repo", "x", "--no-ask", "fix", "the", "bug"])).toMatchObject({ repo: "x", noAsk: true, task: "fix the bug" });
    expect(() => parseCodeArgs(["--max-turns", "0"])).toThrow(/whole number/);
    expect(() => parseCodeArgs(["--nope"])).toThrow(/Unknown option/);
    expect(() => parseCodeArgs(["--model"])).toThrow(/needs a value/);
  });

  it("fixes the bug, then applies it into the checkout on request", async () => {
    const repo = buggyRepo();
    const h = harness(repo, ["a"], FIX);
    expect(await runCode([...base, "fix sum"], h.io)).toBe(0);
    const text = h.out.join("\n");
    expect(text).toContain("ok   edit_file sum.js");
    expect(text).toContain("Files changed (1):");
    expect(text).toContain("M sum.js");
    expect(text).toContain("Applied.");
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a + b");
    expect(git(repo, "log", "--oneline")).toContain("Tether: fix sum");
    expect(git(repo, "branch", "--list", "tether/*").trim()).toBe("");
  });

  it("leaves the checkout alone when rejected", async () => {
    const repo = buggyRepo();
    const h = harness(repo, ["x"], FIX);
    expect(await runCode([...base, "fix sum"], h.io)).toBe(0);
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b");
    expect(git(repo, "branch", "--list", "tether/*").trim()).toBe("");
  });

  it("revises with a note, then applies", async () => {
    const repo = buggyRepo();
    const h = harness(repo, ["r keep the old style", "a"], [...FIX, call("write_file", { path: "NOTES.md", content: "hi" }), { content: "Added notes.", toolCalls: [] }]);
    expect(await runCode([...base, "fix sum"], h.io)).toBe(0);
    expect(existsSync(join(repo, "NOTES.md"))).toBe(true);
    expect(h.out.join("\n")).toContain("Files changed (2):");
  });

  it("asks before a command outside the allowlist and honours the answer", async () => {
    for (const [answer, ran] of [["n", false], ["y", true]] as const) {
      const repo = buggyRepo();
      const h = harness(repo, [answer, "x"], [call("run_command", { command: "uname -s" }), { content: "ok", toolCalls: [] }]);
      await runCode([...base, "look around"], h.io);
      expect(h.asked[0]).toMatch(/Run it\?/);
      const text = h.out.join("\n");
      expect(text).toContain("approval needed: uname -s");
      expect(text.includes("ok   run_command uname -s")).toBe(ran);
    }
  });

  it("refuses outside commands with --no-ask and never asks about paths outside the folder", async () => {
    const repo = buggyRepo();
    const h = harness(repo, ["x"], [call("run_command", { command: "uname -s" }), call("run_command", { command: "cat /etc/passwd" }), { content: "ok", toolCalls: [] }]);
    await runCode([...base, "--no-ask", "look"], h.io);
    const text = h.out.join("\n");
    expect(text).toContain("FAIL run_command uname -s");
    expect(text).toContain("points outside the job's folder");
    expect(h.asked.some((q) => /Run it\?/.test(q))).toBe(false);
  });

  it("without a person to ask, keeps the work as a branch and says how to apply it", async () => {
    const repo = buggyRepo();
    const h = harness(repo, [], FIX);
    h.io.ask = undefined;
    expect(await runCode([...base, "fix sum"], h.io)).toBe(0);
    expect(h.out.join("\n")).toMatch(/git -C .* merge --no-ff tether\//);
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b");
    expect(git(repo, "branch", "--list", "tether/*")).toContain("tether/");
  });

  it("refuses to apply over uncommitted changes in the checkout", async () => {
    const repo = buggyRepo();
    const h = harness(repo, ["a"], FIX);
    writeFileSync(join(repo, "sum.js"), "// local edit\n");
    expect(await runCode([...base, "fix sum"], h.io)).toBe(1);
    expect(h.err.join("\n")).toMatch(/uncommitted changes/);
    expect(h.err.join("\n")).toMatch(/worktree is still at/);
  });

  it("explains itself when there is no task or no model server", async () => {
    const h = harness(buggyRepo(), [], []);
    expect(await runCode([], h.io)).toBe(2);
    expect(h.err.join("\n")).toMatch(/say what you want done/);
    expect(await runCode(["--base-url", "http://x/v1", "task"], h.io)).toBe(1);
    expect(h.err.join("\n")).toMatch(/--base-url needs --model/);
  });
});

describe("argument aliases", () => {
  it("fills in the real name only when it is missing", () => {
    expect(normalizeArgs("write_file", { path: "a", new_text: "x" })).toEqual({ path: "a", content: "x" });
    expect(normalizeArgs("write_file", { path: "a", content: "real", new_text: "other" })).toEqual({ path: "a", content: "real", new_text: "other" });
    expect(normalizeArgs("read_file", { file: "a" })).toEqual({ path: "a" });
    expect(normalizeArgs("run_command", { cmd: "ls" })).toEqual({ command: "ls" });
    expect(normalizeArgs("unknown_tool", { a: 1 })).toEqual({ a: 1 });
  });
});
