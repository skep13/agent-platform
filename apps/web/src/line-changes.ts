const AROUND = 2;

/** What changed between two short texts, line by line, in the form a patch has. Unchanged stretches are cut short. */
export function lineChanges(before: string, after: string): string {
  const a = before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  // same[i][j]: how many lines the rest of both, from i and j on, can keep.
  const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i]![j] = a[i] === b[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) (lines.push(` ${a[i++]}`), j++);
    else if (i < a.length && (j === b.length || same[i + 1]![j]! >= same[i]![j + 1]!)) lines.push(`-${a[i++]}`);
    else lines.push(`+${b[j++]}`);
  }
  const isNear = (at: number) => lines.slice(Math.max(0, at - AROUND), at + AROUND + 1).some((l) => !l.startsWith(" "));
  const out: string[] = [];
  lines.forEach((line, at) => {
    if (isNear(at)) out.push(line);
    else if (out.at(-1) !== "@@") out.push("@@");
  });
  return out.join("\n");
}
