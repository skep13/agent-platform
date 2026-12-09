import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * A command-line agent the person already has signed in, such as Claude Code. Running a task
 * through it uses their own subscription the way the vendor intends: through their own app, in
 * their own login. Tether never sees or copies those credentials.
 */
export interface DelegateSpec {
  name: string;
  command: string;
  /** Arguments, with {task} replaced by the task text. */
  args: string[];
  description: string;
}

export const BUILT_IN_DELEGATES: DelegateSpec[] = [
  {
    name: "claude",
    command: "claude",
    args: ["-p", "{task}", "--permission-mode", "acceptEdits", "--output-format", "text"],
    description: "Claude Code, with your own Claude sign-in. It edits files in the worktree.",
  },
];

export function findOnPath(command: string, path = process.env.PATH ?? ""): string | null {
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

/** Delegates whose command is installed. */
export function availableDelegates(specs: DelegateSpec[] = BUILT_IN_DELEGATES, path?: string): DelegateSpec[] {
  return specs.filter((s) => findOnPath(s.command, path) !== null);
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "SHELL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "SystemRoot"];

export interface DelegateResult {
  output: string;
  code: number | null;
}

/** Runs the delegate on a task inside the worktree. Our own API keys are not passed to it. */
export function runDelegate(spec: DelegateSpec, task: string, cwd: string, opts: { signal?: AbortSignal; onText?: (t: string) => void; timeoutMs?: number } = {}): Promise<DelegateResult> {
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = {};
    for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
    const child = spawn(spec.command, spec.args.map((a) => a.split("{task}").join(task)), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
      reject(new Error(`Could not start ${spec.command}: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ output: output.trim(), code });
    });
  });
}
