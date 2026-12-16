import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { run } from "../src/cli.js";

it("parses eval selection and validates options", () => {
  expect(parseInvocation(["eval"], {}).command).toEqual({ name: "eval" });
  expect(parseInvocation(["eval", "p/m", "--skill", "ops"], {}).command).toEqual({ name: "eval", model: "p/m", skill: "ops" });
  expect(() => parseInvocation(["eval", "--skill", "unknown"], {})).toThrow(/skill/);
  expect(() => parseInvocation(["list", "--skill", "code"], {})).toThrow(/does not apply/);
  expect(() => parseInvocation(["eval", "a", "b"], {})).toThrow(/Usage/);
});

describe("eval command", () => {
  it("starts, follows progress, and prints the results table", async () => {
    const paths: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/api/evals") {
        expect(JSON.parse(String(init?.body))).toEqual({ model: "p/m", skill: "answer" });
        return Response.json({ id: "run", status: "running", completed: 0, total: 6 });
      }
      return Response.json({ id: "run", version: "v1", status: "completed", completed: 6, total: 6, results: [{ model: "p/m", skill: "answer", score: 1, passed: 6, total: 6, timeMs: 42 }] });
    };
    const status = await run(["eval", "p/m", "--skill", "answer"], { env: {}, out: (s) => output.push(s), err: (s) => errors.push(s), fetch: fetchFn, readTextFile: () => undefined });
    expect(status).toBe(0);
    expect(errors).toEqual([]);
    expect(paths).toEqual(["/api/evals", "/api/evals/run"]);
    expect(output.join("\n")).toContain("0/6");
    expect(output.join("\n")).toContain("p/m  answer  1.000  6/6  42");
  });
  it("sends stop when interrupted and reports stopped", async () => {
    const abort = new AbortController();
    const paths: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/api/evals") {
        abort.abort();
        return Response.json({ id: "run", status: "running", completed: 0, total: 6 });
      }
      return Response.json({ id: "run", status: "stopped", completed: 0, total: 6, results: [] });
    };
    const errors: string[] = [];
    expect(await run(["eval"], { env: {}, out: () => undefined, err: (s) => errors.push(s), fetch: fetchFn, signal: abort.signal, readTextFile: () => undefined })).toBe(1);
    expect(paths).toContain("/api/evals/run/stop");
    expect(errors.join(" ")).toContain("stopped");
  });
  it("prints JSON results", async () => {
    const output: string[] = [];
    expect(await run(["eval", "--json"], { env: {}, out: (s) => output.push(s), err: () => undefined, fetch: async () => Response.json({ id: "run", status: "completed", results: [] }), readTextFile: () => undefined })).toBe(0);
    expect(JSON.parse(output[0]!)).toMatchObject({ id: "run", status: "completed" });
  });
});
