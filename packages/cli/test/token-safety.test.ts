import { describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import { cli } from "./harness.js";

const VALID = "A".repeat(43);
const SECRET_TAIL = "SECRETTAIL9876";
const listReply = () => new Response(JSON.stringify({ tasks: [] }), { headers: { "content-type": "application/json" } });
const quietFetch = async () => listReply();

describe("a malformed token is never echoed (L6)", () => {
  const bad = [
    ["a newline", `${VALID}\n${SECRET_TAIL}`],
    ["a NUL", `${VALID}\0${SECRET_TAIL}`],
    ["a space", `${VALID} ${SECRET_TAIL}`],
    ["a non-ASCII letter", `${VALID}é${SECRET_TAIL}`],
  ] as const;

  for (const [label, token] of bad) {
    it(`refuses a --token with ${label} before any request, without printing it`, async () => {
      let called = false;
      const r = await cli(["list", "--token", token], "http://127.0.0.1:4400", { fetch: async () => ((called = true), listReply()) });
      expect(r.code).not.toBe(0);
      expect(called).toBe(false);
      expect(r.err).toMatch(/token/i);
      expect(r.err).toMatch(/invalid/i);
      expect(r.err).not.toContain(SECRET_TAIL);
      expect(r.err).not.toContain(VALID);
      expect(r.out).not.toContain(SECRET_TAIL);
    });

    it(`refuses an TETHER_TOKEN with ${label} without printing it`, async () => {
      const r = await cli(["list"], "http://127.0.0.1:4400", { env: { TETHER_TOKEN: token }, fetch: quietFetch });
      expect(r.code).not.toBe(0);
      expect(r.err).toMatch(/invalid/i);
      expect(r.err).not.toContain(SECRET_TAIL);
    });
  }

  it("refuses a bad token read from the owner token file without printing it", async () => {
    const r = await cli(["list"], "http://127.0.0.1:4400", {
      cwd: "/work",
      readTextFile: () => `${VALID}\n${SECRET_TAIL}\n`,
      fetch: quietFetch,
    });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/invalid/i);
    expect(r.err).not.toContain(SECRET_TAIL);
  });

  it("still sends a well formed token", async () => {
    const seen: string[] = [];
    const r = await cli(["list", "--token", VALID], "http://127.0.0.1:4400", {
      fetch: async (_url, init) => ((seen.push(String((init?.headers as Record<string, string>).authorization)), listReply())),
    });
    expect(r.code).toBe(0);
    expect(seen).toEqual([`Bearer ${VALID}`]);
  });
});

describe("a token sent in clear over http (L7)", () => {
  const warnings = (err: string) => err.split("\n").filter((l) => /http/i.test(l) && /token/i.test(l));

  it("warns once on stderr for a non-loopback http server", async () => {
    const r = await cli(["list"], "http://box.lan:4400", { env: { TETHER_TOKEN: VALID }, fetch: quietFetch });
    expect(r.code).toBe(0);
    expect(warnings(r.err)).toHaveLength(1);
    expect(r.err).toContain("box.lan");
    expect(r.err).not.toContain(VALID);
    expect(r.out).not.toMatch(/unencrypted|clear/i);
  });

  it("warns once even when the command makes several requests", async () => {
    const r = await cli(["stop", "--all"], "http://10.0.0.2:4400", {
      env: { TETHER_TOKEN: VALID },
      fetch: async () => new Response(JSON.stringify({ stopped: [] }), { headers: { "content-type": "application/json" } }),
    });
    expect(warnings(r.err)).toHaveLength(1);
  });

  it("stays quiet for loopback, for https and when no token is sent", async () => {
    for (const [server, env] of [
      ["http://127.0.0.1:4400", { TETHER_TOKEN: VALID }],
      ["http://localhost:4400", { TETHER_TOKEN: VALID }],
      ["http://[::1]:4400", { TETHER_TOKEN: VALID }],
      ["https://box.example.com", { TETHER_TOKEN: VALID }],
      ["http://box.lan:4400", {}],
    ] as const) {
      const r = await cli(["list"], server, { env, fetch: quietFetch });
      expect(r.err, server).toBe("");
    }
  });
});

describe("the --token help (L8)", () => {
  it("prefers TETHER_TOKEN and says --token is visible to other local users", () => {
    expect(USAGE).toMatch(/--token <token>[\s\S]*visible to other local users/);
    expect(USAGE).toMatch(/prefer TETHER_TOKEN/i);
  });
});
