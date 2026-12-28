import { useEffect, useRef } from "react";
import { Answer, ToolRow, type Line } from "./chat-lib";
import { plainArg, toolLook } from "./tool-look";

export type Step = Extract<Line, { kind: "tool" }>;
export type Thought = Extract<Line, { kind: "thinking" }>;
type Doing = Step | Thought;
type Block = { at: number; steps: Doing[] } | { at: number; line: Exclude<Line, Doing> };

/** Puts steps that follow each other together, with the thinking between them, so a long job reads as a few sentences. */
export function blocksOf(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  lines.forEach((line, at) => {
    const last = blocks.at(-1);
    if (line.kind !== "tool" && line.kind !== "thinking") blocks.push({ at, line });
    else if (last && "steps" in last) last.steps.push(line);
    else blocks.push({ at, steps: [line] });
  });
  return blocks;
}

const split = (text: string): [string, string] => {
  const [name = "", ...rest] = text.split(" ");
  return [name, rest.join(" ")];
};
const lookOf = (step: Step) => toolLook(...split(step.text));
const short = (text: string) => (text.length > 48 ? `${text.slice(0, 47)}…` : text);
const fileName = (path: string) => path.split("/").pop() || path;

/** Names one or two things, and counts more. */
const named = (did: string, things: string[], many: string) => {
  const each = [...new Set(things.filter(Boolean))];
  return each.length && each.length <= 2 ? `${did} ${each.map(short).join(" and ")}` : `${did} ${each.length || things.length} ${many}`;
};

/** What the finished steps come to, in one sentence: "Read 3 files, changed budget.py, ran the tests". */
export function sumUp(steps: Step[]): string {
  const done = steps.filter((s) => !s.running);
  const of = (...names: string[]) => done.filter((s) => names.includes(split(s.text)[0])).map((s) => plainArg(split(s.text)[1]));
  const read = of("read_file"), changed = of("edit_file", "write_file"), ran = of("run_command");
  const parts: string[] = [];
  if (of("list_files", "find_files", "search_text").length) parts.push("looked through the files");
  if (read.length) parts.push(named("read", read.map(fileName), "files"));
  if (changed.length) parts.push(named("changed", changed.map(fileName), "files"));
  if (ran.length) parts.push(ran.length === 1 && ran[0] ? `ran ${short(ran[0])}` : `ran ${ran.length === 1 ? "a command" : `${ran.length} commands`}`);
  const known = ["read_file", "edit_file", "write_file", "run_command", "list_files", "find_files", "search_text"];
  const others = [...new Set(done.filter((s) => !known.includes(split(s.text)[0])).map((s) => lookOf(s).done))];
  if (others.length > 2) parts.push(`did ${others.length} other things`);
  else parts.push(...others.map((o) => short(o[0]!.toLowerCase() + o.slice(1))));
  const failed = done.filter((s) => s.ok === false).length;
  if (failed) parts.push(`${failed} ${failed === 1 ? "step" : "steps"} didn't work`);
  const said = parts.join(", ");
  return said && said[0]!.toUpperCase() + said.slice(1);
}

/** "12 seconds", "3 minutes". */
const spell = (seconds: number): string => {
  const [n, unit] = seconds < 90 ? [Math.max(1, seconds), "second"] : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};

/** "Thought for 12 seconds, read 3 files": the one line that finished work folds into. */
export function headline(doings: Doing[]): string {
  const thoughts = doings.filter((d): d is Thought => d.kind === "thinking" && !d.running);
  const seconds = thoughts.reduce((n, t) => n + (t.seconds ?? 0), 0);
  const did = sumUp(doings.filter((d): d is Step => d.kind === "tool"));
  if (!thoughts.length) return did;
  const thought = `Thought${seconds ? ` for ${spell(seconds)}` : ""}`;
  return did ? `${thought}, ${did[0]!.toLowerCase()}${did.slice(1)}` : thought;
}

/** Adds what just came to the thinking that is going on, or starts a new one. */
export function thinkOn(lines: Line[], delta: string): Line[] {
  const last = lines.at(-1);
  return last?.kind === "thinking" && last.running ? [...lines.slice(0, -1), { ...last, text: last.text + delta }] : [...lines, { kind: "thinking", text: delta, running: true }];
}

/** The thinking is over. Without `seconds` it was cut off. */
export const thoughtOver = (lines: Line[], seconds?: number): Line[] =>
  lines.some((l) => l.kind === "thinking" && l.running) ? lines.map((l) => (l.kind === "thinking" && l.running ? { kind: "thinking", text: l.text, ...(seconds ? { seconds } : {}) } : l)) : lines;

/** What it is doing this moment, for the line under the steps. */
export function doingNow(lines: Line[]): string {
  const running = lines.findLast((l): l is Step => l.kind === "tool" && l.running === true);
  if (running) return short(lookOf(running).doing);
  const last = lines.at(-1)?.kind;
  return last === "tool" ? "Deciding what to do next" : last === "agent" ? "Writing" : "Thinking";
}

/** Thinking while it goes on: open, and kept at its newest line. */
function LiveThought({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise from scrollTo, which React would call as a clean-up.
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [text]);
  return (
    <details className="steps thought" open>
      <summary>
        <span className="steps-said">Thinking it through</span>
      </summary>
      <div ref={box} className="thought-text growing">
        <Answer text={text} />
      </div>
    </details>
  );
}

const ThoughtText = ({ text }: { text: string }) => (
  <div className="thought-text">
    <Answer text={text} />
  </div>
);

/** What it did and thought, folded into one line. The thinking that is going on stays open below. */
export function Steps({ steps }: { steps: Doing[] }) {
  const last = steps.at(-1);
  const live = last?.kind === "thinking" && last.running ? last : undefined;
  const past = live ? steps.slice(0, -1) : steps;
  const only = past.length === 1 ? past[0]! : undefined;
  const count = past.filter((s) => s.kind === "tool").length;
  const row = (s: Doing, i: number) => (s.kind === "thinking" ? <ThoughtText key={i} text={s.text} /> : <ToolRow key={i} text={s.text} output={s.output} ok={s.ok} running={s.running} />);
  return (
    <>
      {only?.kind === "tool"
        ? row(only, 0)
        : past.length > 0 && (
            <details className="steps">
              <summary>
                <span className="steps-said">{headline(past) || "Started"}</span>
                {count > 1 && <small>{count} steps</small>}
              </summary>
              {past.map(row)}
            </details>
          )}
      {live && <LiveThought text={live.text} />}
    </>
  );
}
