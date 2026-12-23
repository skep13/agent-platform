import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { Registry } from "../src/registry.js";

describe("text made to be slow", () => {
  it("does not hold up an agent that reads six such files", async () => {
    const config = normalizeConfig({ providers: [{ id: "cloud", baseUrl: "http://cloud.test/v1" }] });
    const registry = new Registry(config, async () => ["m"]);
    await registry.refresh();
    const guard = new Guard(() => registry.list(), config, null);
    const root = mkdtempSync(join(tmpdir(), "annex-slow-"));
    writeFileSync(join(root, "a.txt"), `token=${"a1".repeat(50_000)}`);
    const left = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: "read_file", arguments: JSON.stringify({ path: "a.txt", offset: 1, limit: 100 + i }) }));
    let longest = 0;
    let asked = performance.now();
    const guarded = guard.turnFn(async () => {
      longest = Math.max(longest, performance.now() - asked);
      const call = left.shift();
      return call ? { content: "", toolCalls: [call] } : { content: "done", toolCalls: [] };
    }, { data: "allow", by: "owner", ref: "t" });
    await runAgent({ provider: config.providers[0]!, model: "m", task: "read", root, turn: (req) => ((asked = performance.now()), guarded(req)) });
    expect(left).toEqual([]);
    expect(longest).toBeLessThan(1000);
  });
});
