import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";

const ID = "11111111-2222-3333-4444-555555555555";
const at = "2026-12-11T10:00:00.000Z";
const task = { id: ID, prompt: "fix sum", skill: "code", status: "approved", createdAt: at, updatedAt: at, result: "ok" };

function fakeServer(reply: (method: string, path: string, body: unknown) => { status?: number; json: unknown }) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, path, body });
    const r = reply(method, path, body);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

async function cteno(argv: string[], server: ReturnType<typeof fakeServer>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { env: { CTENO_TOKEN: "t0k3n" }, out: (t) => out.push(t), err: (t) => err.push(t), fetch: server.fetch, cwd: "/nowhere" });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("cteno diff and cteno apply", () => {
  it("parses diff and the apply mode and target", () => {
    expect(parseInvocation(["diff", "ab12"], {}).command).toEqual({ name: "diff", id: "ab12" });
    expect(parseInvocation(["apply", "ab12", "--mode", "ff", "--target", "release"], {}).command).toEqual({ name: "apply", id: "ab12", mode: "ff", target: "release" });
    expect(() => parseInvocation(["apply", "ab12", "--mode", "rebase"], {})).toThrow(/--mode must be merge, ff or patch/);
    expect(() => parseInvocation(["apply", "ab12", "--mode", "patch", "--target", "main"], {})).toThrow(/--target does not apply to a patch/);
    expect(() => parseInvocation(["show", "ab12", "--mode", "ff"], {})).toThrow(/--mode does not apply to cteno show/);
  });

  it("prints the files and the patch of a task", async () => {
    const server = fakeServer(() => ({ json: { branch: "cteno/111", base: "a".repeat(40), live: true, files: ["M sum.js"], patch: "diff --git a/sum.js b/sum.js\n-a - b\n+a + b\n" } }));
    const r = await cteno(["diff", ID], server);
    expect(r.code).toBe(0);
    expect(server.seen[0]).toMatchObject({ method: "GET", path: `/api/tasks/${ID}/diff` });
    expect(r.out).toContain("1 file changed on cteno/111 against aaaaaaaaaaaa:");
    expect(r.out).toContain("+a + b");
  });

  it("sends the mode and target, and prints a patch as it is", async () => {
    const server = fakeServer((_m, _p, body) =>
      (body as { mode?: string }).mode === "patch"
        ? { json: { ...task, events: [], patch: "From abc\n+a + b\n" } }
        : { json: { ...task, events: [{ type: "applied", at, branch: "cteno/111", merged: true, mode: "ff", target: "release" }] } },
    );
    const ff = await cteno(["apply", ID, "--mode", "ff", "--target", "release"], server);
    expect(server.seen[0]!.body).toEqual({ mode: "ff", target: "release" });
    expect(ff.out).toContain("release on the server was fast-forwarded");
    const patch = await cteno(["apply", ID, "--mode", "patch"], server);
    expect(patch.out).toBe("From abc\n+a + b");
  });

  it("shows the conflict the server reports and exits 1", async () => {
    const server = fakeServer(() => ({ status: 409, json: { error: "The branch cteno/111 does not merge cleanly. Conflicts in: sum.js.", conflicts: ["sum.js"] } }));
    const r = await cteno(["apply", ID], server);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Conflicts in: sum.js.");
  });
});
