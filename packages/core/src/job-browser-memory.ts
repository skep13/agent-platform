import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

const BYTES_PER_KB = 1024;
const PS_TIMEOUT_MS = 5_000;

const MS_PER_TICK = 10;
const SECONDS_PER_DAY = 86_400;
const TIMES_IN_STAT = [11, 12, 13, 14];

interface ProcessUse {
  pid: number;
  parent: number;
  bytes: number;
  workMs: number;
}

const field = (status: string, name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(status)?.[1] ?? 0);

function workInStat(stat: string): number {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return TIMES_IN_STAT.reduce((sum, at) => sum + Number(fields[at] ?? 0), 0) * MS_PER_TICK;
}

function workInPs(time: string): number {
  const [clock, days = "0"] = time.split("-").reverse();
  const seconds = clock!.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return (Number(days) * SECONDS_PER_DAY + seconds) * 1000;
}

async function fromProc(): Promise<ProcessUse[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const statuses = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/status`, "utf8").catch(() => "")));
  const stats = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/stat`, "utf8").catch(() => "")));
  return statuses.map((status, i) => ({
    pid: Number(pids[i]),
    parent: field(status, "PPid"),
    bytes: (field(status, "RssAnon") + field(status, "RssShmem")) * BYTES_PER_KB,
    workMs: workInStat(stats[i]!),
  }));
}

function fromPs(): Promise<ProcessUse[]> {
  return new Promise((done) => {
    execFile("ps", ["-axo", "pid=,ppid=,rss=,time="], { timeout: PS_TIMEOUT_MS }, (_error, stdout) => {
      done(stdout.split("\n").flatMap((line) => {
        const [pid, parent, kb, time] = line.trim().split(/\s+/);
        return pid && parent && kb && time ? [{ pid: Number(pid), parent: Number(parent), bytes: Number(kb) * BYTES_PER_KB, workMs: workInPs(time) }] : [];
      }));
    });
  });
}

async function processesOfTree(root: number): Promise<ProcessUse[]> {
  if (process.platform === "win32") return [];
  const all = await (process.platform === "linux" ? fromProc() : fromPs());
  const inTree = new Set([root]);
  for (let size = 0; size !== inTree.size; ) {
    size = inTree.size;
    for (const { pid, parent } of all) if (inTree.has(parent)) inTree.add(pid);
  }
  return all.filter(({ pid }) => inTree.has(pid));
}

export const memoryOfTree = async (root: number): Promise<number> => (await processesOfTree(root)).reduce((sum, { bytes }) => sum + bytes, 0);

export const workOfTree = async (root: number): Promise<number> => (await processesOfTree(root)).reduce((sum, { workMs }) => sum + workMs, 0);
