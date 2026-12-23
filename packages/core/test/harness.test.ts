import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTextAction, runAgent, type AgentStep } from "../src/agent.js";
import { ToolsUnsupportedError, type Turn, type TurnFn, type TurnRequest } from "../src/llm.js";
import { UntrustedGitError } from "../src/git-hardening.js";
import { applySandbox, commitSandbox, createSandbox, diffSandbox, removeSandbox } from "../src/sandbox.js";
import { DEFAULT_COMMAND_POLICY, resolveInside, splitCommand, TOOLS } from "../src/tools.js";

const provider = { id: "test", baseUrl: "http://test.invalid/v1" };

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
}

/** A tiny repo with a bug and a test that shows it. */
function buggyRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "annex-repo-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "sum.js"), "exports.sum = (a, b) => a - b;\n");
  writeFileSync(join(dir, "test.js"), 'const { sum } = require("./sum");\nif (sum(2, 3) !== 5) { console.error("sum(2, 3) gave " + sum(2, 3)); process.exit(1); }\nconsole.log("ok");\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const tool = (name: string) => TOOLS.find((t) => t.spec.name === name)!;
const ctx = (root: string) => ({ root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 });

/** A model that plays back a fixed list of turns, and records what it was sent. */
function scripted(turns: Turn[], seen: TurnRequest[] = []): TurnFn {
  let i = 0;
  return async (req) => {
    seen.push(req);
    const next = turns[i++];
    if (!next) throw new Error("the script ran out of turns");
    return next;
  };
}

const call = (name: string, args: Record<string, unknown>, id = name): Turn => ({
  content: "",
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});

describe("paths stay inside the job's folder", () => {
  it("allows normal paths and refuses escapes", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    mkdirSync(join(root, "src"));
    expect(resolveInside(root, "src/a.ts")).toContain("src");
    expect(resolveInside(root, ".")).toBeTruthy();
    expect(() => resolveInside(root, "../outside")).toThrow(/outside/);
    expect(() => resolveInside(root, "src/../../outside")).toThrow(/outside/);
    expect(() => resolveInside(root, "/etc/passwd")).toThrow(/outside/);
    expect(() => resolveInside(root, ".git/config")).toThrow(/\.git/);
    expect(() => resolveInside(root, "a\0b")).toThrow();
  });

  it("refuses a symlink that leads out", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const elsewhere = mkdtempSync(join(tmpdir(), "annex-else-"));
    writeFileSync(join(elsewhere, "secret.txt"), "nope");
    try {
      symlinkSync(elsewhere, join(root, "link"));
    } catch {
      return; // symlinks need extra rights on some systems
    }
    expect(() => resolveInside(root, "link/secret.txt")).toThrow(/outside/);
  });
});

describe("the .git folder, however it is named", () => {
  const symlinksWork = (() => {
    const probe = mkdtempSync(join(tmpdir(), "annex-link-"));
    try {
      symlinkSync(probe, join(probe, "self"));
      return true;
    } catch {
      return false;
    }
  })();

  it.runIf(symlinksWork)("refuses a link to .git, and a link to a .git that is not there yet", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    writeFileSync(join(root, ".git"), "gitdir: /somewhere\n");
    symlinkSync(".git", join(root, "g"));
    expect(() => resolveInside(root, "g")).toThrow(/\.git/);
    const other = mkdtempSync(join(tmpdir(), "annex-root-"));
    symlinkSync(".git", join(other, "g"));
    expect(() => resolveInside(other, "g")).toThrow(/does not exist/);
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "fine"));
    expect(resolveInside(root, "fine/a.txt")).toContain("fine");
  });

  it.runIf(process.platform === "darwin" || process.platform === "win32")("refuses .GIT where names ignore case", () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    mkdirSync(join(root, ".git"));
    expect(() => resolveInside(root, ".GIT/config")).toThrow(/\.git/);
    expect(() => resolveInside(root, ".Git")).toThrow(/\.git/);
  });
});

