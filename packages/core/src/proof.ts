import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeChecks, isCodeFile, projectChecks, type CheckReport } from "./harness.js";
import { diffSandbox, inSandbox, treeOf, type Sandbox } from "./sandbox.js";

/**
 * What the owner can rely on when applying a chat's changes. A check counts only for the exact files it
 * ran on: its result is kept with git's hash of the whole working copy, so any later edit leaves the
 * changes unproven, and an undo brings back the proof of the version it returns to.
 */

const RECORDS_KEPT = 20;
const FILES_NAMED = 3;

/** One check the harness saw run, and the files it ran on. */
export interface CheckRecord extends CheckReport {
  tree: string;
}

export interface Proof {
  /** `none`: no code changed, so there is nothing to check. */
  state: CheckReport["state"] | "none";
  command?: string;
  /** Tests that were there before and were changed or removed, and files that decide what a check does. */
  testsChanged: string[];
  /** Commits on the owner's branch that the working copy does not have. */
  behind: number;
  /** Whether the owner should be asked before this is applied. */
  ask: boolean;
  /** The same in plain words, for every client to show as it is. */
  lines: string[];
}

export function noteChecks(records: readonly CheckRecord[], tree: string, ran: CheckReport | null): CheckRecord[] {
  if (!ran?.command) return [...records];
  const before = records.find((r) => r.tree === tree);
  // An easier check that passes, in a later message, does not answer for the one that failed on these files.
  if (before?.state === "failed" && before.command !== ran.command) return [...records];
  return [...records.filter((r) => r.tree !== tree), { ...ran, tree }].slice(-RECORDS_KEPT);
}

const TEST_FILE = /(^|\/)(tests?|__tests__|__snapshots__|specs?)\/|(^|[/._-])(test|spec)s?\.[^/.]+$|(^|\/)(test_[^/]*|conftest)\.py$/i;
const CHECK_SETTINGS = /(^|\/)(pytest\.ini|tox\.ini|noxfile\.py|Makefile|justfile|\.mocharc[^/]*|(vitest|jest|playwright|karma)\.config\.[^/]+)$/i;

interface Changed {
  added: boolean;
  /** Where the file was before, for one that moved. */
  before: string;
  now: string;
}

/** Reads a line of `git diff --name-status` as `diffSandbox` gives it. */
function changedFile(line: string): Changed {
  const [, status = "", rest = ""] = /^(\S+) (.*)$/.exec(line) ?? [];
  const paths = rest.split("\t").map((path) => path.replace(/^"|"$/g, ""));
  return { added: status === "A", before: paths[0] ?? "", now: paths.at(-1) ?? "" };
}

function scriptsIn(text: string): string {
  try {
    return JSON.stringify((JSON.parse(text) as { scripts?: unknown }).scripts ?? {});
  } catch {
    return text;
  }
}

async function scriptsChanged(sandbox: Sandbox, base: string, path: string): Promise<boolean> {
  const before = await inSandbox(sandbox, ["show", `${base}:${path}`]).catch(() => "{}");
  const file = join(sandbox.path, path);
  return scriptsIn(before) !== scriptsIn(existsSync(file) ? readFileSync(file, "utf8") : "{}");
}

async function testsTouched(sandbox: Sandbox, base: string, files: Changed[]): Promise<string[]> {
  const out: string[] = [];
  for (const { added, before } of files) {
    if (added) continue;
    const decides = /(^|\/)package\.json$/.test(before) ? await scriptsChanged(sandbox, base, before) : TEST_FILE.test(before) || CHECK_SETTINGS.test(before);
    if (decides) out.push(before);
  }
  return out;
}

/** Commits the owner made since the copy was taken. The two together are not what was checked. */
async function commitsMissing(sandbox: Sandbox): Promise<number> {
  const head = (await inSandbox({ ...sandbox, path: sandbox.repo, gitDir: undefined }, ["rev-parse", "HEAD"])).trim();
  return Number((await inSandbox(sandbox, ["rev-list", "--count", `HEAD..${head}`])).trim());
}

const named = (files: string[]): string => `${files.slice(0, FILES_NAMED).join(", ")}${files.length > FILES_NAMED ? ` and ${files.length - FILES_NAMED} more` : ""}`;

/** The message of the commit that brings a chat's work in, so the project's history says what was checked. */
export const applyMessage = (proof: Proof | null): string => ["Annex chat session", ...(proof ? [proof.lines.join("\n")] : [])].join("\n\n");

/** Null when there is nothing to apply. */
export async function proofOf(sandbox: Sandbox, base: string, records: readonly CheckRecord[]): Promise<Proof | null> {
  const { files } = await diffSandbox(sandbox, undefined, base);
  if (!files.length) return null;
  const changed = files.map(changedFile);
  const [tree, testsChanged, behind] = [await treeOf(sandbox), await testsTouched(sandbox, base, changed), await commitsMissing(sandbox)];
  const code = changed.some(({ before, now }) => isCodeFile(before) || isCodeFile(now));
  const record = records.find((r) => r.tree === tree);
  const report: CheckReport | null = record ?? (code ? { state: "not_run" } : null);
  const canCheck = projectChecks(sandbox.path).length > 0;
  const lines = [
    !report ? "No code changed, so there is nothing to check."
    : report.state === "passed" ? `Checked: ${report.command} passed on exactly these files.`
    : report.state !== "not_run" ? describeChecks(report)
    : canCheck ? "Not checked: no test or check has run on these files as they are now."
    : "Not checked: no tests were found in this project.",
    ...(testsChanged.length ? [`Look at these yourself: it changed what the checks test (${named(testsChanged)}).`] : []),
    ...(behind ? [`Your branch has ${behind} newer ${behind === 1 ? "commit" : "commits"}, so the two together have not been checked.`] : []),
  ];
  const unproven = report !== null && report.state !== "passed" && (report.state !== "not_run" || canCheck);
  return {
    state: report?.state ?? "none",
    ...(report?.command ? { command: report.command } : {}),
    testsChanged,
    behind,
    ask: unproven || testsChanged.length > 0 || behind > 0,
    lines,
  };
}
