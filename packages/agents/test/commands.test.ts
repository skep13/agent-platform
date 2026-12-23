import { describe, expect, it } from "vitest";
import { classifyCommand, DEFAULT_COMMAND_POLICY, splitCommand } from "../src/index.js";

const tierOf = (command: string) => classifyCommand(command, DEFAULT_COMMAND_POLICY).tier;

describe("commands", () => {
  it("tells the allowlist from what the owner must be asked about", () => {
    expect(["npm test", "git status", "go vet ./..."].map(tierOf)).toEqual(["allowlisted", "allowlisted", "allowlisted"]);
    expect(["uname -a", "git commit -m x"].map(tierOf)).toEqual(["outside", "outside"]);
    expect(["git push", "npm run deploy", "curl https://example.com"].map(tierOf)).toEqual(["publish", "publish", "publish"]);
    expect(classifyCommand("npm test", DEFAULT_COMMAND_POLICY).reason).toBeNull();
    expect(classifyCommand("npm run deploy", DEFAULT_COMMAND_POLICY).reason).toContain("asked every time");
  });

  it("asks about a publishing command even when the policy allows the program", () => {
    expect(classifyCommand("curl https://example.com", { allow: { curl: true } })).toMatchObject({ tier: "publish", reason: expect.stringContaining("asked every time") });
  });

  it("refuses outright what no approval can fix", () => {
    for (const command of ["cat ../secret", "cat /etc/passwd", "cat ~/.ssh/id", "./run.sh", "git diff --output=x", "git -C sub status", "git grep -Ovi x", "npm test && ls", "echo $HOME", "echo 'open", ""]) {
      expect(() => classifyCommand(command, DEFAULT_COMMAND_POLICY), command).toThrow();
    }
  });

  it("splits words and honours quotes", () => {
    expect(splitCommand(`node -e "1 + 1" 'a b'`)).toEqual(["node", "-e", "1 + 1", "a b"]);
  });
});
