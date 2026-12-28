import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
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
const signing = steps.find((step) => JSON.stringify(step).includes("secrets."))!;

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
    expect(holders.map((step) => step.name)).toEqual(["Sign, notarise and bundle"]);
    for (const line of holders[0]!.run!.split("\n").filter((l) => l.includes("GITHUB_ENV"))) expect(line).not.toMatch(/CERTIFICATE|IDENTITY|API_KEY|API_ISSUER/);
  });

  it("compiles before the secrets are there: the step that signs only bundles", () => {
    const scripts = (JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../apps/desktop/package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    const ran = [...signing.run!.matchAll(/npm -w \S+ run (\S+)/g)].map((m) => m[1]!);
    expect(ran).toEqual(["build:release:bundle"]);
    expect(scripts["build:release:bundle"]).toMatch(/^tauri bundle /);
    expect(steps.findIndex((step) => step.run?.includes("build:release:app"))).toBeLessThan(steps.indexOf(signing));
  });

  it.skipIf(process.platform === "win32")("removes the notarisation key when the step ends, also when signing fails", () => {
    for (const result of [0, 7]) {
      const dir = mkdtempSync(join(tmpdir(), "annex-release-"));
      writeFileSync(join(dir, "npm"), `#!/bin/sh\nls -l "$APPLE_API_KEY_PATH" | cut -c1-10 > "${join(dir, "seen")}"\ncat "$APPLE_API_KEY_PATH" >> "${join(dir, "seen")}"\nexit ${result}\n`);
      chmodSync(join(dir, "npm"), 0o755);
      const env = { PATH: `${dir}${delimiter}${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_ENV: join(dir, "env"), CERTIFICATE: "c", CERTIFICATE_PASSWORD: "p", SIGNING_IDENTITY: "i", API_ISSUER: "a", API_KEY: "k", API_KEY_P8: "secret" };
      const step = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", signing.run!], { env, encoding: "utf8" });
      expect(step.status, step.stderr).toBe(result);
      expect(readFileSync(join(dir, "seen"), "utf8")).toBe("-rw-------\nsecret\n");
      expect(readdirSync(dir).sort()).toEqual(["env", "npm", "seen"]);
      expect(existsSync(join(dir, "env")) && readFileSync(join(dir, "env"), "utf8")).toBe("SIGNED=developer-id\nNOTARISED=yes\n");
    }
  });

  it("makes the disk image last, without the secrets, and not with Tauri, whose eject times out on Intel", () => {
    const at = (part: string) => steps.findIndex((step) => step.run?.includes(part));
    expect(at("build:release:dmg")).toBeGreaterThan(at("codesign --verify"));
    expect(at("build:release:dmg")).toBeLessThan(steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@")));
    const { scripts } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../apps/desktop/package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(scripts["build:release:bundle"]).not.toContain("dmg");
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
