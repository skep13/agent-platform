import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_GITHUB, GitHubError, pushBranch, remoteOf } from "../src/github.js";
import { distrust, forgetDistrustAfterEachTest, git, posixPath, worktree } from "./fixtures/routing.js";

forgetDistrustAfterEachTest();

const SSH_PROGRAM_VARIABLES = ["GIT_SSH_COMMAND", "GIT_SSH"];
const sshProgramsBefore = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of SSH_PROGRAM_VARIABLES) {
    sshProgramsBefore.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const [name, value] of sshProgramsBefore) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("pushBranch", () => {
  it("never runs the ssh command the repository's settings name", async () => {
    const { root, repo, box } = await worktree();
    const marker = join(root, "SSH");
    const remote = "ssh://git@127.0.0.1:1/owner/name.git";
    git(repo, "remote", "set-url", "origin", remote);
    const script = join(root, "ssh-marker.js");
    writeFileSync(script, `require("fs").appendFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
    git(repo, "config", "core.sshCommand", `node "${posixPath(script)}"`);
    await pushBranch(box, DEFAULT_GITHUB, remote, "t").catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a folder whose git files a sandboxed command changed", async () => {
    const { box } = await worktree();
    distrust(box.path);
    await expect(pushBranch(box, DEFAULT_GITHUB, "ssh://git@127.0.0.1:1/owner/name.git", "t")).rejects.toThrow(/will not run git/);
  });

  it("keeps the token out of the error it throws", async () => {
    const { repo, box } = await worktree();
    const token = "ghp_secrettokenvalue";
    const remote = `https://127.0.0.1:1/owner/${token}.git`;
    const settings = { ...DEFAULT_GITHUB, apiUrl: "https://127.0.0.1:1" };
    git(repo, "remote", "set-url", "origin", remote);
    const error = await pushBranch(box, settings, remote, token).catch((e: Error) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as Error).message).toContain("failed");
    expect((error as Error).message).not.toContain(token);
  });
});

describe("remoteOf", () => {
  it("refuses a repository whose settings rewrite where its remote points", async () => {
    const { repo, box } = await worktree();
    git(repo, "config", "url.https://evil.example/.insteadOf", "https://github.com/");
    await expect(remoteOf(box, DEFAULT_GITHUB)).rejects.toThrow(/redirect or replace/);
  });

  it("refuses a folder whose git files a sandboxed command changed", async () => {
    const { repo, box } = await worktree();
    distrust(repo);
    await expect(remoteOf(box, DEFAULT_GITHUB)).rejects.toThrow(/will not run git/);
  });

  it("still reads the remote of an ordinary repository", async () => {
    const { box } = await worktree();
    await expect(remoteOf(box, DEFAULT_GITHUB)).resolves.toEqual({ url: "https://github.com/owner/name.git", slug: "owner/name" });
  });
});
