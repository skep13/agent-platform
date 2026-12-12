import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertGitTrusted,
  distrustGitIn,
  gitFilesChanged,
  hardenedGitEnv,
  keepUntrustedGitFoldersIn,
  programsTheRepositoryNames,
  snapshotGitFiles,
  trustGitAgain,
  UntrustedGitError,
} from "../src/git-hardening.js";

const folder = () => realpathSync(mkdtempSync(join(tmpdir(), "annex-gh-")));

describe("git hardening", () => {
  it("blanks only the programs the repository's own settings name, includes too", () => {
    const listing = [
      ["global", "file:/home/me/.gitconfig", "filter.lfs.smudge"],
      ["local", "file:.git/config", "filter.evil.clean"],
      ["local", "file:/x/evil.inc", "filter.evil.smudge"],
      ["local", "file:.git/config", "core.attributesfile"],
      ["worktree", "file:.git/config.worktree", "diff.x.textconv"],
      ["local", "file:.git/config", "user.name"],
      ["command", "command line:", "core.pager"],
    ]
      .map((row) => row.join("\0"))
      .join("\0");
    expect(programsTheRepositoryNames(`${listing}\0`)).toEqual(["filter.evil.clean", "filter.evil.smudge", "core.attributesfile", "diff.x.textconv"]);
    const env = hardenedGitEnv({}, ["filter.evil.smudge", "core.attributesfile"]);
    expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CONFIG_KEY_0: "filter.evil.smudge", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "core.attributesfile", GIT_CONFIG_VALUE_1: "/dev/null", GIT_CONFIG_KEY_2: "core.hooksPath" });
  });

  it("snapshots git files at any depth, skips node_modules and empty .git folders, and gives up past its limits", () => {
    const root = folder();
    mkdirSync(join(root, "a", "b", ".git"), { recursive: true });
    writeFileSync(join(root, "a", "b", ".git", "config"), "[core]\n");
    mkdirSync(join(root, "node_modules", "x", ".git"), { recursive: true });
    writeFileSync(join(root, "node_modules", "x", ".git", "config"), "[core]\n");
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "a", ".gitattributes"), "* -text\n");
    const seen = snapshotGitFiles(root)!;
    expect([...seen.keys()].some((k) => k.includes("node_modules"))).toBe(false);
    expect(seen.has(join(root, ".git"))).toBe(false);
    expect(seen.has(join(root, "a", "b", ".git", "config"))).toBe(true);
    expect(seen.has(join(root, "a", ".gitattributes"))).toBe(true);
    expect(snapshotGitFiles(root, { maxDepth: 12, maxEntries: 2 })).toBeNull();
    expect(snapshotGitFiles(root, { maxDepth: 0, maxEntries: 100 })).toBeNull();
    expect(gitFilesChanged(seen, null, root)).toHaveLength(1);
    writeFileSync(join(root, "a", ".gitattributes"), "* filter=x\n");
    expect(gitFilesChanged(seen, snapshotGitFiles(root), root)).toEqual([join("a", ".gitattributes")]);
  });

  it("keeps the folders it distrusts in a file until the owner removes them", () => {
    const list = join(folder(), "untrusted-git.json");
    keepUntrustedGitFoldersIn(list);
    const root = folder();
    mkdirSync(join(root, "sub"));
    distrustGitIn(root, ["sub/.git"]);
    expect(JSON.parse(readFileSync(list, "utf8"))).toEqual({ [root]: ["sub/.git"] });
    expect(() => assertGitTrusted(join(root, "sub"))).toThrow(UntrustedGitError);
    expect(() => assertGitTrusted(join(root, "sub"))).toThrow(list);
    expect(() => assertGitTrusted(folder())).not.toThrow();
    trustGitAgain(root);
    expect(() => assertGitTrusted(root)).not.toThrow();
    writeFileSync(list, "{ broken");
    expect(() => assertGitTrusted(root)).toThrow(/is fixed or removed/);
  });
});
