import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Task } from "../src/types.js";
import { cli, settled, startCore, until, type Core } from "./harness.js";

let core: Core;
beforeAll(async () => {
  core = await startCore();
});
afterAll(async () => {
  await core.close();
});

async function finishedTask(prompt = "what is tea"): Promise<Task> {
  const id = core.store.create(prompt).id;
  await settled(core, id);
  return core.store.get(id)!;
}

const idLine = (text: string) => /Started task ([0-9a-f-]{36})/.exec(text)![1]!;

describe("start", () => {
  it("starts a task and prints its id", async () => {
    const r = await cli(["start", "write a haiku"], core.url);
    expect(r.code).toBe(0);
    const id = idLine(r.out);
    expect(core.store.get(id)!.prompt).toBe("write a haiku");
    await settled(core, id);
  });
  it("prints the task as JSON", async () => {
    const r = await cli(["start", "--json", "hello"], core.url);
    expect(r.code).toBe(0);
    const task = JSON.parse(r.out) as Task;
    expect(task.prompt).toBe("hello");
    expect(task.events[0]!.type).toBe("created");
    await settled(core, task.id);
  });
  it("follows the task with --watch and ends on the result and the approval hint", async () => {
    const r = await cli(["start", "--watch", "what is tea"], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Started task [0-9a-f-]{36}/);
    expect(r.out).toContain("Request received: what is tea");
    expect(r.out).toContain("Routed to answer: plain question (fake/tiny)");
    expect(r.out).toContain("Finished, waiting for your approval");
    expect(r.out).toMatch(/Result:\n {2}answer \d+/);
    expect(r.out).toMatch(/Waiting for your approval\. Run "tether approve [0-9a-f]{8}", or send a note with: tether message [0-9a-f]{8} "<note>"/);
  });
  it("does not run on a blank request", async () => {
    const before = core.store.list().length;
    const r = await cli(["start", "  "], core.url);
    expect(r.code).toBe(2);
    expect(core.store.list()).toHaveLength(before);
  });
});

describe("list", () => {
  it("shows the tasks with short ids, and as JSON", async () => {
    const task = await finishedTask("a very distinctive request");
    const text = await cli(["list"], core.url);
    expect(text.code).toBe(0);
    expect(text.out.split("\n")[0]).toMatch(/^ID +STATUS +SKILL +CREATED +REQUEST$/);
    expect(text.out).toMatch(new RegExp(`${task.id.slice(0, 8)} +awaiting_approval +answer .* a very distinctive request`));
    const json = JSON.parse((await cli(["list", "--json"], core.url)).out) as { tasks: { id: string; events?: unknown }[] };
    expect(json.tasks.some((t) => t.id === task.id)).toBe(true);
    expect(json.tasks[0]).not.toHaveProperty("events");
  });
  it("says so when there are no tasks", async () => {
    const empty = await startCore();
    try {
      expect((await cli(["list"], empty.url)).out).toBe("No tasks.");
    } finally {
      await empty.close();
    }
  });
});

describe("show", () => {
  it("prints the timeline and result for a full id and for a prefix", async () => {
    const task = await finishedTask();
    for (const given of [task.id, task.id.slice(0, 8), task.id.toUpperCase()]) {
      const r = await cli(["show", given], core.url);
      expect(r.code).toBe(0);
      expect(r.out).toContain(`Task ${task.id}`);
      expect(r.out).toContain("Status: awaiting_approval, skill: answer");
      expect(r.out).toContain("Worker fake/big");
      expect(r.out).toContain(`Result:\n  ${task.result}`);
    }
  });
  it("prints the task as JSON with its events", async () => {
    const task = await finishedTask();
    const shown = JSON.parse((await cli(["show", "--json", task.id], core.url)).out) as Task;
    expect(shown.id).toBe(task.id);
    expect(shown.events.length).toBe(task.events.length);
  });
  it("fails with 1 for an unknown id or prefix", async () => {
    const full = await cli(["show", "00000000-0000-0000-0000-000000000000"], core.url);
    expect(full.code).toBe(1);
    expect(full.err).toContain("answered 404: not found");
    const prefix = await cli(["show", "ffffffff"], core.url);
    expect(prefix.code).toBe(1);
    expect(prefix.err).toContain('No task id starts with "ffffffff"');
    const odd = await cli(["show", "../etc"], core.url);
    expect(odd.code).toBe(1);
    expect(odd.err).toContain("No task id starts with");
  });
  it("asks for more characters when a prefix matches several tasks", async () => {
    const answer = (id: string) => ({ id, prompt: "p", status: "done", skill: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "", result: null });
    const fetchTwo = (async () =>
      new Response(JSON.stringify({ tasks: [answer("abc00000-0000-0000-0000-000000000001"), answer("abc00000-0000-0000-0000-000000000002")] }))) as typeof fetch;
    const r = await cli(["show", "abc"], core.url, { fetch: fetchTwo });
    expect(r.code).toBe(1);
    expect(r.err).toContain('"abc" matches 2 tasks');
  });
});

