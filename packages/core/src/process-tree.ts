import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";

const NOT_RUNNING = "ESRCH";
const ENDED_GROUP_ON_MACOS = "EPERM";
const LIST_TIMEOUT_MS = 5000;
const LIST_MAX_BYTES = 16 * 1024 * 1024;
const MOST_PASSES = 100;

export const WORKER_MARK = "ANNEX_WORKER_RUN";

type ParentOf = Map<number, number>;

export interface ProcessTable {
  parents(): ParentOf;
  marked(mark: string): number[];
  signal(target: number, signal: NodeJS.Signals): void;
}

export interface WorkerRun {
  leader: number;
  leaderExited: boolean;
  mark?: string;
}

const processIds = (): string[] => readdirSync("/proc").filter((name) => /^\d+$/.test(name));

function parentsFromProc(): ParentOf {
  const parents: ParentOf = new Map();
  for (const name of processIds()) {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const [, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      parents.set(Number(name), Number(parent));
    } catch {
      continue;
    }
  }
  return parents;
}

function parentsFromPs(): ParentOf {
  const listed = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: LIST_TIMEOUT_MS, maxBuffer: LIST_MAX_BYTES });
  return new Map(listed.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
}

export function markedInProc(mark: string, user = process.getuid?.()): number[] {
  return processIds().filter((name) => {
    try {
      return statSync(`/proc/${name}`).uid === user && readFileSync(`/proc/${name}/environ`, "utf8").split("\0").includes(`${WORKER_MARK}=${mark}`);
    } catch {
      return false;
    }
  }).map(Number);
}

export function descendantsOf(roots: number[], parents: ParentOf): number[] {
  const family = new Set(roots);
  for (let before = 0; before !== family.size; ) {
    before = family.size;
    for (const [pid, parent] of parents) if (family.has(parent)) family.add(pid);
  }
  for (const root of roots) family.delete(root);
  return [...family];
}

function signalIfRunning(target: number, signal: NodeJS.Signals): void {
  try {
    process.kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== NOT_RUNNING) throw error;
  }
}

export function processTable(platform: NodeJS.Platform = process.platform): ProcessTable {
  const onLinux = platform === "linux";
  return { parents: onLinux ? parentsFromProc : parentsFromPs, marked: onLinux ? markedInProc : () => [], signal: signalIfRunning };
}

function killGroup(leader: number, leaderExited: boolean, table: ProcessTable): void {
  try {
    table.signal(-leader, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== ENDED_GROUP_ON_MACOS) throw error;
    if (!leaderExited) table.signal(leader, "SIGKILL");
  }
}

export function endWorkerProcesses({ leader, leaderExited, mark }: WorkerRun, table: ProcessTable = processTable()): void {
  const failures: unknown[] = [];
  const attempt = (step: () => void): void => {
    try {
      step();
    } catch (error) {
      failures.push(error);
    }
  };
  const paused = new Set<number>();
  const pauseNewcomers = (): boolean => {
    const marked = mark === undefined ? [] : table.marked(mark);
    const roots = leaderExited ? marked : [leader, ...marked];
    const newcomers = [...marked, ...descendantsOf(roots, table.parents())].filter((pid) => pid !== leader && !paused.has(pid));
    for (const pid of newcomers) {
      paused.add(pid);
      attempt(() => table.signal(pid, "SIGSTOP"));
    }
    return newcomers.length > 0;
  };
  if (!leaderExited) attempt(() => table.signal(leader, "SIGSTOP"));
  attempt(() => {
    for (let pass = 0; pauseNewcomers(); pass++) if (pass === MOST_PASSES) throw new Error("The subscription worker kept starting processes while it was being stopped; some may still run");
  });
  attempt(() => killGroup(leader, leaderExited, table));
  for (const pid of paused) {
    attempt(() => killGroup(pid, false, table));
    attempt(() => table.signal(pid, "SIGKILL"));
  }
  if (failures.length > 0) throw failures[0];
}
