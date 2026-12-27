import { CheckWatch, type CheckReport } from "./harness.js";
import type { TodoItem } from "./tools-extra.js";

/** What a turn came to, from what was seen to happen and not from what the model said. In plain words, for every client to show as it is. */
export interface TurnFacts {
  parts: string[];
  /** Something is left: a check that failed, or steps that were not done. */
  isOpen: boolean;
}

export interface SeenStep {
  tool?: string;
  args?: Record<string, unknown>;
  ok: boolean;
  output?: string;
}

const COMMAND_CHARS = 60;
const short = (text: string): string => (text.length > COMMAND_CHARS ? `${text.slice(0, COMMAND_CHARS - 1)}…` : text);
const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

export function timeTaken(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * A whole shell line, as Claude and Codex run them, as the plain commands whose result is known. The result of
 * "npm test | tail" is that of tail, so such a line says nothing about the tests.
 */
export function knownResults(line: string, ok: boolean): { command: string; ok: boolean }[] {
  const wrapped = /^\S*\b(?:ba|z)?sh -l?c (['"])([\s\S]*)\1$/.exec(line.trim());
  const plain = (wrapped ? wrapped[2]! : line).replace(/\s*2>&1\s*$/, "").trim();
  const parts = plain.split("&&").map((part) => part.trim()).filter(Boolean);
  if (parts.some((part) => /[|;&\n`]|\$\(/.test(part))) return [{ command: "(shell line)", ok }];
  const doing = parts.filter((part) => !/^cd\s/.test(part));
  // When one of several failed, it isn't known which.
  return ok || doing.length === 1 ? doing.map((command) => ({ command, ok })) : [{ command: "(shell line)", ok }];
}

export class TurnWatch {
  private readonly from = Date.now();
  private readonly watch = new CheckWatch();
  private readonly touched = new Set<string>();
  private commands = 0;
  /** The list was changed in this turn. An older one says nothing about it. */
  isListed = false;

  /** `shell`: its commands are whole shell lines, and files may change through them. */
  constructor(private readonly shell = false) {}

  note({ tool = "", args = {}, ok, output }: SeenStep): void {
    if (tool === "run_command") this.commands++;
    if ((tool === "edit_file" || tool === "write_file") && ok && typeof args.path === "string") this.touched.add(args.path);
    if (!this.shell || tool !== "run_command") return this.watch.note(tool, args, ok, output);
    for (const known of knownResults(String(args.command ?? ""), ok)) this.watch.note(tool, { command: known.command }, known.ok, output);
  }

  /** The last check of the project that ran. Null when there was none, or when its result isn't known. */
  ran(): CheckReport | null {
    return this.watch.ran();
  }

  private checked(): { said: string; isOpen: boolean } | null {
    const report = this.watch.report() ?? this.watch.ran();
    if (report?.state === "passed" && report.command) return { said: `${short(report.command)} passed`, isOpen: false };
    if (report?.state === "failed" && report.command) return { said: `${short(report.command)} failed`, isOpen: true };
    // A shell line that wasn't understood may have been the check.
    if (!report || this.shell) return null;
    if (report.state === "unknown") return { said: `${short(report.command ?? "")} ${report.was}, before the last change`, isOpen: true };
    return { said: "no check run", isOpen: true };
  }

  /** `files`: how many changed, when the working copy can tell. Null for a turn that only talked. */
  facts(list: readonly TodoItem[], files = this.touched.size): TurnFacts | null {
    const todos = this.isListed ? list : [];
    const checked = this.checked();
    const done = todos.filter((t) => t.status === "done").length;
    const parts = [
      ...(files ? [`${count(files, "file")} changed`] : []),
      ...(checked ? [checked.said] : []),
      ...(!checked && !files && this.commands ? [`${count(this.commands, "command")} run`] : []),
      ...(todos.length ? [done === todos.length ? `all ${count(done, "step")} done` : `${done} of ${count(todos.length, "step")} done`] : []),
    ];
    if (!parts.length) return null;
    return { parts: [...parts, timeTaken(Date.now() - this.from)], isOpen: checked?.isOpen === true || done < todos.length };
  }
}
