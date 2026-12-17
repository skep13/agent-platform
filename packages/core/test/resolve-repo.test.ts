import { mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";

const touched: string[] = [];

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const spyOn = (fn: (path: any, ...rest: any[]) => any) => (path: any, ...rest: any[]) => (touched.push(String(path)), fn(path, ...rest));
  const realpathSync = Object.assign(spyOn(actual.realpathSync), { native: spyOn(actual.realpathSync.native) });
  return { ...actual, realpathSync };
});

const NO_SPLIT = { enabled: false, maxSubtasks: 1, maxConcurrency: 1 };

async function storeFor(workspace: string): Promise<TaskStore> {
  const cfg = normalizeConfig({ server: { auth: "off" }, providers: [{ id: "home", baseUrl: "http://home.test/v1" }], models: { "home/coder": { roles: ["worker"], skills: ["code"], score: 0.9 } } });
  const reg = new Registry(cfg, async () => ["coder"]);
  await reg.refresh();
  return new TaskStore(reg, async () => "", null, DEFAULT_MAX_REVISIONS, NO_SPLIT, { turn: async () => ({ content: "", toolCalls: [] }), workspace, repos: [] });
}

afterEach(() => {
  touched.length = 0;
});

describe("resolving a repository from a given path", () => {
  it("never touches the file system with a given network-shaped path", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "annex-resolve-"));
    const store = await storeFor(workspace);
    touched.length = 0;
    for (const given of ["\\\\attacker\\share\\x", "//attacker/share/x", "//?/UNC/attacker/share/x"]) expect(store.resolveRepo(given)).toBeNull();
    expect(touched.filter((p) => p.includes("attacker"))).toEqual([]);
  });

  it("matches a given path that is the real path of a listed link", async () => {
    const real = realpathSync.native(mkdtempSync(join(tmpdir(), "annex-resolve-")));
    const link = join(mkdtempSync(join(tmpdir(), "annex-resolve-link-")), "repo-link");
    symlinkSync(real, link, "junction");
    const store = await storeFor(link);
    expect(store.resolveRepo(real)).toBe(link);
  });
});
