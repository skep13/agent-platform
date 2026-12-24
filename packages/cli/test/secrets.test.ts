import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseInvocation, USAGE } from "../src/args.js";
import { renderEvent } from "../src/render.js";
import { LIMITS } from "../src/secret-command.js";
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

  it("rebuilds the list of stores, and says which part of it was lost", async () => {
    const asked: string[] = [];
    const repaired = (setAside: string[]) => cli(["secret", "repair"], "http://127.0.0.1:9", { env: { ANNEX_TOKEN: "x" }, fetch: async (url, init) => (asked.push(`${init?.method} ${new URL(String(url)).pathname}`), Response.json({ stores: ["/srv/kept"], setAside })) });
    expect((await repaired([])).out).toBe("The list can be read again. It names:\n  /srv/kept");
    const { out } = await repaired(["/home/x/a.damaged"]);
    expect(out).toContain("/home/x/a.damaged");
    expect(out).toContain("NOT hidden from agents");
    expect(asked).toEqual(Array(2).fill("POST /api/secret-stores/repair"));
    expect(() => parse(["secret", "repair", "github"])).toThrow(/takes no name/);
    expect(() => parse(["secret", "repair", "--tokens"])).toThrow(/--tokens does not apply/);
  });

  it("says which entry of the list is still damaged, and that no command runs until it is gone", async () => {
    const entry = "/home/x/b.json (EPERM: operation not permitted)";
    const { out } = await cli(["secret", "repair"], "http://127.0.0.1:9", { env: { ANNEX_TOKEN: "x" }, fetch: async () => Response.json({ stores: ["/srv/kept"], setAside: [], stillDamaged: [entry] }) });
    expect(out).toContain(entry);
    expect(out).toContain("still cannot be read, so no command of an agent runs. It names:\n  /srv/kept");
    expect(out).not.toContain("can be read again");
  });

  it("stores nothing without a value", async () => {
    for (const extra of [{}, { readSecret: async () => "" }, { readSecret: () => Promise.reject(new Error("closed")) }]) {
      const refused = await owner(["secret", "set", "github", "--hosts", "api.github.com"], extra);
      expect(refused).toMatchObject({ code: 1 });
      expect(refused.err).toContain("nothing was stored");
    }
  });

  describe("while programs run that started without the shield", () => {
    const set = ["secret", "set", "github", "--hosts", "api.github.com"];
    const listing = (...ids: string[]) => ({ secrets: [], canStore: true, problem: null, running: ids.map((id) => ({ id, what: `node ${id}.js`, since: "2026-12-23T10:00:00.000Z" })) });
    const attempt = async (args: string[], extra: Partial<Parameters<typeof cli>[2]> = {}, later = listing("c1")) => {
      const sent: Record<string, unknown>[] = [];
      let asked = 0;
      const fetch = async (_url: unknown, init?: RequestInit) => {
        if (init?.method !== "PUT") return Response.json(asked++ ? later : listing("c1"));
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return later.running.length > 1 ? Response.json({ error: "still running" }, { status: 409 }) : Response.json({ secret: { name: "github", hosts: ["api.github.com"], programs: [], projects: [], jobs: [] } });
      };
      const result = await cli([...set, ...args], "http://127.0.0.1:9", { env: { ANNEX_TOKEN: "x" }, readSecret: async () => VALUE, fetch: fetch as typeof globalThis.fetch, ...extra });
      return { ...result, sent };
    };

    it("lists them and asks, before it asks for the value", async () => {
      for (const [answer, choice] of [["s", { stopRunning: true }], ["keep", { keepRunning: ["c1"] }]] as const) {
        const order: string[] = [];
        const done = await attempt([], { askOnce: async () => (order.push("what runs"), answer), readSecret: async () => (order.push("value"), VALUE) });
        expect(done.out).toContain("node c1.js, since 2026-12-23T10:00:00.000Z");
        expect(done.sent).toEqual([expect.objectContaining(choice)]);
        expect(order).toEqual(["what runs", "value"]);
      }
    });

    it("sends nothing without an answer", async () => {
      for (const askOnce of [async () => "", async () => "no", () => Promise.reject(new Error("closed"))]) expect(await attempt([], { askOnce })).toMatchObject({ code: 1, sent: [] });
      const unattended = await attempt([]);
      expect(unattended).toMatchObject({ code: 1, sent: [] });
      expect(unattended.err).toContain("node c1.js");
      expect(unattended.err).toContain("--stop-running");
    });

    it("takes the answer as an option, and only one of the two", async () => {
      expect((await attempt(["--stop-running"])).sent).toEqual([expect.objectContaining({ stopRunning: true })]);
      expect((await attempt(["--keep-running"])).sent).toEqual([expect.objectContaining({ keepRunning: ["c1"] })]);
      expect(() => parse([...set, "--stop-running", "--keep-running"])).toThrow(/not both/);
    });

    it("names what started in the meantime", async () => {
      const refused = await attempt(["--keep-running"], {}, listing("c1", "c2"));
      expect(refused.code).toBe(1);
      expect(refused.err).toContain("node c2.js");
      expect(refused.err).not.toContain("node c1.js");
    });
  });

  it("says what stays outside the protection before it asks for the value, in the words of the page", async () => {
    let before = "";
    const out: string[] = [];
    await owner(["secret", "set", "github", "--hosts", "api.github.com"], { out: (text) => out.push(text), readSecret: async () => ((before = out.join()), VALUE) });
    expect(before).toContain(LIMITS);
    expect(readFileSync(new URL("../../../apps/web/src/secrets-panel.tsx", import.meta.url), "utf8")).toContain(LIMITS);
    await owner(["secret", "remove", "github"]);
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
