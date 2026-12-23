import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, win32 } from "node:path";
import { commandsNeedShield, shield } from "./jail.js";
import { noteUnshielded } from "./running.js";

/**
 * A command-line agent the person already has signed in, such as Claude Code. Running a task
 * through it uses their own subscription the way the vendor intends: through their own app, in
 * their own login. Annex never sees or copies those credentials.
 */
export interface DelegateSpec {
  name: string;
  command: string;
  /** Arguments, with {task} replaced by the task text. */
  args: string[];
  description: string;
  hasOwnSignIn?: boolean;
}

export const NO_DELEGATE = "It needs its own sign-in, and while a secret is stored no agent's command can see one. Use another worker, or remove the stored secrets first (annex secrets).";

export const BUILT_IN_DELEGATES: DelegateSpec[] = [
  {
    name: "claude",
    command: "claude",
    args: ["-p", "{task}", "--permission-mode", "acceptEdits", "--output-format", "text"],
    description: "Claude Code, with your own Claude sign-in. It edits files in the worktree.",
    hasOwnSignIn: true,
  },
];

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const NODE_SCRIPT_EXTENSIONS = [".js", ".mjs", ".cjs"];
const NATIVE_EXTENSIONS = [".exe", ".com"];
const NPM_SHIM_TARGET = /"%~?dp0%?\\([^"\r\n]+)"\s+%\*/;
const CMD_LINE_LIMIT = 8191;
const CMD_SWITCHES = ["/d", "/e:ON", "/v:OFF", "/s", "/c"];
const DEFAULT_SYSTEM_ROOT = "C:\\Windows";
const POWERSHELL_UNDER_SYSTEM_ROOT = ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"];
const CMD_UNDER_SYSTEM_ROOT = ["System32", "cmd.exe"];

function pathExtensions(pathext: string | undefined): string[] {
  const list = (pathext || DEFAULT_PATHEXT).split(";").filter((e) => e.length > 0);
  return list.length > 0 ? list : DEFAULT_PATHEXT.split(";");
}

function findOnWindowsPath(command: string, path: string, pathext: string | undefined): string | null {
  const extensions = pathExtensions(pathext);
  const hasListedExtension = extensions.some((e) => command.toLowerCase().endsWith(e.toLowerCase()));
  const wanted = (hasListedExtension ? [command] : []).concat(extensions.map((e) => command + e)).map((n) => n.toLowerCase());
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    const lowered = new Map(entries.map((name) => [name.toLowerCase(), name]));
    for (const name of wanted) {
      const actual = lowered.get(name);
      if (actual) return join(dir, actual);
    }
  }
  return null;
}

export function findOnPath(command: string, path = process.env.PATH ?? "", platform: NodeJS.Platform = process.platform, pathext: string | undefined = process.env.PATHEXT): string | null {
  if (platform === "win32") {
    const withExtension = findOnWindowsPath(command, path, pathext);
    if (withExtension) return withExtension;
  }
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, command);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* not here */
    }
  }
  return null;
}

export interface Launch {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

function extensionOf(file: string): string {
  const dot = file.lastIndexOf(".");
  return dot < 0 ? "" : file.slice(dot).toLowerCase();
}

export function quoteBatchArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) throw new Error("A line break or NUL in an argument cannot be passed through a .cmd or .bat file; install the program as an .exe or an npm shim");
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes += 1;
    } else {
      if (ch === '"') out += "\\".repeat(backslashes) + '"';
      else if (ch === "%") out += "%%cd:~,";
      backslashes = 0;
    }
    out += ch;
  }
  return out + "\\".repeat(backslashes) + '"';
}

function resolveNpmShim(shim: string, args: string[]): Launch | null {
  let text: string;
  try {
    text = readFileSync(shim, "utf8");
  } catch {
    return null;
  }
  const relative = NPM_SHIM_TARGET.exec(text)?.[1];
  if (!relative) return null;
  const target = join(dirname(shim), ...relative.split("\\"));
  if (!existsSync(target)) return null;
  const extension = extensionOf(target);
  if (NODE_SCRIPT_EXTENSIONS.includes(extension)) return { command: process.execPath, args: [target, ...args], windowsVerbatimArguments: false };
  if (NATIVE_EXTENSIONS.includes(extension)) return { command: target, args, windowsVerbatimArguments: false };
  return null;
}