describe("commands", () => {
  it("splits plain commands and refuses shell syntax", () => {
    expect(splitCommand('node -e "console.log(1)"')).toEqual(["node", "-e", "console.log(1)"]);
    for (const bad of ["ls; rm -rf x", "cat a | grep b", "echo $HOME", "node a > out", "ls && ls", "ls `x`", "ls\\ x"]) {
      expect(() => splitCommand(bad), bad).toThrow(/Shell syntax/);
    }
  });

  it("only runs allowed programs and arguments", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const run = (command: string) => tool("run_command").run({ command }, ctx(root));
    for (const bad of ["curl http://x.test", "rm -rf .", "npm install", "npx something", "git push", "git -c core.pager=x log", "cat /etc/passwd", "cat ../x", "ls ~", "/bin/ls", "git diff --output=x"]) {
      await expect(run(bad), bad).rejects.toThrow();
    }
    const out = await run('node -e "console.log(40+2)"');
    expect(out).toEqual({ ok: true, output: "42" });
  });

  it("never lets git grep open files in another program", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const run = (command: string) => tool("run_command").run({ command }, { ...ctx(root), approve: async () => true });
    for (const bad of ["git grep -Otouch x", "git grep -nOtouch x", "git grep --open-files-in-pager=touch x", "git grep --open x", "git -c grep.x=1 grep -Otouch x", "git --no-pager grep -Otouch x", "git -C sub grep -Otouch x", "git --git-dir=.git grep -Otouch x"]) {
      await expect(run(bad), bad).rejects.toThrow(/open files/);
    }
    await expect(run("git grep -n x")).resolves.toMatchObject({ ok: false });
  });

  it("stops a command that runs too long", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const r = await tool("run_command").run({ command: 'node -e "setTimeout(()=>{},60000)"' }, { ...ctx(root), commandTimeoutMs: 400 });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/stopped/);
  });
});

describe("file tools", () => {
  it("edits exactly one match and explains failures", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    writeFileSync(join(root, "a.txt"), "one\ntwo\ntwo\n");
    const edit = (old_text: string, new_text: string) => tool("edit_file").run({ path: "a.txt", old_text, new_text }, ctx(root));
    expect((await edit("two", "x")).output).toMatch(/more than once/);
    expect((await edit("three", "x")).output).toMatch(/not found/);
    expect(await edit("one", "1")).toEqual({ ok: true, output: "Edited a.txt." });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("1\ntwo\ntwo\n");
    expect((await tool("write_file").run({ path: "new/dir/b.txt", content: "hi" }, ctx(root))).output).toBe("Wrote new/dir/b.txt (2 characters).");
    expect(readFileSync(join(root, "new/dir/b.txt"), "utf8")).toBe("hi");
    expect((await tool("read_file").run({ path: "a.txt", offset: 2, limit: 1 }, ctx(root))).output).toBe("2\ttwo");
    expect((await tool("list_files").run({}, ctx(root))).output).toContain("new/");
  });
});

