import { ToolRow, type Line } from "./chat-lib";
import { plainArg, toolLook } from "./tool-look";

export type Step = Extract<Line, { kind: "tool" }>;
type Block = { at: number; steps: Step[] } | { at: number; line: Exclude<Line, Step> };

/** Puts steps that follow each other together, so a long job reads as a few sentences. */
export function blocksOf(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  lines.forEach((line, at) => {
    const last = blocks.at(-1);
    if (line.kind !== "tool") blocks.push({ at, line });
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

/** What it is doing this moment, for the line under the steps. */
export function doingNow(lines: Line[]): string {
  const running = lines.findLast((l): l is Step => l.kind === "tool" && l.running === true);
  if (running) return short(lookOf(running).doing);
  const last = lines.at(-1)?.kind;
  return last === "tool" ? "Deciding what to do next" : last === "agent" ? "Writing" : "Thinking";
}

export function Steps({ steps }: { steps: Step[] }) {
  const row = (s: Step, i: number) => <ToolRow key={i} text={s.text} output={s.output} ok={s.ok} running={s.running} />;
  if (steps.length === 1) return row(steps[0]!, 0);
  return (
    <details className="steps">
      <summary>
        <span className="steps-said">{sumUp(steps) || "Started"}</span>
        <small>{steps.length} steps</small>
      </summary>
      {steps.map(row)}
    </details>
  );
}
