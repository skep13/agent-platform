import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseInvocation, USAGE } from "../src/args.js";
import type { Client } from "../src/client.js";
import { drawQr, phoneCommand } from "../src/phone-command.js";
import { cli, startCore, type Core } from "./harness.js";

const parse = (argv: string[]) => parseInvocation(argv, {}).command;
let core: Core;
let hidden: Core;
beforeAll(async () => {
  [core, hidden] = await Promise.all([startCore({ auth: true, allowedHosts: ["annex.example.com", "phone.example.com"] }), startCore({ auth: true })]);
});
afterAll(() => Promise.all([core.close(), hidden.close()]));

const owner = (args: string[], at = core) => cli(args, at.url, { env: { ANNEX_TOKEN: at.token! } });

describe("annex phone", () => {
  it("reads its arguments", () => {
    expect(parse(["phone"])).toEqual({ name: "phone" });
    expect(parse(["phone", "tablet", "--address", "https://a.example"])).toEqual({ name: "phone", phoneName: "tablet", address: "https://a.example" });
    expect(() => parse(["phone", "a", "b"])).toThrow(/takes <name>/);
    expect(() => parse(["list", "--address", "https://a.example"])).toThrow(/--address does not apply/);
    expect(USAGE).toContain("phone [<name>] [--address <url>]");
  });

  it("shows a code that pairs a phone once, and says how to end its token", async () => {
    const shown = await owner(["phone", "tablet", "--address", "https://phone.example.com"]);
    expect(shown.code, shown.err).toBe(0);
    expect(shown.out).toContain("address  https://phone.example.com");
    expect(shown.out).toContain("annex token revoke tablet");
    expect(shown.out).not.toContain(core.token!);
    const code = /code {5}(\S+)/.exec(shown.out)![1];
    const pair = () => fetch(`${core.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    expect((await pair()).status).toBe(201);
    expect((await pair()).status).toBe(403);
    expect((await owner(["token", "list"])).out).toContain("tablet");
  });

  it("says what is missing when no phone could reach the core", async () => {
    const refused = await owner(["phone"], hidden);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("server.allowedHosts");
  });

  it("warns about an address that is not encrypted, and only then", async () => {
    const shownFor = async (address: string) => {
      const made = { name: "phone", address, code: "ABCDE-FGHJK", expires: new Date().toISOString(), link: "annex://pair", qr: ["10", "01"] };
      const print = vi.fn();
      await phoneCommand({ phoneCode: async () => made } as unknown as Client, {}, print, false);
      return print.mock.calls.flat().join("\n");
    };
    expect(await shownFor("http://192.168.1.20:4400")).toContain("not encrypted");
    expect(await shownFor("https://annex.example.com")).not.toContain("not encrypted");
  });

  it("draws two rows of squares in one line, with a border", () => {
    const lines = drawQr(["10", "01"]).split("\n");
    expect(lines).toEqual(["██████", "██▄▀██", "██████"]);
  });
});
