import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

const BYTES_PER_KB = 1024;
const PS_TIMEOUT_MS = 5_000;

interface ProcessMemory {
  pid: number;
  parent: number;
  bytes: number;
}

const field = (status: string, name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(status)?.[1] ?? 0);

async function fromProc(): Promise<ProcessMemory[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const statuses = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/status`, "utf8").catch(() => "")));
  return statuses.map((status, i) => ({ pid: Number(pids[i]), parent: field(status, "PPid"), bytes: (field(status, "RssAnon") + field(status, "RssShmem")) * BYTES_PER_KB }));
}

function fromPs(): Promise<ProcessMemory[]> {
  return new Promise((done) => {
    execFile("ps", ["-axo", "pid=,ppid=,rss="], { timeout: PS_TIMEOUT_MS }, (_error, stdout) => {
      done(stdout.split("\n").flatMap((line) => {
        const [pid, parent, kb] = line.trim().split(/\s+/).map(Number);
        return pid && parent !== undefined && kb !== undefined ? [{ pid, parent, bytes: kb * BYTES_PER_KB }] : [];
      }));
    });
  });
}

export async function memoryOfTree(root: number): Promise<number> {
  if (process.platform === "win32") return 0;
  const all = await (process.platform === "linux" ? fromProc() : fromPs());
  const inTree = new Set([root]);
  for (let size = 0; size !== inTree.size; ) {
    size = inTree.size;
    for (const { pid, parent } of all) if (inTree.has(parent)) inTree.add(pid);
  }
  return all.reduce((sum, { pid, bytes }) => (inTree.has(pid) ? sum + bytes : sum), 0);
}
