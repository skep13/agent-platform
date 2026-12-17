import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";

const PLAN = { models: ["p/m", "p/n"], skills: ["answer"], requests: 12 };

it("parses eval selection and validates options", () => {
  expect(parseInvocation(["eval", "p/m", "--skill", "ops"], {}).command).toEqual({ name: "eval", models: ["p/m"], skill: "ops", yes: false });
  expect(parseInvocation(["eval", "p/m", "p/n", "--yes"], {}).command).toEqual({ name: "eval", models: ["p/m", "p/n"], yes: true });
  expect(parseInvocation(["eval", "--all", "--max", "12"], {}).command).toEqual({ name: "eval", all: true, max: 12, yes: false });
  expect(() => parseInvocation(["eval"], {})).toThrow(/model ids or --all/);
  expect(() => parseInvocation(["eval", "p/m", "--all"], {})).toThrow(/not both/);
  expect(() => parseInvocation(["eval", "p/m", "--max", "3"], {})).toThrow(/--max applies only with --all/);
  expect(() => parseInvocation(["eval", "--all", "--max", "0"], {})).toThrow(/--max/);
  expect(() => parseInvocation(["eval", "--all", "--max", "2.5"], {})).toThrow(/--max/);
  expect(() => parseInvocation(["eval", "--all", "--skill", "unknown"], {})).toThrow(/skill/);
  expect(() => parseInvocation(["list", "--skill", "code"], {})).toThrow(/does not apply/);
  expect(() => parseInvocation(["list", "--yes"], {})).toThrow(/does not apply/);
});

describe("eval command", () => {
  it("prints the plan, starts after --yes, follows progress, and prints the results table", async () => {
    const calls: { path: string; body: unknown }[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      calls.push({ path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      if (path === "/api/evals") {
        const body = JSON.parse(String(init?.body)) as { dryRun?: boolean };
        if (body.dryRun) return Response.json(PLAN);
        return Response.json({ id: "run", status: "running", completed: 0, total: 12 });
      }
      return Response.json({ id: "run", version: "v1", status: "completed", completed: 12, total: 12, results: [{ model: "p/m", skill: "answer", score: 1, passed: 6, total: 6, errors: 0, errored: false, timeMs: 42 }, { model: "p/n", skill: "answer", score: 0, passed: 0, total: 6, errors: 6, errored: true, timeMs: 7 }] });
    };
    const status = await run(["eval", "p/m", "p/n", "--skill", "answer", "--yes"], { env: {}, out: (s) => output.push(s), err: (s) => errors.push(s), fetch: fetchFn, readTextFile: () => undefined });
    expect(status).toBe(0);
    expect(errors).toEqual([]);
    expect(calls).toEqual([
      { path: "/api/evals", body: { models: ["p/m", "p/n"], skill: "answer", dryRun: true } },
      { path: "/api/evals", body: { models: ["p/m", "p/n"], skill: "answer" } },
      { path: "/api/evals/run", body: undefined },
    ]);
    const text = output.join("\n");
    expect(text).toContain("2 models, 12 requests");
    expect(text.indexOf("p/n")).toBeLessThan(text.indexOf("0/12"));
    expect(text).toContain("p/m  answer  1.000  6/6  0  42");
    expect(text).toContain("p/n  answer  errored  0/6  6  7");
  });
  it("asks before starting and starts nothing when the answer is no", async () => {
    const paths: string[] = [];
    const questions: string[] = [];
    const output: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      paths.push(new URL(String(input)).pathname);
      return Response.json(PLAN);
    };
    const ask = async (question: string) => {
      questions.push(question);
      return "n";
    };
    const status = await run(["eval", "--all"], { env: {}, out: (s) => output.push(s), err: () => undefined, fetch: fetchFn, readTextFile: () => undefined, ask });
    expect(status).toBe(0);
    expect(paths).toEqual(["/api/evals"]);
    expect(questions[0]).toMatch(/\[y\/N\]/);
    expect(output.join("\n")).toContain("Nothing started");
  });
  it("refuses to start without a terminal to ask and without --yes", async () => {
    const paths: string[] = [];
    const errors: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      paths.push(new URL(String(input)).pathname);
      return Response.json(PLAN);
    };
    expect(await run(["eval", "--all"], { env: {}, out: () => undefined, err: (s) => errors.push(s), fetch: fetchFn, readTextFile: () => undefined })).toBe(1);
    expect(paths).toEqual(["/api/evals"]);
    expect(errors.join(" ")).toContain("--yes");
  });
  it("sends stop when interrupted and reports stopped", async () => {
    const abort = new AbortController();
    const paths: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/api/evals" && (JSON.parse(String(init?.body)) as { dryRun?: boolean }).dryRun) return Response.json(PLAN);
      if (path === "/api/evals") {
        abort.abort();
        return Response.json({ id: "run", status: "running", completed: 0, total: 6 });
      }
      return Response.json({ id: "run", status: "stopped", completed: 0, total: 6, results: [] });
    };
    const errors: string[] = [];
    expect(await run(["eval", "--all", "--yes"], { env: {}, out: () => undefined, err: (s) => errors.push(s), fetch: fetchFn, signal: abort.signal, readTextFile: () => undefined })).toBe(1);
    expect(paths).toContain("/api/evals/run/stop");
    expect(errors.join(" ")).toContain("stopped");
  });
  it("prints the plan and the results as JSON", async () => {
    const output: string[] = [];
    const fetchFn: typeof fetch = async (_input, init) => (JSON.parse(String(init?.body ?? "{}")) as { dryRun?: boolean }).dryRun ? Response.json(PLAN) : Response.json({ id: "run", status: "completed", results: [] });
    expect(await run(["eval", "--all", "--yes", "--json"], { env: {}, out: (s) => output.push(s), err: () => undefined, fetch: fetchFn, readTextFile: () => undefined })).toBe(0);
    expect(JSON.parse(output[0]!)).toEqual({ plan: PLAN });
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ id: "run", status: "completed" });
  });
});
