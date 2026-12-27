import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fail, headTail, int, ok, str, type Tool, type ToolResult } from "@agent-platform/agents";
import type { JobContainer } from "./containers.js";

/** Commands of one chat that may go on while the agent does something else: a server it wants to try, a long build. */

const KEPT_CHARS = 400_000;
const SHOWN_CHARS = 8_000;
const MOST_AT_ONCE = 8;
const FIRST_LOOK_MS = 3_000;
const LONGEST_WAIT_S = 600;
const STOP_WAIT_MS = 3_000;
const ON_WINDOWS = process.platform === "win32";

export interface Launched {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  done?: () => void;
}

interface Job {
  id: string;
  what: string;
  child: ChildProcess;
  output: string;
  unread: string;
  ended?: string;
  code: number | null;
  exit: Promise<void>;
}

const everyJob = new Set<Job>();
let isWatchingExit = false;

function signalGroup(job: Job, signal: NodeJS.Signals): void {
  if (job.child.pid === undefined) return;
  try {
    // Windows has no groups to signal: its own tool ends a program with all it started.
    if (ON_WINDOWS) spawnSync("taskkill", ["/pid", String(job.child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else process.kill(-job.child.pid, signal);
  } catch {
    /* it has ended */
  }
}

/** Ends what a command left running after it ended itself: nobody would see it or stop it later. True when there was something. */
function endLeftovers(job: Job): boolean {
  if (ON_WINDOWS || job.child.pid === undefined) return false;
  try {
    process.kill(-job.child.pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

const LEFTOVERS_ENDED = "What it left running was stopped. To keep a program running, start it by itself, without &, with background set to true.";

const wait = (ms: number, signal?: AbortSignal): { over: Promise<void>; cancel: () => void } => {
  let cancel = (): void => undefined;
  const over = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const end = (): void => (clearTimeout(timer), signal?.removeEventListener("abort", end), resolve());
    if (signal?.aborted) end();
    else signal?.addEventListener("abort", end, { once: true });
    cancel = end;
  });
  return { over, cancel };
};

export interface StartOptions {
  what: string;
  cwd: string;
  /** How long to wait for it to end before it goes on in the background. */
  waitMs: number;
  inBackground: boolean;
  signal?: AbortSignal;
  clean: (text: string) => string;
  onStart?: (child: ChildProcess, stop: () => void) => void;
}

export class Background {
  private readonly jobs = new Map<string, Job>();
  private next = 1;
  private readonly told = new Set<string>();

  async start(launch: Launched, opts: StartOptions): Promise<ToolResult> {
    if (this.running().length >= MOST_AT_ONCE) {
      launch.done?.();
      return { ...fail(`${MOST_AT_ONCE} commands are already running. Stop one with check_command first.`), ran: false };
    }
    if (opts.signal?.aborted) {
      launch.done?.();
      return fail("Stopped.");
    }
    // A group of its own, so what it starts is stopped with it. Nothing can be typed into it.
    const child = spawn(launch.file, launch.args, { cwd: opts.cwd, env: launch.env, stdio: ["ignore", "pipe", "pipe"], detached: !ON_WINDOWS, windowsHide: true });
    let missing = false;
    const job: Job = { id: `c${this.next++}`, what: opts.what, child, output: "", unread: "", code: null, exit: Promise.resolve() };
    const take = (data: string): void => {
      job.output = keepEnds(job.output + data);
      job.unread = keepEnds(job.unread + data);
    };
    child.stdout.setEncoding("utf8").on("data", take);
    child.stderr.setEncoding("utf8").on("data", take);
    job.exit = new Promise<void>((resolve) => {
      const end = (how: string): void => {
        if (job.ended !== undefined) return;
        job.ended = endLeftovers(job) ? `${how} ${LEFTOVERS_ENDED}` : how;
        everyJob.delete(job);
        launch.done?.();
        resolve();
      };
      child.once("error", (e: NodeJS.ErrnoException) => ((missing = e.code === "ENOENT"), end(`Could not start: ${e.message}`)));
      child.once("exit", (code, signal) => {
        job.code = code;
        // What it printed last may still be on its way; something it left running may hold the pipe open for ever.
        const last = setTimeout(() => end(signal ? `Stopped by ${signal}.` : `Exit code ${code}.`), 250);
        child.once("close", () => (clearTimeout(last), end(signal ? `Stopped by ${signal}.` : `Exit code ${code}.`)));
      });
    });
    everyJob.add(job);
    if (!isWatchingExit) {
      isWatchingExit = true;
      process.once("exit", () => {
        for (const j of everyJob) signalGroup(j, "SIGKILL");
      });
    }
    opts.onStart?.(child, () => signalGroup(job, "SIGKILL"));
    const pause = wait(opts.inBackground ? FIRST_LOOK_MS : opts.waitMs, opts.signal);
    await Promise.race([job.exit, pause.over]);
    pause.cancel();
    if (missing) return { ...fail(`"${opts.what.split(/\s+/)[0]}" is not installed on this machine.`), ran: false };
    if (job.ended === undefined && opts.signal?.aborted) {
      await this.end(job);
      return fail("Stopped.");
    }
    const text = headTail(opts.clean(job.output), SHOWN_CHARS);
    job.unread = "";
    if (job.ended !== undefined) {
      if (job.code === 0) return ok([text, job.ended.includes(LEFTOVERS_ENDED) ? `[${LEFTOVERS_ENDED}]` : ""].filter(Boolean).join("\n") || "(no output)");
      return fail(`${text}\n${job.ended}`.trim());
    }
    this.jobs.set(job.id, job);
    const how = opts.inBackground ? "It is running in the background" : `It has not ended after ${Math.round(opts.waitMs / 1000)} seconds, so it goes on in the background`;
    return ok(`${text ? `${text}\n` : ""}[${how} as ${job.id}. Carry on with other work, or use check_command to wait for it, see what it prints next, or stop it.]`);
  }

  running(): { id: string; what: string }[] {
    return [...this.jobs.values()].filter((j) => j.ended === undefined).map(({ id, what }) => ({ id, what }));
  }

  /** Said once for each command that is still running when the agent thinks it is done. */
  ask(): string | null {
    const left = this.running().filter((j) => !this.told.has(j.id));
    if (!left.length) return null;
    for (const j of left) this.told.add(j.id);
    return `Still running in the background: ${left.map((j) => `${j.id} (${j.what})`).join("; ")}. If it was only for trying something, stop it with check_command. If the owner wants it to stay on, leave it and say so in your answer.`;
  }

  private async end(job: Job): Promise<void> {
    signalGroup(job, "SIGTERM");
    const pause = wait(STOP_WAIT_MS);
    await Promise.race([job.exit, pause.over]);
    pause.cancel();
    signalGroup(job, "SIGKILL");
    if (job.ended === undefined) await job.exit;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.jobs.values()].filter((j) => j.ended === undefined).map((j) => this.end(j)));
    this.jobs.clear();
  }

  async check(id: string, opts: { waitMs: number; stop: boolean; signal?: AbortSignal; clean: (text: string) => string }): Promise<ToolResult> {
    const job = this.jobs.get(id);
    if (!job) return fail(`There is no command ${id}. ${this.running().length ? `Running: ${this.running().map((j) => `${j.id} (${j.what})`).join("; ")}.` : "None is running."}`);
    if (opts.stop && job.ended === undefined) await this.end(job);
    else if (job.ended === undefined && opts.waitMs > 0) {
      const pause = wait(opts.waitMs, opts.signal);
      await Promise.race([job.exit, pause.over]);
      pause.cancel();
    }
    const text = headTail(opts.clean(job.unread), SHOWN_CHARS) || "(nothing new printed)";
    job.unread = "";
    if (job.ended === undefined) return ok(`${text}\n[${id} is still running.]`);
    this.jobs.delete(id);
    return opts.stop || job.code === 0 ? ok(`${text}\n[${id} has ended. ${job.ended}]`) : fail(`${text}\n[${id} has ended. ${job.ended}]`);
  }
}

function keepEnds(text: string): string {
  return text.length <= KEPT_CHARS ? text : `${text.slice(0, KEPT_CHARS / 4)}\n[…]\n${text.slice(-KEPT_CHARS / 2)}`;
}

export function checkCommandTool(background: Background): Tool<JobContainer> {
  return {
    spec: {
      name: "check_command",
      description: "Look at a command that is running in the background: wait for it to end, see what it printed since the last look, or stop it.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Its name, such as c1." },
          wait_seconds: { type: "integer", description: "Wait up to this long for it to end. Default 0." },
          stop: { type: "boolean", description: "Stop it." },
        },
        required: ["id"],
      },
    },
    run: (args, ctx) => background.check(str(args, "id"), { waitMs: Math.min(LONGEST_WAIT_S, Math.max(0, int(args, "wait_seconds") ?? 0)) * 1000, stop: args.stop === true, signal: ctx.signal, clean: ctx.hide ?? ((t) => t) }),
  };
}
