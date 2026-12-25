import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { isLoopbackServer, resolveToken } from "../src/token.js";
import { cli, startCore, type Core } from "./harness.js";

let core: Core;
beforeAll(async () => {
  core = await startCore({ auth: true });
});
afterAll(() => core.close());

const owner = () => core.token!;
const files = (map: Record<string, string>) => (path: string) => map[path];
const withToken = (token: string) => ({ env: { ANNEX_TOKEN: token } });

describe("where the token comes from", () => {
  const base = { env: {}, server: "http://127.0.0.1:4400", cwd: "/work", readTextFile: files({}) };

  it("takes --token first", () => {
    const given = { ...base, flag: "flag", env: { ANNEX_TOKEN: "env" }, readTextFile: files({ [join("/work", "data", "owner-token")]: "file\n" }) };
    expect(resolveToken(given)).toBe("flag");
  });

  it("takes ANNEX_TOKEN next", () => {
    const given = { ...base, env: { ANNEX_TOKEN: " env " }, readTextFile: files({ [join("/work", "data", "owner-token")]: "file\n" }) };
    expect(resolveToken(given)).toBe("env");
  });

  it("ignores a blank ANNEX_TOKEN", () => {
    expect(resolveToken({ ...base, env: { ANNEX_TOKEN: "  " } })).toBeUndefined();
  });

  it("reads ./data/owner-token on loopback", () => {
    const given = { ...base, readTextFile: files({ [join("/work", "data", "owner-token")]: "file\n" }) };
    expect(resolveToken(given)).toBe("file");
  });

  it("reads ANNEX_DATA_DIR before ./data", () => {
    const given = {
      ...base,
      env: { ANNEX_DATA_DIR: "/srv/annex" },
      readTextFile: files({ [join("/srv/annex", "owner-token")]: "dir\n", [join("/work", "data", "owner-token")]: "cwd\n" }),
    };
    expect(resolveToken(given)).toBe("dir");
  });

  it("reads the system service's copy in ~/.config/annex before ./data", () => {
    const given = {
      ...base,
      env: { HOME: "/home/alice" },
      readTextFile: files({ [join("/home/alice", ".config", "annex", "owner-token")]: "copy\n", [join("/work", "data", "owner-token")]: "cwd\n" }),
    };
    expect(resolveToken(given)).toBe("copy");
  });

  it("falls back to ~/.config/annex when XDG_CONFIG_HOME is set but holds no copy", () => {
    const given = { ...base, env: { HOME: "/home/alice", XDG_CONFIG_HOME: "/cfg" }, readTextFile: files({ [join("/home/alice", ".config", "annex", "owner-token")]: "copy\n" }) };
    expect(resolveToken(given)).toBe("copy");
  });

  it("reads the system service's copy only for its port, never for a core on another port", () => {
    const copy = join("/home/alice", ".config", "annex", "owner-token");
    const devCore = { ...base, server: "http://127.0.0.1:4401", env: { HOME: "/home/alice" } };
    expect(resolveToken({ ...devCore, readTextFile: files({ [copy]: "copy\n" }) })).toBeUndefined();
    expect(resolveToken({ ...devCore, readTextFile: files({ [copy]: "copy\n", [join("/work", "data", "owner-token")]: "cwd\n" }) })).toBe("cwd");
  });

  it("prefers the system service's copy to a token an earlier core of the same install left behind", () => {
    const earlierToken = join("/home/me/.annex/data", "owner-token");
    const both = { [join("/home/me", ".config", "annex", "owner-token")]: "service", [earlierToken]: "earlier" };
    const env = { HOME: "/home/me", ANNEX_INSTALL_DATA_DIR: "/home/me/.annex/data" };
    expect(resolveToken({ ...base, env, readTextFile: files(both) })).toBe("service");
    expect(resolveToken({ ...base, env, readTextFile: files({ [earlierToken]: "own" }) })).toBe("own");
    expect(resolveToken({ ...base, server: "http://127.0.0.1:4500", env, readTextFile: files(both) })).toBe("earlier");
  });

  it("looks for the system service's copy under XDG_CONFIG_HOME, after ANNEX_DATA_DIR", () => {
    const copy = join("/cfg", "annex", "owner-token");
    expect(resolveToken({ ...base, env: { HOME: "/home/alice", XDG_CONFIG_HOME: "/cfg" }, readTextFile: files({ [copy]: "copy\n" }) })).toBe("copy");
    const both = { [copy]: "copy\n", [join("/srv/annex", "owner-token")]: "dir\n" };
    expect(resolveToken({ ...base, env: { XDG_CONFIG_HOME: "/cfg", ANNEX_DATA_DIR: "/srv/annex" }, readTextFile: files(both) })).toBe("dir");
  });

  it("looks for the Windows service's copy in the admin-only owner folder under ProgramData, not in APPDATA", () => {
    const copy = join("/ProgramData", "Annex", "owner", "alice", "owner-token");
    const env = { ProgramData: "/ProgramData", USERNAME: "alice", APPDATA: "/Users/alice/AppData/Roaming" };
    expect(resolveToken({ ...base, env, readTextFile: files({ [copy]: "copy\n" }) })).toBe("copy");
    const inAppData = join("/Users/alice/AppData/Roaming", "annex", "owner-token");
    expect(resolveToken({ ...base, env, readTextFile: files({ [inAppData]: "old\n" }) })).toBeUndefined();
  });

  it("does not let USERNAME climb out of the owner folder", () => {
    const outside = join("/ProgramData", "Annex", "owner-token");
    for (const name of ["..", ".", "../x", "a\\b", "a:b"]) {
      const env = { ProgramData: "/ProgramData", USERNAME: name };
      expect(resolveToken({ ...base, env, readTextFile: files({ [outside]: "no\n", [join("/ProgramData", "Annex", "x", "owner-token")]: "no\n" }) }), name).toBeUndefined();
    }
  });

  it("never reads the local file for a server that is not on loopback", () => {
    const given = { ...base, server: "http://box.lan:4400", readTextFile: files({ [join("/work", "data", "owner-token")]: "file\n" }) };
    expect(resolveToken(given)).toBeUndefined();
  });

  it("recognises loopback servers", () => {
    for (const s of ["http://127.0.0.1:4400", "http://localhost:1", "http://[::1]:4400", "http://127.0.0.5"]) expect(isLoopbackServer(s), s).toBe(true);
    for (const s of ["http://box.lan", "http://10.0.0.2:4400", "https://example.com"]) expect(isLoopbackServer(s), s).toBe(false);
  });

  it("reads --token from the command line and rejects an empty one", () => {
    expect(parseInvocation(["list", "--token", "abc"], {}).token).toBe("abc");
    expect(parseInvocation(["list", "--token=-a-c"], {}).token).toBe("-a-c");
    expect(parseInvocation(["list"], {}).token).toBeUndefined();
    expect(() => parseInvocation(["list", "--token", " "], {})).toThrow(/--token/);
  });

  it("takes a token that starts with -, which one in 64 does, but not an option in its place", () => {
    for (const token of [`-${"a".repeat(42)}`, `--${"a".repeat(41)}`]) {
      expect(parseInvocation(["list", "--token", token], {}).token).toBe(token);
      expect(parseInvocation(["--token", token, "list", "--json"], {})).toMatchObject({ token, json: true });
    }
    expect(() => parseInvocation(["list", "--token"], {})).toThrow(/argument missing/);
    for (const next of ["--json", "-h", `-${"a".repeat(19)}`]) expect(() => parseInvocation(["list", "--token", next], {}), next).toThrow(/--token/);
    expect(() => parseInvocation(["message", "abc", "--", "--token", `-${"a".repeat(42)}`], {})).toThrow(/takes <id> <note>|got 3/);
  });
});

