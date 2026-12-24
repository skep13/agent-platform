import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { codeSession } from "../src/cli.js";
import type { Client } from "../src/client.js";
import type { Task, TaskEvent } from "../src/types.js";

const at = "2026-12-09T10:00:00.000Z";
const base = { id: "11111111-2222-3333-4444-555555555555", prompt: "fix sum", skill: "code", createdAt: at, updatedAt: at, result: null };

function fakeClient(opts: { diffFiles?: string[] } = {}) {
  const calls: string[] = [];
  const approval: TaskEvent = { type: "approval", at, id: "ab12", command: "uname -s", reason: "not on the allowed list" };
  const diff: TaskEvent = { type: "diff", at, files: opts.diffFiles ?? ["M sum.js"], patch: "-a - b\n+a + b" };
  let taskCalls = 0;
  const task = async (): Promise<Task> => {
    taskCalls++;
    // The first look is mid-run with a question waiting; later looks find the finished work.
    return taskCalls === 1
      ? { ...base, status: "running", events: [{ type: "created", at, prompt: "fix sum" }, approval] }
      : { ...base, status: "awaiting_approval", result: "Fixed sum.\n\nFiles changed:\n```diff\n-a\n```", events: [approval, diff] };
  };
  const client = {
    server: "http://mac:4400",
    start: async (prompt: string, o: unknown) => {
      calls.push(`start ${JSON.stringify(o)}`);
      return { ...base, status: "queued", events: [] };
    },
    task,
    openEvents: async () =>
      (async function* () {
        yield { taskId: base.id, event: { type: "done", at, result: "x" } as TaskEvent };
      })(),
    answerApproval: async (_id: string, aid: string, d: string) => void calls.push(`answer ${aid} ${d}`),
    apply: async () => (calls.push("apply"), { ...base, status: "approved", events: [{ type: "applied", at, branch: "annex/x", merged: true } as TaskEvent] }),
    reject: async () => void calls.push("reject"),
    message: async (_id: string, note: string) => void calls.push(`message ${note}`),
    stop: async () => void calls.push("stop"),
  };
  return { client: client as unknown as Client, calls };
}

const run = async (answers: string[], fake = fakeClient(), withAsk = true) => {
  const out: string[] = [];
  const asked: string[] = [];
  await codeSession(fake.client, "fix sum", { repo: "api" }, (t) => out.push(t), withAsk ? { ask: async (q) => (asked.push(q), answers.shift() ?? "k") } : {}, { reconnectDelayMs: 0 });
  return { out: out.join("\n"), asked, calls: fake.calls };
};

describe("annex code", () => {
  it("parses the command, its repo option and the new commands", () => {
    const code = parseInvocation(["code", "--repo", "api", "fix it"], {});
    expect(code.command).toEqual({ name: "code", request: "fix it", repo: "api" });
    expect(parseInvocation(["repos"], {}).command).toEqual({ name: "repos" });
    expect(parseInvocation(["apply", "ab12"], {}).command).toEqual({ name: "apply", id: "ab12" });
    expect(parseInvocation(["reject", "ab12"], {}).command).toEqual({ name: "reject", id: "ab12" });
    expect(() => parseInvocation(["list", "--repo", "x"], {})).toThrow(/does not apply/);
  });

  it("starts an interactive coding task, relays the approval question, then applies", async () => {
    const r = await run(["y", "a"]);
    expect(r.calls[0]).toBe('start {"repo":"api","skill":"code","interactive":true,"review":false}');
    expect(r.asked[0]).toContain('Run "uname -s"?');
    expect(r.calls).toContain("answer ab12 once");
    expect(r.out).toContain("Needs your approval: uname -s");
    expect(r.out).toContain("+a + b"); // the patch is shown
    expect(r.calls.at(-1)).toBe("apply");
    expect(r.out).toContain("Applied.");
  });

  it("fails when the task failed, so a script can tell, and not when the owner stopped it", async () => {
    const ends = (status: Task["status"]) => {
      const { client } = fakeClient();
      client.task = async () => ({ ...base, status, events: [] }) as Task;
      return codeSession(client, "fix sum", {}, () => undefined, {}, { reconnectDelayMs: 0 });
    };
    await expect(ends("failed")).rejects.toThrow("Task 11111111 failed.");
    await expect(ends("stopped")).resolves.toBeUndefined();
  });

  it("sends 'always' and 'no' as such", async () => {
    expect((await run(["a", "x"])).calls).toEqual(expect.arrayContaining(["answer ab12 always", "reject"]));
    expect((await run(["n", "k"])).calls).toContain("answer ab12 deny");
  });

  it("answers nothing when a question is given up on, as with Ctrl-C, and leaves the task waiting", async () => {
    const fake = fakeClient();
    const out: string[] = [];
    const ask = async (question: string) => {
      if (question.includes("Run ")) throw new Error("aborted");
      return "k";
    };
    await codeSession(fake.client, "fix sum", {}, (t) => out.push(t), { ask }, { reconnectDelayMs: 0 });
    expect(fake.calls.filter((call) => call.startsWith("answer"))).toEqual([]);
    expect(out.join("\n")).toContain("No answer given here. The task waits; answer it in the app.");
  });

  it("sends a revision note and keeps watching", async () => {
    const fake = fakeClient();
    const r = await run(["y", "r use tabs", "k"], fake);
    expect(r.calls).toContain("message use tabs");
    expect(r.out).toContain("Kept.");
  });

  it("with no one to ask, starts non-interactive and prints the commands to finish", async () => {
    const r = await run([], fakeClient(), false);
    expect(r.calls[0]).toContain('"interactive":false');
    expect(r.out).toContain("commands outside the allowed list are refused");
    expect(r.out).toContain("network or publishes waits up to 10 minutes for an answer on the web page or by phone");
    expect(r.out).toContain('annex apply 11111111');
    expect(r.calls).not.toContain("apply");
  });

  it("says so when nothing changed", async () => {
    const r = await run(["y", "x"], fakeClient({ diffFiles: [] }));
    expect(r.out).toContain("No files were changed.");
  });
});
