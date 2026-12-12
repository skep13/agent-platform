import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";
import { renderList } from "../src/render.js";

const ID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const at = "2026-12-11T10:00:00.000Z";

function fakeServer(reply: (method: string, path: string) => unknown) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(String(url)).pathname;
    seen.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(reply(method, path)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

async function annex(argv: string[], server: ReturnType<typeof fakeServer>) {
  const out: string[] = [];
  const code = await run(argv, { env: { ANNEX_TOKEN: "t0k3n" }, out: (t) => out.push(t), err: () => undefined, fetch: server.fetch, cwd: "/nowhere" });
  return { code, out: out.join("\n") };
}

describe("annex queue, cancel and --priority", () => {
  it("takes --priority on start and code only", () => {
    expect(parseInvocation(["start", "x", "--priority", "high"], {}).command).toMatchObject({ name: "start", priority: "high" });
    expect(parseInvocation(["code", "x", "--priority", "low"], {}).command).toMatchObject({ name: "code", priority: "low" });
    expect(() => parseInvocation(["start", "x", "--priority", "now"], {})).toThrow(/--priority must be low, normal, high/);
    expect(() => parseInvocation(["list", "--priority", "low"], {})).toThrow(/--priority does not apply to annex list/);
    expect(parseInvocation(["cancel", "ab12"], {}).command).toEqual({ name: "cancel", id: "ab12" });
  });

  it("sends the priority when starting a task", async () => {
    const server = fakeServer(() => ({ id: ID, prompt: "x", status: "queued", skill: null, createdAt: at, updatedAt: at, result: null, events: [] }));
    await annex(["start", "x", "--priority", "high"], server);
    expect(server.seen[0]).toMatchObject({ method: "POST", path: "/api/tasks", body: { prompt: "x", priority: "high" } });
  });

  it("shows the queue, and a waiting task's place in the list", async () => {
    const snapshot = { slots: [{ model: "home/coder", limit: 1, running: [OTHER] }], waiting: [{ id: ID, model: "home/coder", priority: "normal", position: 1, estimatedWaitSeconds: 150 }] };
    const r = await annex(["queue"], fakeServer(() => snapshot));
    expect(r.out).toBe("home/coder: 1 of 1 slots in use (99999999)\nWaiting:\n  #1 11111111 for home/coder, normal priority, about 3 min");
    const list = renderList([{ id: ID, prompt: "x", status: "queued", skill: null, createdAt: at, updatedAt: at, result: null, queue: { model: "home/coder", priority: "normal", position: 2, estimatedWaitSeconds: null } }]);
    expect(list).toContain("queued, #2 for home/coder, wait unknown");
  });

  it("cancels a waiting task", async () => {
    const server = fakeServer(() => ({ id: ID, prompt: "x", status: "stopped", skill: null, createdAt: at, updatedAt: at, result: null, events: [] }));
    const r = await annex(["cancel", ID], server);
    expect(server.seen.at(-1)).toMatchObject({ method: "POST", path: `/api/tasks/${ID}/cancel` });
    expect(r.out).toContain("Cancelled task 11111111 before it started");
  });
});
