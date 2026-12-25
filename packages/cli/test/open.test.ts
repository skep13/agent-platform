import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInvocation } from "../src/args.js";
import { browserCommand, openAddress, run, startsWell } from "../src/cli.js";

const files = (map: Record<string, string>) => (path: string) => map[path];

describe("annex open", () => {
  it("parses with no arguments", () => {
    expect(parseInvocation(["open"], {}).command).toEqual({ name: "open" });
    expect(() => parseInvocation(["open", "x"], {})).toThrow();
  });

  it("signs the browser in through the fragment, only for a core on this machine", () => {
    expect(openAddress("http://127.0.0.1:4400", "t0k")).toBe("http://127.0.0.1:4400/#login=t0k");
    expect(openAddress("http://localhost:4400/api", "a b")).toBe("http://localhost:4400/#login=a%20b");
    expect(openAddress("https://agents.example.com", "t0k")).toBe("https://agents.example.com/");
    expect(openAddress("http://127.0.0.1:4400", undefined)).toBe("http://127.0.0.1:4400/");
  });

  it("opens the address and never prints the token", async () => {
    const opened: string[] = [];
    const out: string[] = [];
    const code = await run(["open"], {
      env: { HOME: "/home/alice" },
      cwd: "/work",
      readTextFile: files({ [join("/work", "data", "owner-token")]: "secret-owner\n" }),
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      openUrl: (u) => opened.push(u),
    });
    expect(code).toBe(0);
    expect(opened).toEqual(["http://127.0.0.1:4400/#login=secret-owner"]);
    expect(out.join("\n")).not.toContain("secret-owner");
    expect(out.join("\n")).toContain("signed in");
  });

  it("says where to go when no browser could be opened, instead of claiming that one was", async () => {
    const out: string[] = [];
    const code = await run(["open"], {
      env: { HOME: "/home/alice" },
      cwd: "/work",
      readTextFile: files({ [join("/work", "data", "owner-token")]: "secret-owner\n" }),
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      openUrl: async () => false,
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("No browser could be opened here");
    expect(out.join("\n")).toContain("http://127.0.0.1:4400");
    expect(out.join("\n")).not.toContain("secret-owner");
    expect(out.join("\n")).not.toContain("Opened");
  });

  it("does not name the owner token of this machine when the core is on another one", async () => {
    const out: string[] = [];
    const print = (t: string) => out.push(t);
    const code = await run(["open", "--server", "https://core.example"], { env: { HOME: "/home/alice" }, cwd: "/work", readTextFile: files({}), out: print, err: print, openUrl: async () => false });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("Open https://core.example in one yourself and sign in with a token.");
    expect(out.join("\n")).not.toContain("annex token");
  });

  it.each([
    ["a command that fails", process.execPath, ["-e", "process.exit(1)"], false],
    ["a command that is not there", "no-such-command-here", [], false],
    ["a command that ends well", process.execPath, ["-e", ""], true],
    ["a command that stays open", process.execPath, ["-e", "setTimeout(() => {}, 1500)"], true],
  ])("tells whether it worked from %s", async (_what, command, args, worked) => {
    expect(await startsWell(command, args, worked && args[1] ? 300 : 20_000)).toBe(worked);
  });

  it("waits a minute for macOS's open, which always ends, and only briefly for programs that may become the browser", () => {
    const url = "http://127.0.0.1:4400/";
    expect(browserCommand("darwin", url)).toEqual({ program: "open", args: [url], waitMs: 60_000 });
    expect(browserCommand("linux", url)).toEqual({ program: "xdg-open", args: [url], waitMs: 5_000 });
    expect(browserCommand("win32", url)).toEqual({ program: "rundll32", args: ["url.dll,FileProtocolHandler", url], waitMs: 5_000 });
  });
});
