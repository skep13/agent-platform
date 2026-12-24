import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { jail, shield } from "../src/jail.js";

const bubblewrap = vi.hoisted(() => "/usr/bin/bwrap");
const resolver = vi.hoisted(() => ({ settings: "/etc/resolv.conf", target: "/run/systemd/resolve/stub-resolv.conf" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const isGiven = (path: unknown) => path === bubblewrap || path === resolver.settings || path === resolver.target;
  const realpath = (path: string) => (path === resolver.settings || path === resolver.target ? resolver.target : fs.realpathSync(path));
  return { ...fs, existsSync: (path: string) => isGiven(path) || fs.existsSync(path), realpathSync: Object.assign(realpath, fs.realpathSync) };
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawnSync: (file: string, ...rest: never[]) => (file === bubblewrap ? { status: 0 } : real.spawnSync(file, ...rest)) };
});

const project = realpathSync(mkdtempSync(join(tmpdir(), "annex-resolver-")));
afterAll(() => rmSync(project, { recursive: true, force: true }));

const mountsOf = (args: string[]): string[][] => args.flatMap((arg, i) => (arg === "--ro-bind" ? [args.slice(i + 1, i + 3)] : []));

describe.runIf(process.platform === "linux")("name server settings that are a link into /run, as on Ubuntu", () => {
  it.each([
    ["the shield", () => shield("/bin/true", [], project)],
    ["the sandbox", () => jail("/bin/true", [], project, { hasNetwork: true })],
  ])("are put back where the link points by %s", (_name, start) => {
    const { args, done } = start();
    done();
    expect(mountsOf(args)).toContainEqual([resolver.target, resolver.target]);
    expect(mountsOf(args).map(([, to]) => to)).not.toContain(resolver.settings);
  });
});