describe("annex against a core that wants a token", () => {
  it("is refused with no token and says how to give one", async () => {
    const r = await cli(["list"], core.url);
    expect(r.code).toBe(1);
    expect(r.err).toContain("401");
    expect(r.err).toMatch(/--token|ANNEX_TOKEN/);
  });

  it("is refused with a wrong token", async () => {
    const r = await cli(["list", "--token", "wrong"], core.url);
    expect(r.code).toBe(1);
    expect(r.err).toContain("invalid token");
  });

  it("works with --token", async () => {
    expect((await cli(["list", `--token=${owner()}`], core.url)).code).toBe(0);
  });

  it("works with ANNEX_TOKEN", async () => {
    expect((await cli(["list"], core.url, withToken(owner()))).code).toBe(0);
  });

  it("works with the local token file on loopback, read from the data directory", async () => {
    const r = await cli(["list"], core.url, { env: { ANNEX_DATA_DIR: core.dataDir! } });
    expect(r.code).toBe(0);
  });

  it("works with ./data/owner-token under the working directory", async () => {
    const cwd = dirname(core.dataDir!);
    const r = await cli(["list"], core.url, { cwd, readTextFile: (p) => (p === join(cwd, "data", "owner-token") ? owner() : undefined) });
    expect(r.code).toBe(0);
  });

  it("follows the event stream with the token", async () => {
    const started = await cli(["start", "hello", "--json"], core.url, withToken(owner()));
    const id = (JSON.parse(started.out) as { id: string }).id;
    const watched = await cli(["watch", id, "--timeout", "20"], core.url, withToken(owner()));
    expect(watched.code).toBe(0);
  });

  it("is refused on the event stream without a token", async () => {
    const r = await cli(["watch", "abc", "--timeout", "5"], core.url);
    expect(r.code).toBe(1);
    expect(r.err).toContain("401");
  });
});

