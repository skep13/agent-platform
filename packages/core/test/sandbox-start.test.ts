import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSandbox } from "../src/sandbox.js";

const folder = () => realpathSync.native(mkdtempSync(join(tmpdir(), "annex-start-")));

describe.skipIf(process.platform === "win32")("a workspace git gives no answer about", () => {
  const withGit = async (script: string, work: () => Promise<unknown>) => {
    const bin = folder();
    writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      return await work().catch((e: Error) => e.message);
    } finally {
      process.env.PATH = path;
    }
  };

  it("is only called no git repository when git says so", async () => {
    const repo = folder();
    const make = () => createSandbox(repo, "job", join(folder(), "copies"));
    expect(await withGit("echo 'fatal: not a git repository' >&2; exit 128", make)).toBe(`The workspace "${repo}" is not a git repository.`);
    expect(await withGit("echo 'xcrun: error: no developer tools' >&2; exit 1", make)).toMatch(/^Git could not look at the workspace .*no developer tools/s);
    expect(await withGit("kill -9 $$", make)).toMatch(/^Git could not look at the workspace/);
  });
});
