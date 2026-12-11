import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";
import { renderEvent } from "../src/render.js";

const ID = "11111111-2222-3333-4444-555555555555";
const at = "2026-12-11T10:00:00.000Z";

describe("safety tiers and the action log in the terminal client", () => {
  it("takes --tier on start and code only", () => {
    expect(parseInvocation(["start", "x", "--tier", "read-only"], {}).command).toMatchObject({ name: "start", tier: "read-only" });
    expect(parseInvocation(["code", "x", "--tier", "commands"], {}).command).toMatchObject({ name: "code", tier: "commands" });
    expect(() => parseInvocation(["start", "x", "--tier", "root"], {})).toThrow(/--tier must be read-only, workspace-write, commands, ask/);
    expect(() => parseInvocation(["list", "--tier", "ask"], {})).toThrow(/--tier does not apply to cteno list/);
    expect(parseInvocation(["log", "ab12"], {}).command).toEqual({ name: "log", id: "ab12" });
  });

  it("prints the action log as a table", async () => {
    const actions = [
      { at, who: "worker home/coder", tier: "publish", action: "ask", detail: "git push origin main", result: "waiting for the owner" },
      { at, who: "discord", tier: "publish", action: "answer", detail: "git push origin main", result: "denied" },
    ];
    const paths: string[] = [];
    const fetch = (async (url: string | URL | Request) => {
      paths.push(new URL(String(url)).pathname);
      return new Response(JSON.stringify({ actions }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    const out: string[] = [];
    const code = await run(["log", ID], { env: { CTENO_TOKEN: "t0k3n" }, out: (t) => out.push(t), err: () => undefined, fetch, cwd: "/nowhere" });
    expect(code).toBe(0);
    expect(paths).toEqual([`/api/tasks/${ID}/actions`]);
    const lines = out.join("\n").split("\n");
    expect(lines[0]).toMatch(/^WHEN\s+WHO\s+TIER\s+ACTION\s+DETAIL\s+RESULT$/);
    expect(lines[2]).toMatch(/discord\s+publish\s+answer\s+git push origin main\s+denied$/);
  });

  it("says when an approval is asked every time and who answered", () => {
    expect(renderEvent({ type: "approval", at, id: "a1", command: "git push", reason: "network", tier: "publish" })).toContain("Needs your approval (network or publish, asked every time): git push");
    expect(renderEvent({ type: "approval_answer", at, id: "a1", decision: "deny", by: "telegram" })).toContain("You said no to that command (telegram)");
  });
});
