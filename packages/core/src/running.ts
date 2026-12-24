import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

export interface RunningCommand {
  id: string;
  what: string;
  since: string;
}

interface Started {
  what: string;
  since: string;
  isBrief: boolean;
  stop: () => void;
}

export interface Process {
  pid: number;
  parent: number;
  group: number;
  session: number;
  startedAt: number;
  startTicks: number;
  name: string;
}

export interface OwnProcess {
  pid: number;
  hasOwnUnit: boolean;
}

const OWN_UNIT = /\/annex\.service$/m;
const CONTAINER_MARKS = ["/.dockerenv", "/run/.containerenv"];
const TICKS_PER_SECOND = 100;
const START_TOLERANCE_MS = 5_000;
const MAX_WHAT_CHARS = 160;
const STOP_WAIT_MS = 5_000;
const BRIEF_WAIT_MS = 2_000;
const CHECK_EVERY_MS = 25;
const INIT = 1;
const COMMAND_MARK = "CI=1";
const SANDBOX_PROGRAM = /\/bwrap$/;

const started = new Map<string, Started>();
const sessions = new Map<number, { startedAt: number; isOfThisCore: boolean }>();
let nextId = 1;

const oneLine = (text: string): string => text.replace(/[\p{C}\s]+/gu, " ").trim();
const shorten = (text: string): string => (text.length > MAX_WHAT_CHARS ? `${text.slice(0, MAX_WHAT_CHARS - 1)}…` : text);
export const commandText = (words: readonly string[]): string => shorten(oneLine(words.join(" ")));

function note(what: string, child: ChildProcess, isBrief: boolean, stop: () => void): void {
  if (child.pid === undefined) return;
  const id = `c${nextId++}`;
  started.set(id, { what: shorten(oneLine(what)), since: new Date().toISOString(), isBrief, stop });
  child.once("exit", () => started.delete(id));
}

export const noteUnshielded = (what: string, child: ChildProcess, stop: () => void = () => stopTree(child)): void => note(what, child, false, stop);

export const noteBriefHelper = (what: string, child: ChildProcess): void => note(what, child, true, () => void child.kill("SIGTERM"));

export function noteSession(leader: number, startedAt: number, isOfThisCore: boolean): void {
  sessions.set(leader, { startedAt, isOfThisCore });
}

const orNothing = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

function readProcess(pid: number, now: { ticks: number; at: number } | null): Process | undefined {
  const text = orNothing(() => readFileSync(`/proc/${pid}/stat`, "utf8"));
  if (text === undefined) return undefined;
  const nameEnds = text.lastIndexOf(")");
  const fields = text.slice(nameEnds + 2).split(" ");
  if (fields[0] === "Z" || fields[0] === "X") return undefined;
  const startTicks = Number(fields[19]);
  const startedAt = now === null ? 0 : now.at + ((startTicks - now.ticks) * 1000) / TICKS_PER_SECOND;
  return { pid, parent: Number(fields[1]), group: Number(fields[2]), session: Number(fields[3]), startTicks, startedAt, name: text.slice(text.indexOf("(") + 1, nameEnds) };
}

function processes(): Map<number, Process> {
  const own = readProcess(process.pid, null);
  if (own === undefined) return new Map();
  const now = { ticks: own.startTicks, at: Date.now() - process.uptime() * 1000 };
  const all = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((name) => readProcess(Number(name), now) ?? []);
  return new Map(all.map((each) => [each.pid, each]));
}

function parentsOf(pid: number, all: ReadonlyMap<number, Process>): number[] {
  const parents: number[] = [];
  for (let at = all.get(pid)?.parent; at !== undefined && at > 0 && !parents.includes(at); at = all.get(at)?.parent) parents.push(at);
  return parents;
}

export interface Clues {
  hasCommandMark(pid: number): boolean;
  isInOwnUnit(pid: number): boolean;
  isSandboxed(pid: number): boolean;
}

function isOfASession(each: Process, all: ReadonlyMap<number, Process>): boolean {
  const known = sessions.get(each.session);
  if (known === undefined) return false;
  const leader = all.get(each.session);
  const isSameLeader = leader !== undefined && Math.abs(leader.startedAt - known.startedAt) <= START_TOLERANCE_MS;
  return isSameLeader || (known.isOfThisCore && leader === undefined);
}

