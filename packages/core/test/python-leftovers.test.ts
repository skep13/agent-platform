import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { peekDiff } from "../src/peek-diff.js";
import { applySandbox, commitSandbox, createSandbox, diffSandbox } from "../src/sandbox.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

it("two jobs that both ran Python tests can both be applied, and leave no compiled files", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "annex-py-repo-")));
  git(repo, "init", "-q", "-b", "main");
  for (const name of ["a.py", "b.py"]) writeFileSync(join(repo, name), "x = 1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const boxes = realpathSync(mkdtempSync(join(tmpdir(), "annex-py-boxes-")));

  const jobs = await Promise.all(["a.py", "b.py"].map(async (name, i) => {
    const box = await createSandbox(repo, `job${i}`, boxes);
    writeFileSync(join(box.path, name), "x = 2\n");
    for (const at of ["__pycache__", "lib/__pycache__"]) {
      mkdirSync(join(box.path, at), { recursive: true });
      writeFileSync(join(box.path, at, "a.cpython-313.pyc"), `compiled by job ${i}`);
    }
    return { box, name };
  }));
  for (const { box, name } of jobs) {
    expect((await peekDiff(box)).files).toEqual([`M ${name}`]);
    expect((await diffSandbox(box)).files).toEqual([`M ${name}`]);
    expect(await commitSandbox(box, `change ${name}`)).toBe(true);
    await applySandbox(box, `apply ${name}`);
  }
  expect(git(repo, "ls-files").trim().split("\n")).toEqual(["a.py", "b.py"]);
  expect(readFileSync(join(repo, "a.py"), "utf8") + readFileSync(join(repo, "b.py"), "utf8")).toBe("x = 2\nx = 2\n");
}, 30_000); // it runs Python and git many times, which a busy CI machine does slowly
