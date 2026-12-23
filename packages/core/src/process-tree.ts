import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const NOT_RUNNING = "ESRCH";
const LIST_TIMEOUT_MS = 5000;
const LIST_MAX_BYTES = 16 * 1024 * 1024;

type ParentOf = Map<number, number>;

function parentsFromProc(): ParentOf {
  const parents: ParentOf = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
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

export function descendantsOf(root: number, platform: NodeJS.Platform = process.platform): number[] {
  const parents = platform === "linux" ? parentsFromProc() : parentsFromPs();
  const family = new Set([root]);
  for (let before = 0; before !== family.size; ) {
    before = family.size;
    for (const [pid, parent] of parents) if (family.has(parent)) family.add(pid);
  }
  family.delete(root);
  return [...family];
}

function signalIfRunning(target: number, signal: NodeJS.Signals): void {
  try {
    process.kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== NOT_RUNNING) throw error;
  }
}

export function killGroup(leader: number): void {
  signalIfRunning(-leader, "SIGKILL");
}

function pauseWithDescendants(root: number): number[] {
  signalIfRunning(root, "SIGSTOP");
  const paused = new Set<number>();
  for (;;) {
    const started = descendantsOf(root).filter((pid) => !paused.has(pid));
    if (started.length === 0) return [...paused];
    for (const pid of started) {
      paused.add(pid);
      signalIfRunning(pid, "SIGSTOP");
    }
  }
}

export function killGroupAndDescendants(leader: number): void {
  const failures: unknown[] = [];
  const attempt = <T>(step: () => T): T | undefined => {
    try {
      return step();
    } catch (error) {
      failures.push(error);
      return undefined;
    }
  };
  const descendants = attempt(() => pauseWithDescendants(leader)) ?? attempt(() => descendantsOf(leader)) ?? [];
  attempt(() => killGroup(leader));
  for (const pid of descendants) {
    attempt(() => killGroup(pid));
    attempt(() => signalIfRunning(pid, "SIGKILL"));
  }
  if (failures.length > 0) throw failures[0];
}
