import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER, normalizeServer, parseInvocation, words } from "../src/args.js";
import { UsageError } from "../src/errors.js";

const parse = (argv: string[], env: Record<string, string | undefined> = {}) => parseInvocation(argv, env);

describe("commands", () => {
  it("parses start with and without --watch", () => {
    expect(parse(["start", "write a haiku"]).command).toEqual({ name: "start", request: "write a haiku", watch: false });
    expect(parse(["start", "--watch", "hi"]).command).toEqual({ name: "start", request: "hi", watch: true });
    expect(parse(["start", "hi", "--watch"]).command).toEqual({ name: "start", request: "hi", watch: true });
  });
  it("parses the commands that take an id", () => {
    for (const name of ["show", "watch", "approve", "stop"] as const) {
      expect(parse([name, "abc123"]).command).toEqual({ name, id: "abc123" });
    }
  });
  it("parses list, message and stop --all", () => {
    expect(parse(["list"]).command).toEqual({ name: "list" });
    expect(parse(["message", "abc", "shorter please"]).command).toEqual({ name: "message", id: "abc", note: "shorter please" });
    expect(parse(["stop", "--all"]).command).toEqual({ name: "stopAll" });
  });
  it("parses doctor", () => {
    expect(parse(["doctor"]).command).toEqual({ name: "doctor" });
    expect(() => parse(["doctor", "x"])).toThrow(UsageError);
  });
  it("parses help from the flag", () => {
    expect(parse(["--help"]).command).toEqual({ name: "help" });
    expect(parse(["-h"]).command).toEqual({ name: "help" });
    expect(parse(["list", "--help"]).command).toEqual({ name: "help" });
  });
  it("reads --json anywhere", () => {
    expect(parse(["list"]).json).toBe(false);
    expect(parse(["--json", "list"]).json).toBe(true);
    expect(parse(["list", "--json"]).json).toBe(true);
  });
});

describe("server address", () => {
  it("prefers the flag, then ANNEX_SERVER, then the default", () => {
    expect(parse(["list"]).server).toBe(DEFAULT_SERVER);
    expect(parse(["list"], { ANNEX_SERVER: "http://env.test:1" }).server).toBe("http://env.test:1");
    expect(parse(["list", "--server", "http://flag.test:2"], { ANNEX_SERVER: "http://env.test:1" }).server).toBe("http://flag.test:2");
    expect(parse(["list"], { ANNEX_SERVER: "  " }).server).toBe(DEFAULT_SERVER);
  });
  it("normalizes the address", () => {
    expect(normalizeServer("http://127.0.0.1:4400/")).toBe("http://127.0.0.1:4400");
    expect(normalizeServer("agents.example.com:4400")).toBe("http://agents.example.com:4400");
    expect(normalizeServer("https://agents.example.com")).toBe("https://agents.example.com");
  });
  it("rejects addresses it cannot use", () => {
    for (const bad of ["", "ftp://host", "http://host/base", "http://host/?q=1", "http://"]) {
      expect(() => normalizeServer(bad)).toThrow(UsageError);
    }
  });
  it("reports a bad ANNEX_SERVER as a usage error", () => {
    expect(() => parse(["list"], { ANNEX_SERVER: "ftp://host" })).toThrow(/http:\/\/ or https:\/\//);
  });
});

describe("a token that starts with a dash", () => {
  const token = `-${"aB3_-".repeat(8)}xy`;
  it("is read as the token, not as another option", () => {
    expect(parseInvocation(["--token", token, "token", "list"], {}).token).toBe(token);
    expect(parseInvocation(["token", "list", "--token", `-${token}`], {}).token).toBe(`-${token}`);
  });

  it("still refuses a forgotten token", () => {
    expect(() => parseInvocation(["--token", "--json", "token", "list"], {})).toThrow(UsageError);
  });
});

describe("usage errors", () => {
  const bad = (argv: string[], pattern: RegExp) => {
    expect(() => parse(argv)).toThrow(UsageError);
    expect(() => parse(argv)).toThrow(pattern);
  };
  it("needs a command and knows the commands", () => {
    bad([], /No command/);
    bad(["frobnicate"], /Unknown command "frobnicate"/);
  });
  it("counts arguments", () => {
    bad(["start"], /takes <request>, got 0/);
    bad(["start", "a", "b"], /takes <request>, got 2/);
    bad(["list", "extra"], /takes no arguments, got 1/);
    bad(["show"], /takes <id>/);
    bad(["message", "abc"], /takes <id> <note>, got 1/);
  });
  it("refuses blank requests and notes", () => {
    bad(["start", "   "], /request must not be empty/);
    bad(["message", "abc", " "], /note must not be empty/);
  });
  it("refuses flags on the wrong command", () => {
    bad(["list", "--watch"], /--watch does not apply to annex list/);
    bad(["show", "abc", "--all"], /--all does not apply to annex show/);
    bad(["--all", "start", "x"], /--all does not apply/);
  });
  it("needs exactly one of an id and --all for stop", () => {
    bad(["stop"], /needs a task <id>, or --all/);
    bad(["stop", "abc", "--all"], /stop --all takes no arguments/);
  });
  it("refuses unknown options", () => {
    bad(["list", "--verbose"], /verbose/);
    bad(["--server"], /server/);
  });
});

describe("the words of a command line", () => {
  it.each([
    [["code"], ["code"]],
    [["--server", "http://mac:4400", "code", "fix it"], ["code", "fix it"]],
    [["--server=http://mac:4400", "code"], ["code"]],
    [["code", "--priority", "high", "--tier", "commands", "--file", "a.txt"], ["code"]],
    [["code", "--project", "p1", "--resume", "ab12"], ["code"]],
    [["code", "--repo", "api", "fix it"], ["code", "fix it"]],
    [["--json", "code", "--container", "fix it"], ["code", "fix it"]],
    [["code", "-c"], ["code"]],
    [["code", "--", "--plan"], ["code", "--plan"]],
  ])("of %j are %j, without options or their values", (argv, expected) => {
    expect(words(argv)).toEqual(expected);
  });
});
