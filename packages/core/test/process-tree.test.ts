import { describe, expect, it } from "vitest";
import { descendantsOf, endWorkerProcesses, type ProcessTable } from "../src/process-tree.js";

const LEADER = 100;
const MARK = "this-run";

interface Entry { parent: number; group: number; marked?: boolean; protected?: boolean; forks?: () => void }

class PretendProcesses implements ProcessTable {
  private entries = new Map<number, Entry>();
  private frozen = new Set<number>();
  listingFails = false;

  constructor(entries: Record<number, Entry>) {
    for (const [pid, entry] of Object.entries(entries)) this.start(Number(pid), entry);
  }

  start(pid: number, entry: Entry): void {
    this.entries.set(pid, entry);
  }

  running(): number[] {
    return [...this.entries.keys()];
  }

  parents(): Map<number, number> {
    if (this.listingFails) throw new Error("no list");
    const listed = new Map([...this.entries].map(([pid, { parent }]) => [pid, parent]));
    for (const [pid, { forks }] of [...this.entries]) if (!this.frozen.has(pid)) forks?.();
    return listed;
  }

  marked(mark: string): number[] {
    return mark === MARK ? [...this.entries].filter(([, entry]) => entry.marked).map(([pid]) => pid) : [];
  }

  signal(target: number, signal: NodeJS.Signals): void {
    const reached = [...this.entries].filter(([pid, { group }]) => (target < 0 ? group === -target : pid === target));
    if (reached.some(([, entry]) => entry.protected)) throw new Error("not permitted");
    for (const [pid] of reached) {
      if (signal === "SIGSTOP") this.frozen.add(pid);
      else this.entries.delete(pid);
    }
  }
}

class GroupsAsOnMacos extends PretendProcesses {
  override signal(target: number, signal: NodeJS.Signals): void {
    if (target < 0) throw Object.assign(new Error("group not permitted"), { code: "EPERM" });
    super.signal(target, signal);
  }
}

const end = (table: PretendProcesses, leaderExited = false) => endWorkerProcesses({ leader: LEADER, leaderExited, mark: MARK }, table);

describe("ending a worker's processes", () => {
  it("pauses the worker first, so it starts nothing behind the list", () => {
    const table: PretendProcesses = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER, forks: () => table.start(200 + table.running().length, { parent: LEADER, group: 200 + table.running().length }) } });
    expect(() => end(table)).not.toThrow();
    expect(table.running()).toEqual([]);
  });

  it("pauses what the worker started, and looks again for what that started meanwhile", () => {
    let next = 201;
    const table: PretendProcesses = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 200: { parent: LEADER, group: 200, forks: () => table.start(next, { parent: 200, group: next++ }) } });
    expect(() => end(table)).not.toThrow();
    expect(next).toBe(202);
    expect(table.running()).toEqual([]);
  });

  it("gives up looking, and says so, when each process starts another as fast as it is found", () => {
    let next = 201;
    const relay = (): Entry => ({ parent: LEADER, group: next, forks: () => table.start(next, { ...relay(), group: next++ }) });
    const table: PretendProcesses = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 200: relay() });
    expect(() => end(table)).toThrow(/kept starting processes/);
  });

  it("ends the orphans in the group of a process it found", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 200: { parent: LEADER, group: 200 }, 202: { parent: 1, group: 200 } });
    end(table);
    expect(table.running()).toEqual([]);
  });

  it("ends a process whose group leader is gone, as the last command of a pipeline", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 201: { parent: LEADER, group: 200 } });
    end(table);
    expect(table.running()).toEqual([]);
  });

  it("ends a process that left the tree by its mark, with what that started, and nothing else", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 300: { parent: 1, group: 300, marked: true }, 301: { parent: 300, group: 301 }, 400: { parent: 1, group: 400 } });
    end(table);
    expect(table.running()).toEqual([400]);
  });

  it("does not follow the worker's number once it has exited, since another program may have it", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: 7 }, 200: { parent: LEADER, group: 200 }, 300: { parent: 1, group: 300, marked: true } });
    end(table, true);
    expect(table.running()).toEqual([LEADER, 200]);
  });

  it("ends the rest and reports the failure when one process may not be signalled", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 200: { parent: LEADER, group: 200, protected: true }, 201: { parent: LEADER, group: 201 } });
    expect(() => end(table)).toThrow("not permitted");
    expect(table.running()).toEqual([200]);
  });

  it("takes a refusal for a group whose processes have all just ended, as macOS gives, for what it is", () => {
    expect(() => end(new GroupsAsOnMacos({}), true)).not.toThrow();
  });

  it("ends the worker and its processes one by one when macOS refuses the group", () => {
    const table = new GroupsAsOnMacos({ [LEADER]: { parent: 1, group: LEADER }, 200: { parent: LEADER, group: 200 } });
    expect(() => end(table)).not.toThrow();
    expect(table.running()).toEqual([]);
  });

  it("reports the refusal when the worker itself may not be ended either", () => {
    const table = new GroupsAsOnMacos({ [LEADER]: { parent: 1, group: LEADER, protected: true } });
    expect(() => end(table)).toThrow("not permitted");
    expect(table.running()).toEqual([LEADER]);
  });

  it("still ends the worker's own group and reports the failure when processes cannot be listed", () => {
    const table = new PretendProcesses({ [LEADER]: { parent: 1, group: LEADER }, 101: { parent: LEADER, group: LEADER } });
    table.listingFails = true;
    expect(() => end(table)).toThrow("no list");
    expect(table.running()).toEqual([]);
  });

  it("finds the whole tree whatever order the processes are listed in", () => {
    expect(descendantsOf([LEADER], new Map([[3, 2], [2, 1000], [1000, LEADER], [5, 4]])).sort()).toEqual([1000, 2, 3]);
  });
});