export function leftOver(all: ReadonlyMap<number, Process>, own: OwnProcess, clues: Clues): Process[] {
  const core = all.get(own.pid);
  if (core === undefined) return [];
  const above = new Set([own.pid, ...parentsOf(own.pid, all)]);
  const isAlone = core.session === core.pid;
  const lostItsParent = (each: Process): boolean => {
    let top = each;
    for (let parent = all.get(top.parent); parent !== undefined && parent.session === core.session && !above.has(top.pid); parent = all.get(top.parent)) top = parent;
    return !above.has(top.pid);
  };
  const isEnteredFromOutside = (each: Process): boolean => {
    const top = all.get(parentsOf(each.pid, all).at(-1) ?? each.pid);
    return top !== undefined && top.pid !== INIT && top.parent === 0;
  };
  const isFromACommand = (each: Process): boolean => {
    if (own.hasOwnUnit && clues.isInOwnUnit(each.pid)) return !isEnteredFromOutside(each);
    if (each.session !== core.session || !lostItsParent(each)) return false;
    return isAlone || (each.group === core.group && clues.hasCommandMark(each.pid));
  };
  return [...all.values()].filter((each) => {
    if (above.has(each.pid) || parentsOf(each.pid, all).includes(own.pid) || clues.isSandboxed(each.pid)) return false;
    return isOfASession(each, all) || (each.startTicks >= core.startTicks && isFromACommand(each));
  });
}

const unitOf = (pid: number | "self"): string => orNothing(() => readFileSync(`/proc/${pid}/cgroup`, "utf8")) ?? "";
const namespaceOf = (pid: number | "self"): string | undefined => orNothing(() => readlinkSync(`/proc/${pid}/ns/pid`));

function cluesHere(): { own: OwnProcess; clues: Clues } {
  const [unit, namespace] = [unitOf("self"), namespaceOf("self")];
  const isInContainer = CONTAINER_MARKS.some(existsSync);
  return {
    own: { pid: process.pid, hasOwnUnit: isInContainer || OWN_UNIT.test(unit) },
    clues: {
      hasCommandMark: (pid) => (orNothing(() => readFileSync(`/proc/${pid}/environ`, "utf8")) ?? "").split("\0").includes(COMMAND_MARK),
      isInOwnUnit: (pid) => isInContainer || unitOf(pid) === unit,
      isSandboxed: (pid) => (namespaceOf(pid) ?? namespace) !== namespace || SANDBOX_PROGRAM.test(orNothing(() => readlinkSync(`/proc/${pid}/exe`)) ?? ""),
    },
  };
}

function leftOverHere(): Process[] {
  if (process.platform !== "linux") return [];
  const { own, clues } = cluesHere();
  return leftOver(processes(), own, clues);
}

function commandLine({ pid, name }: Process): string {
  const words = (orNothing(() => readFileSync(`/proc/${pid}/cmdline`, "utf8")) ?? "").split("\0").filter(Boolean);
  return commandText(words.length ? words : [name]);
}

export function runningUnshielded(): RunningCommand[] {
  const known = [...started].filter(([, { isBrief }]) => !isBrief).map(([id, { what, since }]) => ({ id, what, since }));
  const left = leftOverHere().map((each) => ({ id: `p${each.pid}-${each.startTicks}`, what: `left in the background: ${commandLine(each)} (process ${each.pid})`, since: new Date(each.startedAt).toISOString() }));
  return [...known, ...left];
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}

export function stopTree(child: ChildProcess): void {
  const all = process.platform === "linux" ? processes() : new Map<number, Process>();
  const below = [...all.keys()].filter((pid) => parentsOf(pid, all).includes(child.pid!));
  child.kill("SIGKILL");
  below.forEach(kill);
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
const isBriefHelperRunning = (): boolean => [...started.values()].some(({ isBrief }) => isBrief);

export async function briefHelpersDone(): Promise<void> {
  const deadline = Date.now() + BRIEF_WAIT_MS;
  while (isBriefHelperRunning()) {
    if (Date.now() > deadline) [...started.values()].filter(({ isBrief }) => isBrief).forEach(({ stop }) => stop());
    if (Date.now() > deadline + STOP_WAIT_MS) throw new StillRunning("One of the core's own git commands does not end. No secret was stored. Try again later.");
    await pause();
  }
}

export class StillRunning extends Error {}

export async function stopUnshielded(): Promise<void> {
  const deadline = Date.now() + STOP_WAIT_MS;
  while (runningUnshielded().length || isBriefHelperRunning()) {
    if (Date.now() > deadline) throw new StillRunning(`Not everything could be stopped: ${runningUnshielded().map(({ what }) => what).join("; ") || "one of the core's own git commands"}. No secret was stored.`);
    for (const { stop, isBrief } of [...started.values()]) if (!isBrief) stop();
    for (const { pid } of leftOverHere()) kill(pid);
    await pause();
  }
}
