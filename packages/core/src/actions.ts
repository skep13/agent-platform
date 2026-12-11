import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Tier } from "./safety.js";

export interface ActionEntry {
  at: string;
  who: string;
  tier: Tier | null;
  action: string;
  detail: string;
  result: string;
}

const TASK_ID = /^[0-9a-f-]{1,64}$/i;
const DETAIL_CHARS = 2_000;
const RESULT_CHARS = 500;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

export class ActionLog {
  private memory = new Map<string, ActionEntry[]>();

  constructor(private dir: string | null) {
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private file(taskId: string): string {
    if (!TASK_ID.test(taskId)) throw new Error(`"${taskId}" is not a task id.`);
    return join(this.dir!, `${taskId}.jsonl`);
  }

  append(taskId: string, entry: ActionEntry): void {
    const kept = { ...entry, detail: cut(entry.detail, DETAIL_CHARS), result: cut(entry.result, RESULT_CHARS) };
    if (!this.dir) {
      this.memory.set(taskId, [...(this.memory.get(taskId) ?? []), kept]);
      return;
    }
    appendFileSync(this.file(taskId), `${JSON.stringify(kept)}\n`, { mode: 0o600 });
  }

  read(taskId: string): ActionEntry[] {
    if (!this.dir) return this.memory.get(taskId) ?? [];
    const file = this.file(taskId);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as ActionEntry];
        } catch {
          return [{ at: "", who: "", tier: null, action: "unreadable", detail: cut(line, RESULT_CHARS), result: "This line of the log is damaged and could not be read." }];
        }
      });
  }
}
