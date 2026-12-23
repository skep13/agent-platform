import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseInvocation, USAGE } from "../src/args.js";
import { renderEvent } from "../src/render.js";
import { readSecretFrom } from "../src/secret-input.js";
import { cli, startCore, type Core } from "./harness.js";

const VALUE = "tok_4Zt9QmX27vLpRb81";
const parse = (argv: string[]) => parseInvocation(argv, {}).command;

let core: Core;
beforeAll(async () => {
  core = await startCore({ auth: true });
});
afterAll(() => core.close());
const owner = (args: string[], extra: Parameters<typeof cli>[2] = {}) => cli(args, core.url, { env: { ANNEX_TOKEN: core.token! }, ...extra });

describe("annex secret arguments", () => {
  it("reads who may use it", () => {
    expect(parse(["secrets"])).toEqual({ name: "secrets" });
    expect(parse(["secret", "remove", "github"])).toEqual({ name: "secretRemove", secret: "github" });
    expect(parse(["secret", "set", "github", "--hosts", "api.github.com, uploads.github.com", "--header", "X-Key: {secret}", "--programs", "gh", "--env", "GH_TOKEN", "--projects", "shop", "--jobs", "j-1", "--tokens", "--trust-programs"])).toEqual({
      name: "secretSet",
      secret: "github",
      settings: { hosts: ["api.github.com", "uploads.github.com"], header: "X-Key: {secret}", programs: ["gh"], env: "GH_TOKEN", projects: ["shop"], jobs: ["j-1"], tokens: true, trustPrograms: true },
    });
  });

  it("takes no value on the command line, and no option elsewhere", () => {
    expect(() => parse(["secret", "set", "github", VALUE, "--hosts", "api.github.com"])).toThrow(/never given on the command line/);
    expect(() => parse(["secret", "set", "github"])).toThrow(/--hosts/);
    expect(() => parse(["secret", "set", "github", "--hosts", " , "])).toThrow(/--hosts needs at least one/);
    expect(() => parse(["secret", "remove", "github", "--tokens"])).toThrow(/--tokens does not apply/);
    expect(() => parse(["list", "--hosts", "a.example.com"])).toThrow(/--hosts does not apply/);
    expect(() => parse(["secret", "show", "github"])).toThrow(/annex secrets/);
    expect(USAGE).toContain("secret set <name>");
  });
});

describe("annex secret against a core", () => {
  it("stores one, lists it and removes it, and never prints the value", async () => {
    const readSecret = vi.fn(async () => VALUE);
    const stored = await owner(["secret", "set", "github", "--hosts", "api.github.com", "--projects", "shop"], { readSecret });
    expect(stored).toMatchObject({ code: 0, err: "" });
    expect(readSecret).toHaveBeenCalledWith("Value of github (not shown): ");
    const listed = await owner(["secrets"]);
    expect(listed.out).toContain("sent to   api.github.com as Authorization: Bearer {secret}");
    expect(listed.out).toContain("used by   projects shop");
    const json = await owner(["secrets", "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({ canStore: true, secrets: [{ name: "github" }] });
    expect([stored.out, listed.out, json.out].join()).not.toContain(VALUE);
    expect((await owner(["secret", "remove", "github"])).code).toBe(0);
    expect((await owner(["secrets"])).out).toBe("No secrets are stored.");
    expect((await owner(["secret", "remove", "github"])).code).toBe(1);
  });

  it("says which listed program changed, and what to do", async () => {
    const changed = [{ program: "gh", path: "/usr/bin/gh", what: "its size went from 10 to 12 bytes" }];
    const secret = { name: "github", createdAt: "", hosts: [], header: "", programs: ["gh"], env: "GH_TOKEN", projects: ["shop"], jobs: [], tokens: false, changed };
    const listed = await cli(["secrets"], "http://127.0.0.1:9", { env: { ANNEX_TOKEN: "x" }, fetch: async () => Response.json({ secrets: [secret], canStore: true, problem: null }) });
    expect(listed.out).toContain("CHANGED   gh: its size went from 10 to 12 bytes (/usr/bin/gh). It gets nothing until you look at it and store the secret again");
  });

  it("stores nothing without a value", async () => {
    for (const extra of [{}, { readSecret: async () => "" }, { readSecret: () => Promise.reject(new Error("closed")) }]) {
      const refused = await owner(["secret", "set", "github", "--hosts", "api.github.com"], extra);
      expect(refused).toMatchObject({ code: 1 });
      expect(refused.err).toContain("nothing was stored");
    }
  });

  it("does not even ask for the value when the server's address is not encrypted", async () => {
    const readSecret = vi.fn(async () => VALUE);
    const fetch = vi.fn();
    const refused = await cli(["secret", "set", "github", "--hosts", "api.github.com"], "http://10.0.0.5:4400", { env: { ANNEX_TOKEN: "x" }, readSecret, fetch });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("is not https");
    expect(readSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("reading the value", () => {
  it("takes a pipe as it is, without the one line break at its end", async () => {
    const input = new PassThrough();
    input.end(`${VALUE}\n`);
    const shown: string[] = [];
    expect(await readSecretFrom(input, (text) => shown.push(text), "Value: ")).toBe(VALUE);
    expect(shown).toEqual([]);
  });

  it("does not show what is typed in a terminal", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const shown: string[] = [];
    const reading = readSecretFrom(input, (text) => shown.push(text), "Value: ");
    input.write(`${VALUE}\r`);
    expect(await reading).toBe(VALUE);
    expect(shown.join("")).toBe("Value: \n");
  });
});

describe("the use of a secret on a timeline", () => {
  it("is shown by name", () => {
    expect(renderEvent({ type: "secret", at: "2026-12-23T10:00:00.000Z", name: "github", use: "GET https://api.github.com/user" })).toContain("Used the secret github: GET https://api.github.com/user");
  });
});