describe("watch", () => {
  it("prints a settled task and returns at once", async () => {
    const task = await finishedTask();
    const r = await cli(["watch", task.id.slice(0, 8)], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Finished, waiting for your approval");
    expect(r.out).toContain(`Result:\n  ${task.result}`);
  });
  it("streams a running task live and ends when it settles", async () => {
    core.models.holdWorkers(true);
    const id = core.store.create("a slow one").id;
    await until(() => core.models.held.length === 1);
    const lines: string[] = [];
    const watching = cli(["watch", id], core.url, { out: (t) => lines.push(t) });
    await until(() => lines.some((l) => l.includes("Worker fake/big")));
    expect(lines.join("\n")).not.toContain("Finished");
    core.models.holdWorkers(false);
    core.models.held.splice(0).forEach((h) => h.reply("the slow answer"));
    const r = await watching;
    expect(r.code).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("Draft 1 from fake/big");
    expect(text).toContain("the slow answer");
    expect(text).toContain("Finished, waiting for your approval");
    expect(text.indexOf("Worker fake/big")).toBeLessThan(text.indexOf("Finished"));
  });
  it("shows sub-tasks nested under the task", async () => {
    core.models.splitting(true);
    let id: string;
    try {
      id = core.store.create("explain tea").id;
      await settled(core, id);
    } finally {
      core.models.splitting(false);
    }
    const r = await cli(["watch", id], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Split into 2 sub-tasks: Two parts");
    expect(r.out).toContain("intro: Write the introduction");
    expect(r.out).toMatch(/\[intro\] Worker fake\/\w+/);
    expect(r.out).toMatch(/\[history\] Finished\n/);
    expect(r.out).toContain("Combining 2 results by");
    expect(r.out).toContain("Result:\n  combined answer");
  });
  it("prints one JSON event per line with --json", async () => {
    const task = await finishedTask();
    const r = await cli(["watch", "--json", task.id], core.url);
    expect(r.code).toBe(0);
    const events = r.out.split("\n").map((l) => JSON.parse(l) as { type: string });
    expect(events.map((e) => e.type)).toEqual(task.events.map((e) => e.type));
  });
});

describe("approve", () => {
  it("approves once, then refuses with 1 and the server's reason", async () => {
    const task = await finishedTask();
    const ok = await cli(["approve", task.id.slice(0, 8)], core.url);
    expect(ok.code).toBe(0);
    expect(ok.out).toBe(`Approved task ${task.id.slice(0, 8)}`);
    expect(core.store.get(task.id)!.status).toBe("approved");
    const again = await cli(["approve", task.id], core.url);
    expect(again.code).toBe(1);
    expect(again.err).toContain("answered 409: Cannot approve a task that is approved");
  });
  it("prints the task with --json", async () => {
    const task = await finishedTask();
    const approved = JSON.parse((await cli(["approve", "--json", task.id], core.url)).out) as Task;
    expect(approved.status).toBe("approved");
  });
});

describe("message", () => {
  it("asks for a revision, and the revised answer waits for approval", async () => {
    const task = await finishedTask();
    const r = await cli(["message", task.id.slice(0, 8), "make it shorter"], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Sent your note to task ${task.id.slice(0, 8)}`);
    await settled(core, task.id);
    const after = core.store.get(task.id)!;
    expect(after.status).toBe("awaiting_approval");
    expect(after.result).toMatch(/^revised answer/);
    expect(after.events.find((e) => e.type === "message")).toMatchObject({ note: "make it shorter" });
    const shown = await cli(["show", task.id], core.url);
    expect(shown.out).toContain("You asked for changes: make it shorter");
  });
  it("refuses a task that is not waiting for approval, with 1", async () => {
    const task = await finishedTask();
    core.store.approve(task.id);
    const r = await cli(["message", task.id, "too late"], core.url);
    expect(r.code).toBe(1);
    expect(r.err).toContain("answered 409: Cannot send a message to a task that is approved");
  });
  it("prints the task with --json", async () => {
    const task = await finishedTask();
    const r = await cli(["message", "--json", task.id, "again"], core.url);
    expect((JSON.parse(r.out) as Task).events.some((e) => e.type === "message")).toBe(true);
    await settled(core, task.id);
  });
});

describe("stop", () => {
  it("stops one running task and refuses to stop it twice", async () => {
    core.models.holdWorkers(true);
    const id = core.store.create("long").id;
    await until(() => core.models.held.length > 0);
    const r = await cli(["stop", id.slice(0, 8)], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`Stopped task ${id.slice(0, 8)}`);
    expect(core.store.get(id)!.status).toBe("stopped");
    const again = await cli(["stop", id], core.url);
    expect(again.code).toBe(1);
    expect(again.err).toContain("answered 409: Cannot stop a task that is stopped");
    core.models.holdWorkers(false);
    core.models.held.splice(0).forEach((h) => h.reply("late"));
  });
  it("says only the revision was stopped, and the earlier answer can still be approved", async () => {
    const id = (await finishedTask("tea")).id;
    core.models.holdWorkers(true);
    core.store.message(id, "again");
    await until(() => core.models.held.length > 0);
    const r = await cli(["stop", id.slice(0, 8)], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`Stopped the revision of task ${id.slice(0, 8)}. Its earlier answer still waits for your approval.`);
    expect(core.store.get(id)!.status).toBe("awaiting_approval");
    core.models.holdWorkers(false);
    core.models.held.splice(0).forEach((h) => h.reply("late"));
    expect((await cli(["approve", id.slice(0, 8)], core.url)).code).toBe(0);
  });
  it("names a revision that stop --all only cancelled", async () => {
    const revised = (await finishedTask("tea")).id;
    core.models.holdWorkers(true);
    core.store.message(revised, "again");
    const plain = core.store.create("one").id;
    await until(() => core.models.held.length >= 2);
    const r = await cli(["stop", "--all"], core.url);
    expect(r.out).toBe(`Stopped 2 tasks: ${plain.slice(0, 8)}, ${revised.slice(0, 8)} (revision only, earlier answer kept)`);
    core.models.holdWorkers(false);
    core.models.held.splice(0).forEach((h) => h.reply("late"));
  });
  it("stops everything with --all, and says when nothing was running", async () => {
    core.models.holdWorkers(true);
    const ids = [core.store.create("one").id, core.store.create("two").id];
    await until(() => core.models.held.length >= 2);
    const r = await cli(["stop", "--all"], core.url);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Stopped 2 tasks: /);
    expect(ids.map((id) => core.store.get(id)!.status)).toEqual(["stopped", "stopped"]);
    const none = await cli(["stop", "--all"], core.url);
    expect(none.code).toBe(0);
    expect(none.out).toBe("No tasks were running.");
    const json = JSON.parse((await cli(["stop", "--all", "--json"], core.url)).out) as { stopped: unknown[] };
    expect(json.stopped).toEqual([]);
    core.models.holdWorkers(false);
    core.models.held.splice(0).forEach((h) => h.reply("late"));
  });
});

async function serveOnce(status: number, body: string): Promise<{ server: Server; url: string }> {
  const server = createServer((_, res) => {
    res.statusCode = status;
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe("failures", () => {
  async function deadAddress(): Promise<string> {
    const gone = await startCore();
    const url = gone.url;
    await gone.close();
    return url;
  }

  it("says the server is down for every command, with exit code 1 and one connection attempt each", async () => {
    const id = "00000000-0000-0000-0000-000000000000";
    const commands = [["start", "x"], ["start", "--watch", "x"], ["list"], ["show", id], ["watch", id], ["approve", id], ["message", id, "n"], ["stop", id], ["stop", "--all"]];
    for (const args of commands) {
      const attempts: string[] = [];
      const refused = (async (input: string | URL | Request) => {
        attempts.push(String(input));
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
      }) as typeof fetch;
      const r = await cli(args, "http://127.0.0.1:4400", { fetch: refused });
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err, args.join(" ")).toContain("Cannot reach the server at http://127.0.0.1:4400");
      expect(r.err).toContain("ECONNREFUSED");
      expect(r.out).toBe("");
      expect(attempts, args.join(" ")).toHaveLength(1);
    }
  });
  it("says the server is down when the port really refuses", async () => {
    const url = await deadAddress();
    const r = await cli(["list"], url);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Cannot reach the server at ${url}`);
    expect(r.err).toContain("ECONNREFUSED");
    expect(r.out).toBe("");
  }, 60_000);
  it("tells a short id from a dead server the same way", async () => {
    const refused = (async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) });
    }) as typeof fetch;
    const r = await cli(["show", "abc"], "http://127.0.0.1:4400", { fetch: refused });
    expect(r.code).toBe(1);
    expect(r.err).toContain("Cannot reach the server");
  });
  it("reports the server's refusal, including a host it does not know", async () => {
    const refusing = (async () =>
      new Response(JSON.stringify({ error: "unknown host agents.test: add it to server.allowedHosts in config.yaml" }), { status: 403 })) as typeof fetch;
    const r = await cli(["list"], "http://agents.test", { fetch: refusing });
    expect(r.code).toBe(1);
    expect(r.err).toBe('tether: The server at http://agents.test answered 403: unknown host agents.test: add it to server.allowedHosts in config.yaml');
  });
  it("reports a server that is not Tether", async () => {
    const html = await serveOnce(200, "<html>hello</html>");
    const broken = await serveOnce(500, "boom");
    try {
      const notTether = await cli(["list"], html.url);
      expect(notTether.code).toBe(1);
      expect(notTether.err).toContain("did not answer like an Tether server");
      const failing = await cli(["list"], broken.url);
      expect(failing.code).toBe(1);
      expect(failing.err).toContain("answered 500: HTTP 500");
    } finally {
      html.server.close();
      broken.server.close();
    }
  });
  it("reports a watch whose stream ends early", async () => {
    const task = { id: "11111111-1111-1111-1111-111111111111", prompt: "p", status: "running", skill: null, createdAt: "", updatedAt: "", result: null, events: [] };
    const fetchEnding = (async (input: string | URL | Request) =>
      String(input).endsWith("/api/events")
        ? new Response("event: ping\ndata: \n\n", { headers: { "content-type": "text/event-stream" } })
        : new Response(JSON.stringify(task))) as typeof fetch;
    const r = await cli(["watch", task.id], core.url, { fetch: fetchEnding, reconnectDelayMs: 0 });
    expect(r.code).toBe(1);
    expect(r.err).toContain("closed the event stream before the task settled");
  });
});

describe("usage and help", () => {
  it("exits 2 with a hint, and does not touch the server", async () => {
    const r = await cli(["start"], core.url);
    expect(r.code).toBe(2);
    expect(r.err).toContain("tether start takes <request>");
    expect(r.err).toContain('Run "tether --help"');
    expect(r.out).toBe("");
    expect((await cli(["bogus"], core.url)).code).toBe(2);
    expect((await cli(["list", "--server", "ftp://x"], null)).code).toBe(2);
  });
  it("prints the help to stdout with exit 0", async () => {
    const r = await cli(["--help"], null);
    expect(r.code).toBe(0);
    expect(r.out).toContain('message <id> "<note>"');
    expect(r.out).toContain("Exit codes: 0 success, 1 the request failed, 2 wrong usage.");
  });
  it("reads the server from TETHER_SERVER", async () => {
    const r = await cli(["list"], null, { env: { TETHER_SERVER: core.url } });
    expect(r.code).toBe(0);
  });
});
