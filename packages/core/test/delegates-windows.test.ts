import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandProcessor, delegateEnv, findOnPath, powershellPath, quoteBatchArg, resolveLaunch, runDelegate } from "../src/delegates.js";

const onWindows = process.platform === "win32";
const tmp = () => mkdtempSync(join(tmpdir(), "annex-win-"));
const NASTY_ARGS = ["a&b", "a|b", "a<b>c", "a^b", 'say "hi"', "100%", "%PATH%", "two words", "ends with slash\\", 'back\\"quote', "(paren) & more", "!bang!", ""];
const ECHO_ARGV = "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n";

function binWith(...names: string[]): string {
  const bin = tmp();
  for (const name of names) {
    writeFileSync(join(bin, name), "");
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

describe("finding delegates with PATHEXT", () => {
  it("tries each extension in order on Windows and keeps the real file name", () => {
    const bin = binWith("fake.cmd", "fake.exe");
    expect(findOnPath("fake", bin, "win32", ".COM;.EXE;.BAT;.CMD")).toBe(join(bin, "fake.exe"));
    expect(findOnPath("fake", bin, "win32", ".CMD;.EXE")).toBe(join(bin, "fake.cmd"));
    expect(findOnPath("fake", bin, "win32", ".BAT")).toBeNull();
  });

  it("matches case-insensitively and uses the default list when PATHEXT is unset", () => {
    const bin = binWith("Claude.CMD");
    expect(findOnPath("claude", bin, "win32", ".cmd")).toBe(join(bin, "Claude.CMD"));
    expect(findOnPath("CLAUDE", bin, "win32", undefined)).toBe(join(bin, "Claude.CMD"));
    expect(findOnPath("claude", bin, "win32", "")).toBe(join(bin, "Claude.CMD"));
  });

  it("accepts a command that already carries a listed extension", () => {
    const bin = binWith("tool.exe");
    expect(findOnPath("tool.exe", bin, "win32", ".EXE")).toBe(join(bin, "tool.exe"));
  });

  it("falls back to an extensionless file only when no extension matches anywhere", () => {
    const bare = binWith("tool");
    const shimmed = binWith("tool", "tool.cmd");
    expect(findOnPath("tool", bare, "win32", ".EXE;.CMD")).toBe(join(bare, "tool"));
    expect(findOnPath("tool", shimmed, "win32", ".EXE;.CMD")).toBe(join(shimmed, "tool.cmd"));
    expect(findOnPath("tool", [bare, shimmed].join(delimiter), "win32", ".EXE;.CMD")).toBe(join(shimmed, "tool.cmd"));
  });

  it("prefers the earlier directory, then the earlier extension, and skips missing directories", () => {
    const first = binWith("fake.cmd");
    const second = binWith("fake.exe");
    const path = [join(first, "missing"), first, second].join(delimiter);
    expect(findOnPath("fake", path, "win32", ".EXE;.CMD")).toBe(join(first, "fake.cmd"));
  });

  it("leaves other platforms alone: no extension is appended", () => {
    const bin = binWith("fake.cmd");
    expect(findOnPath("fake", bin, "linux", ".CMD")).toBeNull();
    expect(findOnPath("fake", bin, "darwin", ".CMD")).toBeNull();
  });
});

describe("launching delegates", () => {
  it("runs a program as it is on other platforms and for .exe on Windows", () => {
    expect(resolveLaunch("/bin/tool.cmd", ["a&b"], "linux")).toEqual({ command: "/bin/tool.cmd", args: ["a&b"], windowsVerbatimArguments: false });
    expect(resolveLaunch("C:\\bin\\tool.exe", ["a&b"], "win32")).toEqual({ command: "C:\\bin\\tool.exe", args: ["a&b"], windowsVerbatimArguments: false });
  });

  it("runs a .cmd or .bat through cmd.exe /d /e:ON /v:OFF /s /c, never a shell string built from the arguments", () => {
    const launch = resolveLaunch("C:\\bin\\tool.CMD", ["a&b", "50%"], "win32", "C:\\Windows\\System32\\cmd.exe");
    expect(launch.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(launch.args.slice(0, 5)).toEqual(["/d", "/e:ON", "/v:OFF", "/s", "/c"]);
    expect(launch.args).toHaveLength(6);
    expect(launch.args[5]).toBe('""C:\\bin\\tool.CMD" "a&b" "50%%cd:~,%""');
    expect(launch.windowsVerbatimArguments).toBe(true);
    expect(resolveLaunch("C:\\bin\\tool.bat", [], "win32", "cmd.exe").command).toBe("cmd.exe");
  });

  it("quotes arguments so metacharacters, quotes, percent signs and trailing backslashes stay literal", () => {
    expect(quoteBatchArg("a&b|c<d>e^f")).toBe('"a&b|c<d>e^f"');
    expect(quoteBatchArg('say "hi"')).toBe('"say ""hi"""');
    expect(quoteBatchArg('back\\"q')).toBe('"back\\\\""q"');
    expect(quoteBatchArg("end\\")).toBe('"end\\\\"');
    expect(quoteBatchArg("%PATH%")).toBe('"%%cd:~,%PATH%%cd:~,%"');
    expect(quoteBatchArg("")).toBe('""');
  });

  it("finds cmd.exe under SystemRoot when ComSpec is not set, never by a bare name", () => {
    expect(commandProcessor({})).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(commandProcessor({ SystemRoot: "D:\\Win" })).toBe("D:\\Win\\System32\\cmd.exe");
    expect(commandProcessor({ ComSpec: "E:\\Tools\\cmd.exe", SystemRoot: "D:\\Win" })).toBe("E:\\Tools\\cmd.exe");
  });

  it("refuses a line break or NUL it cannot pass through cmd.exe", () => {
    expect(() => quoteBatchArg("one\ntwo")).toThrow(/line break/);
    expect(() => quoteBatchArg("one\rtwo")).toThrow(/line break/);
    expect(() => quoteBatchArg("one\0two")).toThrow(/line break/);
    expect(() => resolveLaunch("C:\\bin\\tool.cmd", ["x".repeat(9000)], "win32", "cmd.exe")).toThrow(/longer than cmd.exe allows/);
  });

  it("runs an npm shim as the node script or program it wraps, without cmd.exe", () => {
    const dir = tmp();
    mkdirSync(join(dir, "node_modules", "pkg", "bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "pkg", "bin", "cli.js"), "");
    writeFileSync(join(dir, "node_modules", "pkg", "bin", "cli.exe"), "");
    const shim = (target: string) => `@ECHO off\r\nSETLOCAL\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pkg\\bin\\${target}" %*\r\n`;
    writeFileSync(join(dir, "js.cmd"), shim("cli.js"));
    writeFileSync(join(dir, "native.cmd"), shim("cli.exe"));
    writeFileSync(join(dir, "gone.cmd"), shim("missing.js"));
    const js = resolveLaunch(join(dir, "js.cmd"), ["a&b"], "win32", "cmd.exe");
    expect(js.command).toBe(process.execPath);
    expect(js.args).toEqual([join(dir, "node_modules", "pkg", "bin", "cli.js"), "a&b"]);
    expect(js.windowsVerbatimArguments).toBe(false);
    expect(resolveLaunch(join(dir, "native.cmd"), ["x"], "win32", "cmd.exe")).toEqual({ command: join(dir, "node_modules", "pkg", "bin", "cli.exe"), args: ["x"], windowsVerbatimArguments: false });
    expect(resolveLaunch(join(dir, "gone.cmd"), ["x"], "win32", "cmd.exe").command).toBe("cmd.exe");
  });

  it("runs a .ps1 through powershell, by its full path under SystemRoot, with the file argument", () => {
    const powershell = "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    expect(resolveLaunch("C:\\bin\\tool.ps1", ["a b"], "win32", "cmd.exe", "D:\\Win")).toEqual({ command: powershell, args: ["-NoProfile", "-File", "C:\\bin\\tool.ps1", "a b"], windowsVerbatimArguments: false });
    expect(powershellPath("C:\\Windows")).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  it("stops Windows from looking for programs in the delegate's folder, and passes no keys", () => {
    const source = { PATH: "C:\\bin", SystemRoot: "C:\\Windows", OPENAI_API_KEY: "secret" };
    expect(delegateEnv(source, "win32")).toEqual({ PATH: "C:\\bin", SystemRoot: "C:\\Windows", NoDefaultCurrentDirectoryInExePath: "1" });
    expect(delegateEnv(source, "linux")).toEqual({ PATH: "C:\\bin", SystemRoot: "C:\\Windows" });
  });
});

function windowsRunsScripts(): boolean {
  if (!onWindows) return false;
  const policy = execFileSync(powershellPath(), ["-NoProfile", "-Command", "Get-ExecutionPolicy"], { env: delegateEnv(process.env), encoding: "utf8", windowsHide: true }).trim();
  return !["Restricted", "AllSigned"].includes(policy);
}

describe.skipIf(!onWindows)("delegates installed as shims on Windows", () => {
  function installFake(): string {
    const bin = tmp();
    writeFileSync(join(bin, "echo-argv.js"), ECHO_ARGV);
    writeFileSync(join(bin, "handmade.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0echo-argv.js" %*\r\n`);
    mkdirSync(join(bin, "node_modules", "pkg", "bin"), { recursive: true });
    writeFileSync(join(bin, "node_modules", "pkg", "bin", "cli.js"), ECHO_ARGV);
    writeFileSync(join(bin, "npmstyle.cmd"), '@ECHO off\r\nSETLOCAL\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pkg\\bin\\cli.js" %*\r\n');
    writeFileSync(join(bin, "viaps.ps1"), "[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($args)))\r\n");
    return bin;
  }

  async function runFake(command: string, args: string[], bin: string): Promise<string> {
    const saved = process.env.PATH;
    process.env.PATH = bin + delimiter + saved;
    try {
      const r = await runDelegate({ name: "fake", command, args, description: "" }, "ignored", bin);
      expect(r.code).toBe(0);
      return r.output;
    } finally {
      process.env.PATH = saved;
    }
  }

  it("finds a hand-written .cmd by name and hands it nasty arguments unchanged", async () => {
    const bin = installFake();
    expect(findOnPath("handmade", bin)).toBe(join(bin, "handmade.cmd"));
    expect(JSON.parse(await runFake("handmade", NASTY_ARGS, bin))).toEqual(NASTY_ARGS);
  });

  it("hands an npm-style shim the same nasty arguments unchanged", async () => {
    const bin = installFake();
    expect(JSON.parse(await runFake("npmstyle", NASTY_ARGS, bin))).toEqual(NASTY_ARGS);
  });

  it("substitutes the task text into a .cmd delegate without it being run as shell", async () => {
    const bin = installFake();
    const marker = join(bin, "injected.txt");
    const task = `x" & echo hacked > "${marker}" & "`;
    const saved = process.env.PATH;
    process.env.PATH = bin + delimiter + saved;
    try {
      const r = await runDelegate({ name: "fake", command: "handmade", args: ["-p", "{task}"], description: "" }, task, bin);
      expect(JSON.parse(r.output)).toEqual(["-p", task]);
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.env.PATH = saved;
    }
  });

  it.skipIf(!windowsRunsScripts())("runs a .ps1 delegate", async () => {
    const bin = installFake();
    expect(JSON.parse(await runFake("viaps.ps1", ["one", "two words"], bin))).toEqual(["one", "two words"]);
  }, 60_000);
});
