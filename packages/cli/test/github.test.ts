import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";

const ID = "11111111-2222-3333-4444-555555555555";
const at = "2026-12-11T10:00:00.000Z";

function fakeServer(reply: (method: string, path: string, body: unknown) => unknown) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, path, body });
    return new Response(JSON.stringify(reply(method, path, body)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

async function annex(argv: string[], server: ReturnType<typeof fakeServer>) {
  const out: string[] = [];
  const code = await run(argv, { env: { ANNEX_TOKEN: "t0k3n" }, out: (t) => out.push(t), err: () => undefined, fetch: server.fetch, cwd: "/nowhere" });
  return { code, out: out.join("\n") };
}

describe("annex pr, checks and reviews", () => {
  it("takes --base, --title and --draft on pr only", () => {
    expect(parseInvocation(["pr", "ab12", "--base", "dev", "--title", "Fix sum", "--draft"], {}).command).toEqual({ name: "pr", id: "ab12", base: "dev", title: "Fix sum", draft: true });
    expect(parseInvocation(["checks", "ab12"], {}).command).toEqual({ name: "checks", id: "ab12" });
    expect(() => parseInvocation(["apply", "ab12", "--draft"], {})).toThrow(/--draft does not apply to annex apply/);
    expect(() => parseInvocation(["pr", "ab12", "--base", " "], {})).toThrow(/base branch/);
  });

  it("opens the pull request and prints where it is", async () => {
    const server = fakeServer(() => ({ id: ID, prompt: "fix", status: "awaiting_approval", created: at, updated: at, events: [{ type: "pull_request", at, repo: "o/r", number: 7, url: "https://github.test/o/r/pull/7", branch: "annex/111", base: "main", updated: false }] }));
    const r = await annex(["pr", ID, "--draft"], server);
    expect(r.code).toBe(0);
    expect(server.seen[0]).toEqual({ method: "POST", path: `/api/tasks/${ID}/pr`, body: { draft: true } });
    expect(r.out).toContain("Opened pull request #7 on o/r (annex/111 into main): https://github.test/o/r/pull/7");
  });

  it("prints CI checks and sends review comments", async () => {
    const status = { number: 7, url: "https://github.test/o/r/pull/7", state: "open", draft: false, head: "f".repeat(40), ci: "failing", checks: [{ name: "test", state: "failing", url: "https://ci.test/2" }] };
    const checks = await annex(["checks", ID], fakeServer(() => status));
    expect(checks.out).toContain("Pull request #7 is open: https://github.test/o/r/pull/7\nCI failing:\n  FAILED  test  https://ci.test/2");
  });
});

describe("annex reviews", () => {
  const preview = { comments: [{ id: "review-12", author: "rita", association: "COLLABORATOR", where: null, body: "Please add a test.", hash: "a".repeat(64) }, { id: "line-11", author: "sam", association: "OWNER", where: "sum.js:1", body: "Name this add?", hash: "b".repeat(64) }], ignored: 1 };
  const reviewServer = () => fakeServer((method) => (method === "GET" ? preview : { task: { id: ID }, sent: 2 }));

  async function reviews(answer: string | undefined, server = reviewServer()) {
    const out: string[] = [];
    const asked: string[] = [];
    const ask = answer === undefined ? undefined : async (q: string) => (asked.push(q), answer);
    const code = await run(["reviews", ID], { env: { ANNEX_TOKEN: "t0k3n" }, out: (t) => out.push(t), err: () => undefined, fetch: server.fetch, cwd: "/nowhere", ask });
    return { code, out: out.join("\n"), asked, server };
  }

  it("prints the comments it would send and sends them only after a yes", async () => {
    const yes = await reviews("y");
    expect(yes.out).toContain("rita (COLLABORATOR): Please add a test.");
    expect(yes.out).toContain("sam (OWNER) on sum.js:1: Name this add?");
    expect(yes.out).toContain("1 comment from people who are not the owner or a collaborator was left out.");
    expect(yes.asked).toEqual(["Send these 2 comments to the worker? [y/N] "]);
    expect(yes.server.seen.map((s) => s.method)).toEqual(["GET", "POST"]);
    expect(yes.server.seen[1]).toEqual({ method: "POST", path: `/api/tasks/${ID}/pr/comments`, body: { comments: [{ id: "review-12", hash: "a".repeat(64) }, { id: "line-11", hash: "b".repeat(64) }] } });
    expect(yes.out).toContain("Sent 2 new review comments to the worker");
  });

  it("sends nothing on a no, or with nobody to ask", async () => {
    const no = await reviews("n");
    expect(no.server.seen.map((s) => s.method)).toEqual(["GET"]);
    expect(no.out).toContain("Nothing was sent.");
    const unattended = await reviews(undefined);
    expect(unattended.server.seen.map((s) => s.method)).toEqual(["GET"]);
    expect(unattended.out).toContain("Nothing was sent: run annex reviews in a terminal to confirm.");
  });
});