describe("sandbox", () => {
  it("works in its own worktree and leaves the original alone", async () => {
    const repo = buggyRepo();
    const sandboxes = mkdtempSync(join(tmpdir(), "annex-sbx-"));
    const sb = await createSandbox(repo, "1234-abcd-5678", sandboxes);
    expect(sb.branch).toBe("annex/1234abcd5678");
    writeFileSync(join(sb.path, "sum.js"), "exports.sum = (a, b) => a + b;\n");
    writeFileSync(join(sb.path, "notes.md"), "new file\n");
    const diff = await diffSandbox(sb);
    expect(diff.files.sort()).toEqual(["A notes.md", "M sum.js"]);
    expect(diff.patch).toContain("+exports.sum = (a, b) => a + b;");
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b");
    expect(existsSync(join(repo, "notes.md"))).toBe(false);
    await removeSandbox(sb);
    expect(existsSync(sb.path)).toBe(false);
    expect(git(repo, "branch", "--list", "annex/*").trim()).toBe("");
  });

  it("makes and removes many copies of one repository at once", async () => {
    const repo = buggyRepo();
    const sandboxes = mkdtempSync(join(tmpdir(), "annex-sbx-"));
    const lanes = Array.from({ length: 6 }, async (_, lane) => {
      for (const round of [1, 2, 3]) await removeSandbox(await createSandbox(repo, `lane${lane}r${round}`, sandboxes));
    });
    await Promise.all(lanes);
    expect(git(repo, "branch", "--list", "annex/*").trim()).toBe("");
  }, 60_000);

  it("never runs the repository's hooks or the programs its settings name", async () => {
    const repo = buggyRepo();
    const marks = mkdtempSync(join(tmpdir(), "annex-marks-"));
    const leaveMark = (name: string) => `touch "${join(marks, name).replace(/\\/g, "/")}"`;
    const hooks = ["post-checkout", "pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-merge-commit", "post-merge", "reference-transaction", "post-index-change"];
    for (const hook of hooks) {
      const file = join(repo, ".git", "hooks", hook);
      writeFileSync(file, `#!/bin/sh\n${leaveMark(hook)}\n`);
      chmodSync(file, 0o755);
    }
    const monitor = join(repo, ".git", "monitor.sh");
    writeFileSync(monitor, `#!/bin/sh\n${leaveMark("fsmonitor")}\n`);
    chmodSync(monitor, 0o755);
    git(repo, "config", "core.fsmonitor", monitor.replace(/\\/g, "/"));
    git(repo, "config", "filter.planted.clean", `${leaveMark("clean")}; cat`);
    git(repo, "config", "filter.planted.smudge", `${leaveMark("smudge")}; cat`);
    git(repo, "config", "diff.planted.textconv", `${leaveMark("textconv")}; cat`);
    git(repo, "config", "diff.planted.command", leaveMark("diff-command"));
    git(repo, "config", "merge.planted.driver", leaveMark("merge-driver"));
    writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=planted diff=planted merge=planted\n");
    const sb = await createSandbox(repo, "planted", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    writeFileSync(join(sb.path, "sum.js"), "exports.sum = (a, b) => a + b;\n");
    expect((await diffSandbox(sb)).files).toEqual(["M sum.js"]);
    expect((await applySandbox(sb, "fix")).merged).toBe(true);
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a + b");
    expect(readdirSync(marks)).toEqual([]);
  });

  it("checks out the job's branch only after blanking what settings for that branch name", async () => {
    const repo = buggyRepo();
    const marks = mkdtempSync(join(tmpdir(), "annex-marks-"));
    const script = (name: string) => {
      const file = join(marks, "..", `${name}-${Date.now()}.sh`);
      writeFileSync(file, `#!/bin/sh\ntouch "${join(marks, name).replace(/\\/g, "/")}"\ncat\n`);
      chmodSync(file, 0o755);
      return file.replace(/\\/g, "/");
    };
    const include = join(repo, "..", `annex-onbranch-${Date.now()}.inc`);
    const hooks = mkdtempSync(join(tmpdir(), "annex-hooks-"));
    for (const hook of ["post-checkout", "pre-commit", "post-commit"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch "${join(marks, hook).replace(/\\/g, "/")}"\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    writeFileSync(include, `[filter "evil"]\n\tsmudge = ${script("smudge")}\n\tclean = ${script("clean")}\n[core]\n\tfsmonitor = ${script("fsmonitor")}\n\thooksPath = ${hooks.replace(/\\/g, "/")}\n`);
    const attributes = join(repo, "..", `annex-attrs-${Date.now()}`);
    writeFileSync(attributes, "* filter=evil\n");
    git(repo, "config", "core.attributesFile", attributes.replace(/\\/g, "/"));
    git(repo, "config", "includeIf.onbranch:annex/**.path", include.replace(/\\/g, "/"));
    const sb = await createSandbox(repo, "onbranch", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    expect(readFileSync(join(sb.path, "sum.js"), "utf8")).toContain("a - b");
    writeFileSync(join(sb.path, "sum.js"), "exports.sum = (a, b) => a + b;\n");
    expect((await diffSandbox(sb)).files).toEqual(["M sum.js"]);
    expect((await applySandbox(sb, "fix")).merged).toBe(true);
    expect(readdirSync(marks)).toEqual([]);
  });

  it("keeps using the working copy's own git folder even if its .git file is rewritten", async () => {
    const repo = buggyRepo();
    const root = mkdtempSync(join(tmpdir(), "annex-pin-"));
    const secret = join(root, "host-secret");
    mkdirSync(secret);
    writeFileSync(join(secret, "id_rsa"), "HOST-PRIVATE-KEY\n");
    const sb = await createSandbox(repo, "pinned", join(root, "boxes"));
    const evil = join(root, "evil");
    cpSync(readFileSync(join(sb.path, ".git"), "utf8").trim().replace(/^gitdir: /, ""), evil, { recursive: true });
    rmSync(join(evil, "commondir"));
    for (const part of ["objects", "refs"]) cpSync(join(repo, ".git", part), join(evil, part), { recursive: true });
    const mark = (name: string) => `touch "${join(root, name).replace(/\\/g, "/")}"`;
    writeFileSync(join(evil, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${secret.replace(/\\/g, "/")}\n[filter "f"]\n\tclean = ${mark("filter")}; cat\n[diff "d"]\n\ttextconv = ${mark("textconv")}; cat\n`);
    rmSync(join(sb.path, ".git"));
    writeFileSync(join(sb.path, ".git"), `gitdir: ${evil.replace(/\\/g, "/")}\n`);
    writeFileSync(join(sb.path, ".gitattributes"), "* filter=f diff=d\n");
    writeFileSync(join(sb.path, "sum.js"), "exports.sum = (a, b) => a + b;\n");
    const diff = await diffSandbox(sb);
    expect(diff.patch).not.toContain("HOST-PRIVATE-KEY");
    expect(diff.files).toContain("M sum.js");
    expect(existsSync(join(root, "filter"))).toBe(false);
    expect(existsSync(join(root, "textconv"))).toBe(false);
  });

  it("never runs git inside a repository that appeared in the working copy, node_modules included", async () => {
    const repo = buggyRepo();
    const marks = mkdtempSync(join(tmpdir(), "annex-marks-"));
    const sb = await createSandbox(repo, "embedded", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    const inner = join(sb.path, "node_modules", "x");
    mkdirSync(inner, { recursive: true });
    git(inner, "init", "-q", "-b", "main");
    writeFileSync(join(inner, ".gitattributes"), "f filter=evil\n");
    writeFileSync(join(inner, "f"), "x\n");
    git(inner, "add", "-A");
    git(inner, "commit", "-q", "-m", "x");
    git(inner, "config", "filter.evil.clean", `touch "${join(marks, "clean").replace(/\\/g, "/")}"; cat`);
    utimesSync(join(inner, "f"), new Date("2020-01-01"), new Date("2020-01-01"));
    await expect(commitSandbox(sb, "turn")).rejects.toThrow(UntrustedGitError);
    await expect(diffSandbox(sb)).rejects.toThrow(/node_modules/);
    expect(readdirSync(marks)).toEqual([]);
  });

  it("refuses a submodule entry the job's starting commit did not have", async () => {
    const repo = buggyRepo();
    const sb = await createSandbox(repo, "gitlink", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    const head = git(repo, "rev-parse", "HEAD").trim();
    git(sb.path, "update-index", "--add", "--cacheinfo", `160000,${head},lib`);
    await expect(diffSandbox(sb)).rejects.toThrow(/lib/);
  });

  it("refuses a submodule entry whose commit differs from the job's starting commit", async () => {
    const repo = buggyRepo();
    const lib = buggyRepo();
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
    git(repo, "commit", "-q", "-m", "with lib");
    const sb = await createSandbox(repo, "gitlinksha", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    const other = git(repo, "rev-parse", "HEAD").trim();
    git(sb.path, "update-index", "--cacheinfo", `160000,${other},lib`);
    await expect(diffSandbox(sb)).rejects.toThrow(UntrustedGitError);
  });

  it("names a folder called .GIT instead of failing on it", async () => {
    const repo = buggyRepo();
    const sb = await createSandbox(repo, "uppergit", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    mkdirSync(join(sb.path, "v", ".GIT"), { recursive: true });
    writeFileSync(join(sb.path, "v", ".GIT", "config"), "[core]\n");
    await expect(diffSandbox(sb)).rejects.toThrow(UntrustedGitError);
    await expect(commitSandbox(sb, "turn")).rejects.toThrow(/\.GIT/);
  });

  it("diffs a repository that tracks a file called HEAD", async () => {
    const repo = buggyRepo();
    writeFileSync(join(repo, "HEAD"), "not a ref\n");
    git(repo, "add", "HEAD");
    git(repo, "commit", "-q", "-m", "a HEAD file");
    const sb = await createSandbox(repo, "headfile", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    writeFileSync(join(sb.path, "sum.js"), "exports.sum = (a, b) => a + b;\n");
    expect((await diffSandbox(sb)).files).toEqual(["M sum.js"]);
  });

  it("explains a workspace that is not usable", async () => {
    const sandboxes = mkdtempSync(join(tmpdir(), "annex-sbx-"));
    await expect(createSandbox(join(sandboxes, "missing"), "x", sandboxes)).rejects.toThrow(/does not exist/);
    await expect(createSandbox(mkdtempSync(join(tmpdir(), "annex-plain-")), "x", sandboxes)).rejects.toThrow(/not a git repository/);
    const empty = mkdtempSync(join(tmpdir(), "annex-empty-"));
    git(empty, "init", "-q");
    await expect(createSandbox(empty, "x", sandboxes)).rejects.toThrow(/no commits/);
  });
});

describe("the agent loop", () => {
  it("fixes a failing test using only the tools, and the diff shows it", async () => {
    const repo = buggyRepo();
    const sb = await createSandbox(repo, "fix-sum", mkdtempSync(join(tmpdir(), "annex-sbx-")));
    const steps: AgentStep[] = [];
    const seen: TurnRequest[] = [];
    const model = scripted(
      [
        call("list_files", {}),
        call("run_command", { command: "node test.js" }),
        call("read_file", { path: "sum.js" }),
        call("edit_file", { path: "sum.js", old_text: "a - b", new_text: "a + b" }),
        call("run_command", { command: "node test.js" }),
        { content: "sum subtracted instead of adding. I changed it to add and test.js now passes.", toolCalls: [] },
      ],
      seen,
    );
    const result = await runAgent({ provider, model: "m", turn: model, task: "Make test.js pass.", root: sb.path, onStep: (s) => steps.push(s) });

    expect(result.stopReason).toBe("finished");
    expect(result.summary).toMatch(/now passes/);
    expect(steps.map((s) => s.call)).toEqual(["list_files", "run_command node test.js", "read_file sum.js", "edit_file sum.js", "run_command node test.js"]);
    expect(steps.map((s) => s.ok)).toEqual([true, false, true, true, true]);
    expect(steps[1]!.output).toContain("sum(2, 3) gave -1");
    expect(steps[4]!.output).toContain("ok");

    const diff = await diffSandbox(sb);
    expect(diff.files).toEqual(["M sum.js"]);
    expect(diff.patch).toContain("-exports.sum = (a, b) => a - b;");
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b"); // the original checkout is untouched

    // The model saw its own tool results on the next turn, in order.
    const last = seen[seen.length - 1]!.messages;
    expect(last.filter((m) => m.role === "tool")).toHaveLength(5);
    expect(seen[0]!.tools?.map((t) => t.name)).toEqual(["list_files", "read_file", "write_file", "edit_file", "run_command"]);
    await removeSandbox(sb);
  });

  it("returns a refused tool call to the model as an error and carries on", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const steps: AgentStep[] = [];
    const seen: TurnRequest[] = [];
    const model = scripted([call("run_command", { command: "curl http://evil.test" }), call("nope", {}), { content: "gave up", toolCalls: [] }], seen);
    const result = await runAgent({ provider, model: "m", turn: model, task: "x", root, onStep: (s) => steps.push(s) });
    expect(result.stopReason).toBe("finished");
    expect(steps.every((s) => !s.ok)).toBe(true);
    const toolMessages = seen[2]!.messages.filter((m) => m.role === "tool").map((m) => (m as { content: string }).content);
    expect(toolMessages[0]).toMatch(/Error: "curl" is not on the allowed list/);
    expect(toolMessages[1]).toMatch(/no tool called "nope"/);
  });

  it("tells the model which arguments a tool takes, and shows the file when an edit does not match", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    writeFileSync(join(root, "a.txt"), "the real first line\nsecond\n");
    const seen: TurnRequest[] = [];
    const model = scripted(
      [call("write_file", { path: "b.txt", body: "x" }), call("edit_file", { path: "a.txt", old_text: "guess", new_text: "y" }), { content: "done", toolCalls: [] }],
      seen,
    );
    await runAgent({ provider, model: "m", turn: model, task: "x", root });
    const results = seen[2]!.messages.filter((m) => m.role === "tool").map((m) => (m as { content: string }).content);
    expect(results[0]).toContain("write_file takes: path, content.");
    expect(results[1]).toContain("The file begins:\nthe real first line");
  });

  it("falls back to JSON actions for a model that refuses tools", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    writeFileSync(join(root, "a.txt"), "hello");
    const seen: TurnRequest[] = [];
    const replies = ['{"tool": "read_file", "args": {"path": "a.txt"}}', 'Reading done.\n{"done": "The file says hello."}'];
    let n = 0;
    const model: TurnFn = async (req) => {
      seen.push(req);
      if (req.tools) throw new ToolsUnsupportedError("no tools");
      return { content: replies[n++]!, toolCalls: [] };
    };
    const result = await runAgent({ provider, model: "m", turn: model, task: "x", root });
    expect(result).toMatchObject({ summary: "The file says hello.", stopReason: "finished", steps: 1 });
    const fallback = seen.filter((r) => !r.tools);
    expect(fallback).toHaveLength(2);
    expect((fallback[0]!.messages[0] as { content: string }).content).toContain('{"done"');
    expect(JSON.stringify(fallback[1]!.messages)).toContain("Result of read_file (ok):\\nhello");
  });

  it("stops at the turn limit and when told to stop", async () => {
    const root = mkdtempSync(join(tmpdir(), "annex-root-"));
    const forever: TurnFn = async () => call("list_files", {});
    expect(await runAgent({ provider, model: "m", turn: forever, task: "x", root, maxTurns: 3 })).toMatchObject({ stopReason: "max_turns", turns: 3, steps: 3 });

    const controller = new AbortController();
    const stopper: TurnFn = async () => {
      controller.abort();
      return call("list_files", {});
    };
    expect((await runAgent({ provider, model: "m", turn: stopper, task: "x", root, signal: controller.signal })).stopReason).toBe("stopped");
  });

  it("reads text actions and ignores plain text", () => {
    expect(parseTextAction('{"tool":"list_files","args":{"path":"."}}')).toEqual({ tool: "list_files", args: { path: "." } });
    expect(parseTextAction('ok {"done":"all good"} bye')).toEqual({ done: "all good", args: {} });
    // Llama-style, but only for a real tool name
    expect(parseTextAction('Sure.\n{"name": "edit_file", "parameters": {"path": "a", "old_text": "x", "new_text": "y"}}')).toEqual({
      tool: "edit_file",
      args: { path: "a", old_text: "x", new_text: "y" },
    });
    expect(parseTextAction('{"name": "Alice", "parameters": {"x": 1}}')).toBeNull();
    expect(parseTextAction("no json here")).toBeNull();
    expect(parseTextAction('{"something": 1}')).toBeNull();
  });
});

describe("applying a sandbox", () => {
  it("merges work that is already committed on the branch, and does nothing when there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annex-apply-"));
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
    g("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "1\n");
    g("add", "-A");
    g("commit", "-q", "-m", "start");
    const { applySandbox, commitSandbox } = await import("../src/sandbox.js");
    const sb = await createSandbox(dir, "applytest1", join(dir, "..", `sb-${Date.now()}`));
    writeFileSync(join(sb.path, "b.txt"), "2\n");
    await commitSandbox(sb, "checkpoint"); // already committed before apply
    expect((await applySandbox(sb, "merge")).merged).toBe(true);
    expect(existsSync(join(dir, "b.txt"))).toBe(true);
    const empty = await createSandbox(dir, "applytest2", join(dir, "..", `sb-${Date.now()}`));
    expect((await applySandbox(empty, "merge")).merged).toBe(false);
    expect(g("branch", "--list", "annex/*").trim()).toBe("");
  });
});
