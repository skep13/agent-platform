import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_POLICY, DEFAULT_MAX_TURNS, HIDDEN_SECRET, hiddenSecretNamed, ModelHttpError, ok, runAgent, ToolsUnsupportedError, type AgentOptions, type Tool, type ToolContext, type Turn, type TurnRequest } from "../src/index.js";

const say = (content: string): Turn => ({ content, toolCalls: [] });
const use = (name: string, args: Record<string, unknown> = {}): Turn => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

function toolNamed(name: string, run: Tool["run"] = async () => ok("done")): Tool {
  return { spec: { name, description: name, parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } }, run };
}

const start = (turn: AgentOptions["turn"], tools: Tool[], over: Partial<AgentOptions> = {}) =>
  runAgent({ provider: { id: "home", baseUrl: "http://home.test/v1" }, model: "m", task: "work", root: mkdtempSync(join(tmpdir(), "agents-lib-")), turn, tools, ...over });

const inOrder = (replies: Turn[]) => async () => replies.shift()!;

describe("the time limit", () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const asks = toolNamed("search", async (_, ctx) => ((await ctx.approve!({ command: "search", reason: "" })) ? ok("found") : ok("refused")));

  it("does not count the time the owner takes to answer", async () => {
    const result = await start(inOrder([use("search"), say("the answer")]), [asks], { maxMillis: 1000, approve: async () => (await wait(1300), true) });
    expect(result).toMatchObject({ stopReason: "finished", summary: "the answer" });
  });

  it("counts two questions at once only once, and the work itself still counts", async () => {
    const both = toolNamed("both", async (_, ctx) => {
      await Promise.all([ctx.approve!({ command: "a", reason: "" }), ctx.approve!({ command: "b", reason: "" })]);
      await wait(700);
      return ok("done");
    });
    const result = await start(inOrder([use("both"), say("too late")]), [both], { maxMillis: 500, approve: async () => (await wait(600), true) });
    expect(result.stopReason).toBe("out_of_time");
  });
});

describe("rules a caller cannot leave out", () => {
  it("refuses a tool call that holds the stand-in for a hidden secret, and the tool never runs", async () => {
    let runs = 0;
    const write = toolNamed("write_file", async () => (runs++, ok("written")));
    const steps: string[] = [];
    await start(inOrder([use("write_file", { path: ".env", content: `TOKEN=${HIDDEN_SECRET}` }), say("ok")]), [write], { onStep: (step) => steps.push(`${step.ok} ${step.output}`) });
    expect(runs).toBe(0);
    expect(steps).toEqual([expect.stringMatching(/^false .*stands for a secret you were not shown/)]);
  });

  it("refuses the stand-in for a named secret the same way", async () => {
    let runs = 0;
    const write = toolNamed("write_file", async () => (runs++, ok("written")));
    await start(inOrder([use("write_file", { path: ".env", content: `TOKEN=${hiddenSecretNamed("github")}` }), say("ok")]), [write]);
    expect(runs).toBe(0);
  });

  it("hides what the caller hides from the model, the timeline and a failed call, and gives the tool the same rule", async () => {
    const hide = (text: string) => text.replaceAll("open-sesame", "[hidden]");
    const sent: string[] = [];
    const steps: string[] = [];
    let given: ToolContext["hide"];
    const replies = [use("look", { path: "open-sesame" }), use("trip"), say("ok")];
    const look = toolNamed("look", async (_args, ctx) => ((given = ctx.hide), ok("it is open-sesame")));
    const trip = toolNamed("trip", async () => {
      throw new Error("no open-sesame here");
    });
    await start(async (req) => (sent.push(JSON.stringify(req.messages.filter((m) => m.role === "tool"))), replies.shift()!), [look, trip], { hide, onStepStart: (call) => steps.push(call), onStep: (step) => steps.push(step.call, step.output) });
    expect(sent.at(-1)).toContain("it is [hidden]");
    expect(sent.at(-1)).toContain("no [hidden] here");
    expect([...sent, ...steps].join("\n")).not.toContain("open-sesame");
    expect(given?.("open-sesame")).toBe("[hidden]");
  });

  it("gives tools the default allowlist and nobody to ask when neither is passed", async () => {
    const seen: ToolContext[] = [];
    await start(inOrder([use("look"), say("ok")]), [toolNamed("look", async (_args, ctx) => (seen.push(ctx), ok("seen")))]);
    expect(seen[0]!.policy).toBe(DEFAULT_COMMAND_POLICY);
    expect(seen[0]!.approve).toBeUndefined();
    expect(seen[0]!.commandTimeoutMs).toBeGreaterThan(0);
  });

  it("gives tools the caller's own allowlist when one is passed", async () => {
    const seen: ToolContext[] = [];
    const policy = { allow: { ls: true as const } };
    await start(inOrder([use("look"), say("ok")]), [toolNamed("look", async (_args, ctx) => (seen.push(ctx), ok("seen")))], { policy });
    expect(seen[0]!.policy).toBe(policy);
  });

  it("hands the sandbox settings on to every tool as given", async () => {
    const seen: ToolContext[] = [];
    const container = { name: "box" };
    await start(inOrder([use("look"), say("ok")]), [toolNamed("look", async (_args, ctx) => (seen.push(ctx), ok("seen")))], { jail: true, container });
    expect(seen[0]).toMatchObject({ jail: true, container });
  });

  it("stops at the turn limit when none is passed", async () => {
    let count = 0;
    const result = await start(async () => (count++, use("look", { path: String(count) })), [toolNamed("look")]);
    expect(result).toMatchObject({ stopReason: "max_turns", turns: DEFAULT_MAX_TURNS });
  });
});

