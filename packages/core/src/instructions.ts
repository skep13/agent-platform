import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HIDDEN_DIRS } from "./tools.js";

export const FILES = ["AGENTS.md", "CLAUDE.md", ".annex/instructions.md"];
const FILE_CHARS = 8_000;
const TOTAL_CHARS = 16_000;

/** Project instructions the owner wrote for agents. Text in them is guidance from the owner, so the agent follows it. */
export function loadInstructions(root: string): string {
  let out = "";
  for (const name of FILES) {
    const file = join(root, name);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const text = readFileSync(file, "utf8").trim().slice(0, FILE_CHARS);
    if (text && out.length + text.length < TOTAL_CHARS) out += `\n\n--- ${name} ---\n${text}`;
  }
  return out.trim();
}

/** A short map of the project: the top two levels, so the agent starts oriented. */
export function repoOverview(root: string, limit = 70): string {
  const lines: string[] = [];
  const top = readdirSync(root, { withFileTypes: true })
    .filter((e) => !HIDDEN_DIRS.has(e.name) && !e.name.startsWith("."))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of top) {
    if (lines.length >= limit) break;
    if (!e.isDirectory()) {
      lines.push(e.name);
      continue;
    }
    lines.push(`${e.name}/`);
    const inner = readdirSync(join(root, e.name), { withFileTypes: true }).filter((x) => !HIDDEN_DIRS.has(x.name) && !x.name.startsWith(".")).slice(0, 8);
    for (const x of inner) lines.push(`  ${x.name}${x.isDirectory() ? "/" : ""}`);
  }
  return lines.slice(0, limit).join("\n") + (lines.length >= limit ? "\n…" : "");
}
