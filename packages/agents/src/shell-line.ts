import { classifyCommand, type CommandPolicy } from "./commands.js";

/** Whole lines for a shell. A line made only of programs a job may run anyway needs no more care than each of them alone. */

export const asShell = (line: string): string => `sh -c '${line.replaceAll("'", `'"'"'`)}'`;

/** Only text goes in and out of these, and only with what `python3` could do as well. */
const TEXT_PROGRAMS = new Set(["echo", "printf", "sort", "uniq", "cut", "tr", "nl", "paste", "comm", "diff", "cmp", "jq", "pwd", "date", "basename", "dirname", "true", "test", "stat", "du", "file"]);
/** What a shell would fill in, run or start by itself. A line with one of these is shown to whoever decides. */
const FILLED_IN = /[$`\\(){}!~\n\r]/;
const QUIET = /^(2>&1|[12]?>>?\s*\/dev\/null)/;
const INTO_A_FILE = /^>>?\s*([\w][\w.-]*(?:\/[\w][\w.-]*)*)(?=\s|$|[;|&])/;

function partsOf(line: string): string[] | null {
  const commands: string[] = [];
  let part = "";
  let quote = "";
  for (let i = 0; i < line.length; ) {
    const ch = line[i]!;
    if (quote) {
      if (quote === '"' && /[$`\\!]/.test(ch)) return null;
      if (ch === quote) quote = "";
      part += ch;
      i++;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      part += ch;
      i++;
    } else if (FILLED_IN.test(ch) || ch === "<" || ch === "#") {
      return null;
    } else if (ch === ">" || (/\d/.test(ch) && line[i + 1] === ">" && /^\s?$/.test(line[i - 1] ?? ""))) {
      const found = QUIET.exec(line.slice(i)) ?? INTO_A_FILE.exec(line.slice(i));
      if (!found) return null;
      i += found[0].length;
      part += " ";
    } else if (line.startsWith("&&", i) || line.startsWith("||", i)) {
      commands.push(part);
      part = "";
      i += 2;
    } else if (ch === "&") {
      return null;
    } else if (ch === "|" || ch === ";") {
      commands.push(part);
      part = "";
      i++;
    } else {
      part += ch;
      i++;
    }
  }
  if (quote) return null;
  commands.push(part);
  const said = commands.map((c) => c.trim());
  return said.every(Boolean) ? said : null;
}

/** True when every program in the line is one the policy lets run by itself, inside the folder. Git goes its own guarded way, so a line with git in it does not count. */
export function isOrdinaryLine(line: string, policy: CommandPolicy): boolean {
  const parts = partsOf(line);
  if (!parts) return false;
  return parts.every((command) => {
    const allow = { ...policy.allow, ...Object.fromEntries([...TEXT_PROGRAMS, "cd"].map((p) => [p, true as const])) };
    try {
      const { words, reason } = classifyCommand(command, { allow });
      if (words[0] === "git") return false;
      if (words[0] === "cd") return words.length === 2 && !words[1]!.startsWith("-");
      return reason === null;
    } catch {
      return false;
    }
  });
}
