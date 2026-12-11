import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listPending, listSkills, MEMORY_MAX, proposeSkill, readMemory, writeMemory } from "./knowledge.js";

/**
 * Brings a Hermes Agent setup over, so Cteno can replace it:
 * - memories (memories/MEMORY.md and USER.md, entries split by "§") become remembered notes;
 * - skills Hermes or its owner wrote (not the ones Hermes ships) wait under Skills for approval;
 * - scheduled jobs are listed, to set up again, because their prompts may assume Hermes' tools.
 * Nothing is deleted from Hermes.
 */
export interface HermesImport {
  notes: number;
  notesSkipped: number;
  skills: string[];
  skillsSkipped: string[];
  jobs: string[];
}

const NOTE_MAX = 300;
const MAX_DEPTH = 4;
/** The owner asked for the import, so more may wait for approval than the agent may propose. */
const IMPORT_LIMIT = 200;

function entries(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split(/\n?^§$\n?/m)
    .map((e) => e.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function skillFiles(dir: string, depth = 0): string[] {
  if (depth > MAX_DEPTH || !existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...skillFiles(full, depth + 1));
    else if (e.name === "SKILL.md") out.push(full);
  }
  return out;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 49);

export function importHermes(src: string, home: string): HermesImport {
  if (!existsSync(src) || !statSync(src).isDirectory()) throw new Error(`No Hermes folder at ${src}.`);
  const report: HermesImport = { notes: 0, notesSkipped: 0, skills: [], skillsSkipped: [], jobs: [] };

  // memories
  let memory = readMemory(home);
  const known = new Set(memory.split("\n").map((l) => l.replace(/^-\s*/, "").trim().toLowerCase()));
  for (const [file, prefix] of [["USER.md", "About the owner: "], ["MEMORY.md", ""]] as const) {
    for (const e of entries(join(src, "memories", file))) {
      const note = `${prefix}${e}`.slice(0, NOTE_MAX);
      if (known.has(note.toLowerCase()) || known.has(e.toLowerCase())) continue;
      const line = `- ${note}\n`;
      if (memory.length + line.length + 1 > MEMORY_MAX) {
        report.notesSkipped++;
        continue;
      }
      memory += `${memory && !memory.endsWith("\n") ? "\n" : ""}${line}`;
      known.add(note.toLowerCase());
      report.notes++;
    }
  }
  if (report.notes) writeMemory(home, memory);

  // skills: skip what Hermes ships (listed in .bundled_manifest as "name:hash")
  const skillsDir = join(src, "skills");
  const manifest = join(skillsDir, ".bundled_manifest");
  const bundled = new Set(existsSync(manifest) ? readFileSync(manifest, "utf8").split("\n").map((l) => l.split(":")[0]!.trim()).filter(Boolean) : []);
  const taken = new Set([...listSkills(home), ...listPending(home)].map((s) => s.name));
  for (const file of skillFiles(skillsDir)) {
    const body = readFileSync(file, "utf8");
    const folder = file.split(/[\\/]/).at(-2)!;
    const named = /^---\n[\s\S]*?^name:\s*["']?([^"'\n]+)/m.exec(body)?.[1]?.trim();
    if (bundled.has(folder) || (named && bundled.has(named))) continue;
    const name = slug(named || folder);
    if (!name || taken.has(name)) {
      report.skillsSkipped.push(name || folder);
      continue;
    }
    try {
      proposeSkill(home, name, body, IMPORT_LIMIT);
      taken.add(name);
      report.skills.push(name);
    } catch {
      report.skillsSkipped.push(name);
    }
  }

  // scheduled jobs: listed only
  const jobsFile = join(src, "cron", "jobs.json");
  if (existsSync(jobsFile)) {
    try {
      const parsed = JSON.parse(readFileSync(jobsFile, "utf8")) as unknown;
      const jobs = (Array.isArray(parsed) ? parsed : ((parsed as { jobs?: unknown[] })?.jobs ?? [])) as { name?: string; prompt?: string; schedule?: unknown }[];
      report.jobs = jobs.map((j) => `${j.name ?? "job"}: ${typeof j.schedule === "string" ? j.schedule : JSON.stringify(j.schedule ?? "")} - ${String(j.prompt ?? "").slice(0, 120)}`);
    } catch {
      /* unreadable: nothing to list */
    }
  }
  return report;
}
