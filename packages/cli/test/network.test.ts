import { describe, expect, it, vi } from "vitest";
import { parseInvocation, USAGE } from "../src/args.js";
import type { Client } from "../src/client.js";
import type { NetworkCommand } from "../src/network-args.js";
import { networkCommand } from "../src/network-command.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;
const linked = { hub: "https://hub.test", linked: true, reachable: true, owner: "ada", emailOk: true };

async function said(command: NetworkCommand, client: object, key?: string): Promise<string> {
  const print = vi.fn();
  await networkCommand({ server: "http://127.0.0.1:4400", ...client } as unknown as Client, command, print, false, async () => key ?? "");
  return print.mock.calls.flat().join("\n");
}

describe("annex network", () => {
  it("reads its arguments", () => {
    expect(parse(["network"])).toEqual({ name: "network", action: "status" });
    expect(parse(["network", "link"])).toEqual({ name: "network", action: "link" });
    expect(parse(["network", "run", "3"])).toEqual({ name: "network", action: "run", fix: 3 });
    expect(() => parse(["network", "link", "ar_key"])).toThrow(/takes no arguments/);
    expect(() => parse(["network", "run", "x"])).toThrow(/number/);
    expect(() => parse(["network", "dance"])).toThrow(/network takes/);
    expect(USAGE).toContain("network link | unlink");
  });

  it("links with a key that is typed, never sent in clear or shown", async () => {
    const networkLink = vi.fn(async () => linked);
    expect(await said({ name: "network", action: "link" }, { networkLink }, " ar_secret ")).toBe("Linked as ada on https://hub.test.\nNo fixes are waiting for this computer.");
    expect(networkLink).toHaveBeenCalledWith("ar_secret");
    await expect(said({ name: "network", action: "link" }, { networkLink })).rejects.toThrow("No key was given");
    await expect(said({ name: "network", action: "link" }, { networkLink, server: "http://box.example" }, "ar_secret")).rejects.toThrow("not https");
    expect(networkLink).toHaveBeenCalledTimes(1);
  });

  it("lists the fixes with their files, starts one and says how it went", async () => {
    const networkFix = vi.fn(async () => ({ task: "t-1" }));
    const client = { network: async () => linked, networkFixes: async () => [{ id: 3, status: "waiting", title: "Fix the wifi", files: [{ path: "fix.sh" }] }], networkFix };
    const list = await said({ name: "network", action: "status" }, client);
    expect(list).toContain("3  Fix the wifi (start it: annex network run 3)");
    expect(list).toContain("fix.sh");
    expect(await said({ name: "network", action: "run", fix: 3 }, client)).toContain("t-1");
    await said({ name: "network", action: "failed", fix: 3 }, client);
    expect(networkFix).toHaveBeenLastCalledWith(3, "report", { ok: false, note: "it didn't work" });
  });

  it("says how to link when it isn't", async () => {
    expect(await said({ name: "network", action: "status" }, { network: async () => ({ hub: "", linked: false, reachable: false }) })).toContain("annex network link");
  });
});
