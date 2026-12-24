import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { DEFAULT_COMMAND_POLICY, runProgram } from "../src/tools.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "annex-output-")));
const REFUSED_CACHE = "git: error: couldn't create cache file '/var/folders/mr/x0gn/T/xcrun_db-dix5ktzP' (errno=Operation not permitted)";
const printed = async (stdout: string, stderr: string): Promise<string> => {
  const code = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});`;
  return (await runProgram([process.execPath, "-e", code], { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 })).output;
};

afterAll(() => rmSync(root, { recursive: true, force: true }));

it("leaves out that the sandbox refused Apple's tools their cache, which changes nothing for the command", async () => {
  expect(await printed("", `${REFUSED_CACHE}\n${REFUSED_CACHE}\n`)).toBe("(no output)");
  expect(await printed(`${REFUSED_CACHE}\n M app.js\n`, `${REFUSED_CACHE}\nfatal: a real problem\n`)).toBe("M app.js\n\nfatal: a real problem");
});

it("keeps every other error about a file", async () => {
  const other = "git: error: couldn't create cache file '/home/x/cache' (errno=Operation not permitted)";
  expect(await printed("", other)).toBe(other);
});