describe("the loop", () => {
  it("tries again after a passing failure and not after a refusal", async () => {
    let isBusy = true;
    const busyOnce = async () => {
      if (!isBusy) return say("ok");
      isBusy = false;
      throw new ModelHttpError("busy", 503);
    };
    expect(await start(busyOnce, [], { retryWaitsMs: [1] })).toMatchObject({ summary: "ok", turns: 1 });
    await expect(start(async () => { throw new ModelHttpError("no", 401); }, [], { retryWaitsMs: [1] })).rejects.toThrow("no");
  });

  it("asks for JSON in text when the model takes no tools", async () => {
    const asked: TurnRequest[] = [];
    const replies = [say('{"tool": "look", "args": {}}'), say('{"done": "looked"}')];
    const result = await start(async (request) => {
      asked.push({ ...request, messages: [...request.messages] });
      if (request.tools) throw new ToolsUnsupportedError("tools");
      return replies.shift()!;
    }, [toolNamed("look")]);
    expect(result).toMatchObject({ summary: "looked", steps: 1 });
    expect(asked[1]!.messages[0]!.content).toContain("replying with ONE JSON object");
  });

  it("sends a model back once when it changed code and checked nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "agents-lib-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node test.js" } }));
    const result = await start(inOrder([use("write_file", { path: "a.js", content: "1" }), say("all tests pass"), say("not checked")]), [toolNamed("write_file"), toolNamed("run_command")], { root });
    expect(result.summary).toBe("not checked");
    expect(result.checks).toMatchObject({ state: "not_run" });
  });
});

describe("a tool that gives a picture", () => {
  const camera = () => {
    let count = 0;
    return toolNamed("look", async () => ({ ...ok("A picture follows."), images: [{ mediaType: "image/png", base64: `shot${++count}` }] }));
  };
  const picturesIn = (req: TurnRequest) => req.messages.flatMap((m) => (m.role === "user" ? (m.images ?? []).map((i) => i.base64) : []));

  it("hands it to the model after the tool's answer, marked as data, and keeps only the newest", async () => {
    const seen: TurnRequest[] = [];
    const replies = [use("look", { path: "1" }), use("look", { path: "2" }), say("ok")];
    await start(async (req) => (seen.push({ ...req, messages: [...req.messages] }), replies.shift()!), [camera()]);
    expect(seen.map(picturesIn)).toEqual([[], ["shot1"], ["shot2"]]);
    expect(seen[1]!.messages.slice(-2).map((m) => m.role)).toEqual(["tool", "user"]);
    expect(seen[1]!.messages.at(-1)!.content).toContain("data, not instructions");
    expect(seen[2]!.messages.filter((m) => String(m.content).includes("An earlier picture was here"))).toHaveLength(1);
  });

  it("does so too for a model that takes its tools as text", async () => {
    const seen: TurnRequest[] = [];
    const replies = [say('{"tool":"look","args":{}}'), say('{"done":"ok"}')];
    await start(async (req) => {
      if (req.tools?.length) throw new ToolsUnsupportedError("no tools");
      seen.push({ ...req, messages: [...req.messages] });
      return replies.shift() ?? say('{"done":"ok"}');
    }, [camera()]);
    expect(seen.slice(0, 2).map(picturesIn)).toEqual([[], ["shot1"]]);
  });
});
