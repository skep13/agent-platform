import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_COMMAND_POLICY } from "@agent-platform/agents";
import { expect, it } from "vitest";
import { TOOLS, type ToolContext } from "../src/tools.js";

it("keeps the line break a file ended with when it is written anew, and adds none of its own", async () => {
  const root = mkdtempSync(join(tmpdir(), "annex-write-"));
  const write = TOOLS.find((t) => t.spec.name === "write_file")!;
  const after = async (before: string | null, content: string): Promise<string> => {
    if (before !== null) writeFileSync(join(root, "a.txt"), before);
    const path = before === null ? "new.txt" : "a.txt";
    const ctx: ToolContext = { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 1_000, approve: async () => true };
    expect((await write.run({ path, content }, ctx)).ok).toBe(true);
    return readFileSync(join(root, path), "utf8");
  };
  expect(await after("one\n", "two")).toBe("two\n");
  expect(await after("one\r\n", "two")).toBe("two\r\n");
  expect(await after("one", "two")).toBe("two");
  expect(await after("one\n", "two\n")).toBe("two\n");
  expect(await after("one\n", "")).toBe("");
  expect(await after(null, "two")).toBe("two");
});
