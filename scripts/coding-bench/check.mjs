// Writes a task's project, and grades a folder with the task's hidden checks, each in a process of its own.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hard } from "./hard.mjs";
import { heldOut } from "./held-out.mjs";
import { tasks } from "./tasks.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@localhost", ...args], { cwd, encoding: "utf8" });

export function writeProject(task) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `oriel-bench-${task.id}-`)));
  for (const [name, text] of Object.entries(task.files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

const HELPERS = `
const assert = require("node:assert"), fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const need = (f) => require(path.resolve(f)), read = (f) => fs.readFileSync(f, "utf8"), eq = assert.deepStrictEqual;
const tick = () => new Promise((r) => setTimeout(r, 5));
const run = (...a) => { const r = cp.spawnSync("node", a, { encoding: "utf8", timeout: 5000 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
`;

/** The names of the checks a folder does not meet. */
export function failedChecks(task, dir) {
  return task.checks.filter(([, code]) => spawnSync("node", ["-e", `${HELPERS}(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); });`], { cwd: dir, timeout: 15_000 }).status !== 0).map(([name]) => name);
}

export function applySolution(task, dir) {
  for (const [name, change] of Object.entries(task.solve)) {
    const file = join(dir, name);
    let text = typeof change === "string" ? change : readFileSync(file, "utf8");
    if (typeof change !== "string") for (const [from, to] of change) {
      if (!text.includes(from)) throw new Error(`${task.id}: ${name} does not hold ${from}`);
      text = text.replace(from, () => to);
    }
    writeFileSync(file, text);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let bad = 0;
  for (const task of [...tasks, ...heldOut, ...hard]) {
    const dir = writeProject(task);
    const before = failedChecks(task, dir);
    applySolution(task, dir);
    const after = failedChecks(task, dir);
    const own = spawnSync("node", ["--test"], { cwd: dir }).status;
    if (!before.length || after.length || own !== 0) bad++;
    console.log(`${task.id}: ${before.length} of ${task.checks.length} checks fail at the start, ${after.length} with the reference answer${after.length ? ` (${after.join(", ")})` : ""}, own tests ${own === 0 ? "pass" : "FAIL"}`);
  }
  process.exit(bad ? 1 : 0);
}