describe("annex token", () => {
  it("says where the owner token lives, and never prints it", async () => {
    const r = await cli(["token"], core.url, withToken(owner()));
    expect(r.code).toBe(0);
    expect(r.out).toContain(join(core.dataDir!, "owner-token"));
    expect(r.out).not.toContain(owner());
  });

  it("makes a named token, shows it once, lists names and dates only, and revokes it", async () => {
    const made = await cli(["token", "new", "laptop"], core.url, withToken(owner()));
    expect(made.code).toBe(0);
    const secret = made.out.split("\n").find((l) => /^[A-Za-z0-9_-]{43,}$/.test(l))!;
    expect(secret).toBeTruthy();

    const listed = await cli(["token", "list"], core.url, withToken(owner()));
    expect(listed.out).toMatch(/laptop\s+\d{4}-\d{2}-\d{2}/);
    expect(listed.out).not.toContain(secret);

    expect((await cli(["list"], core.url, withToken(secret))).code).toBe(0);
    const revoked = await cli(["token", "revoke", "laptop"], core.url, withToken(owner()));
    expect(revoked.code).toBe(0);
    expect(revoked.out).toContain("laptop");
    const after = await cli(["list"], core.url, withToken(secret));
    expect(after.code).toBe(1);
    expect(after.err).toContain("401");
    expect((await cli(["token", "list"], core.url, withToken(owner()))).out).not.toContain("laptop");
  });

  it("prints the new token as JSON with --json", async () => {
    const r = await cli(["token", "new", "ci", "--json"], core.url, withToken(owner()));
    const body = JSON.parse(r.out) as { name: string; token: string; createdAt: string };
    expect(body.name).toBe("ci");
    expect(body.token.length).toBeGreaterThanOrEqual(43);
    await cli(["token", "revoke", "ci"], core.url, withToken(owner()));
  });

  it("lets only the owner token manage tokens", async () => {
    const made = JSON.parse((await cli(["token", "new", "script", "--json"], core.url, withToken(owner()))).out) as { token: string };
    for (const args of [["token"], ["token", "list"], ["token", "new", "x"], ["token", "revoke", "script"]]) {
      const r = await cli(args, core.url, withToken(made.token));
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err).toContain("only the owner token");
    }
    await cli(["token", "revoke", "script"], core.url, withToken(owner()));
  });

  it("reports a repeated name and an unknown name", async () => {
    await cli(["token", "new", "dup"], core.url, withToken(owner()));
    const again = await cli(["token", "new", "dup"], core.url, withToken(owner()));
    expect(again.code).toBe(1);
    expect(again.err).toContain("already exists");
    expect((await cli(["token", "revoke", "ghost"], core.url, withToken(owner()))).err).toContain("404");
    await cli(["token", "revoke", "dup"], core.url, withToken(owner()));
  });

  it("checks usage", async () => {
    expect((await cli(["token", "new"], null)).code).toBe(2);
    expect((await cli(["token", "revoke"], null)).code).toBe(2);
    expect((await cli(["token", "list", "extra"], null)).code).toBe(2);
    expect((await cli(["token", "bogus"], null)).code).toBe(2);
  });
});
