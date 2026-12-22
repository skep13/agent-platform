import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}

const file = resolve(import.meta.dirname, "../../../.github/workflows/desktop-release.yml");
const workflow = parse(readFileSync(file, "utf8")) as { on: Record<string, unknown>; jobs: Record<string, { steps: Step[]; strategy?: { matrix: { include: Record<string, string>[] } } }> };
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);

describe("the macOS release workflow, which holds the signing secrets", () => {
  it("runs only by hand or for a release tag, never for a pull request", () => {
    expect(workflow.on).toEqual({ workflow_dispatch: null, push: { tags: ["oriel-v*"] } });
  });

  it("uses every action at a fixed commit", () => {
    const used = steps.flatMap((step) => step.uses ?? []);
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
  });

  it("gives the secrets to one step, which does not pass them on", () => {
    const holders = steps.filter((step) => JSON.stringify(step).includes("secrets."));
    expect(holders.map((step) => step.name)).toEqual(["Build, sign and notarise"]);
    for (const line of holders[0]!.run!.split("\n").filter((l) => l.includes("GITHUB_ENV"))) expect(line).not.toMatch(/CERTIFICATE|IDENTITY|API_KEY|API_ISSUER/);
  });

  it("puts no expression inside a script", () => {
    for (const step of steps) expect(step.run ?? "").not.toContain("${{");
  });

  it("puts a Node.js of one fixed version and checksum in the app", () => {
    for (const target of workflow.jobs.build!.strategy!.matrix.include) expect(target.node_sha256).toMatch(/^[0-9a-f]{64}$/);
    const fetched = steps.find((step) => step.run?.includes("ORIEL_NODE="))?.run ?? "";
    expect(fetched).toContain("shasum -a 256 -c");
  });
});