function cmdLaunch(script: string, args: string[], comspec: string): Launch {
  const line = `"${[script, ...args].map(quoteBatchArg).join(" ")}"`;
  if (line.length > CMD_LINE_LIMIT) throw new Error(`The command line for ${script} is longer than cmd.exe allows (${CMD_LINE_LIMIT} characters)`);
  return { command: comspec, args: [...CMD_SWITCHES, line], windowsVerbatimArguments: true };
}

export function powershellPath(systemRoot: string = process.env.SystemRoot || DEFAULT_SYSTEM_ROOT): string {
  return win32.join(systemRoot, ...POWERSHELL_UNDER_SYSTEM_ROOT);
}

export function commandProcessor(env: NodeJS.ProcessEnv = process.env): string {
  return env.ComSpec || win32.join(env.SystemRoot || DEFAULT_SYSTEM_ROOT, ...CMD_UNDER_SYSTEM_ROOT);
}

export function resolveLaunch(file: string, args: string[], platform: NodeJS.Platform = process.platform, comspec: string = commandProcessor(), systemRoot?: string): Launch {
  const plain: Launch = { command: file, args, windowsVerbatimArguments: false };
  if (platform !== "win32") return plain;
  const extension = extensionOf(file);
  if (extension === ".ps1") return { command: powershellPath(systemRoot), args: ["-NoProfile", "-File", file, ...args], windowsVerbatimArguments: false };
  if (extension !== ".cmd" && extension !== ".bat") return plain;
  return resolveNpmShim(file, args) ?? cmdLaunch(file, args, comspec);
}

function locateCommand(command: string, path: string): string {
  if (process.platform !== "win32") return command;
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) return command;
  return findOnPath(command, path) ?? command;
}

/** Delegates whose command is installed. */
export function availableDelegates(specs: DelegateSpec[] = BUILT_IN_DELEGATES, path?: string): DelegateSpec[] {
  return specs.filter((s) => findOnPath(s.command, path) !== null);
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "SHELL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "SystemRoot", "ComSpec", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HOMEDRIVE", "HOMEPATH", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

export function delegateEnv(source: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) if (source[k]) env[k] = source[k]!;
  if (platform === "win32") env.NoDefaultCurrentDirectoryInExePath = "1";
  return env;
}

export interface DelegateResult {
  output: string;
  code: number | null;
}

/** Runs the delegate on a task inside the worktree. Our own API keys are not passed to it. */
export function runDelegate(spec: DelegateSpec, task: string, cwd: string, opts: { signal?: AbortSignal; onText?: (t: string) => void; timeoutMs?: number } = {}): Promise<DelegateResult> {
  return new Promise((resolve, reject) => {
    if (spec.hasOwnSignIn && commandsNeedShield()) throw new Error(`${spec.name} was not started. ${NO_DELEGATE}`);
    const env = delegateEnv(process.env);
    const direct = resolveLaunch(locateCommand(spec.command, env.PATH ?? ""), spec.args.map((a) => a.split("{task}").join(task)));
    const shielded = commandsNeedShield() ? shield(direct.command, direct.args, cwd) : null;
    const launch = shielded ? { ...direct, command: shielded.file, args: shielded.args } : direct;
    const child = spawn(launch.command, launch.args, { cwd, env: { ...env, ...shielded?.env }, stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: launch.windowsVerbatimArguments });
    if (shielded === null) noteUnshielded(`${spec.name}: ${task}`, child);
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 20 * 60_000);
    const onAbort = () => child.kill("SIGKILL");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d: Buffer) => {
      const t = d.toString("utf8");
      output += t;
      opts.onText?.(t);
    });
    child.stderr.on("data", (d: Buffer) => (output += d.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      shielded?.done();
      reject(new Error(`Could not start ${spec.command}: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      shielded?.done();
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ output: output.trim(), code });
    });
  });
}
