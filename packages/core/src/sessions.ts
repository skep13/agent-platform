import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "./llm.js";
import { replaceFile } from "./replace-file.js";
import type { TodoItem } from "./tools-extra.js";
import type { DataLevel, ProviderRule } from "./data-policy.js";
import type { OwnerTurn } from "./handoff.js";
import type { CheckRecord } from "./proof.js";
import { previewsFolder, PreviewStore } from "./previews.js";

/** A chat the owner can come back to: the conversation, where its working copy was, and the model in use. */
export interface SavedSession {
  id: string;
  /** The repository's top folder. */
  repo: string;
  sandboxPath: string;
  branch: string;
  /** The commit the working copy started from, and the checkpoints made since. */
  base: string;
  checkpoints: string[];
  provider?: string;
  model?: string;
  mode: "plan" | "build";
  history: AgentMessage[];
  todos: TodoItem[];
  title: string;
  created: string;
  updated: string;
  data?: DataLevel;
  providers?: ProviderRule;
  cloudModel?: unknown;
  by?: string;
  byToken?: string;
  project?: string;
  unattended?: boolean;
  onSharedFolder?: boolean;
  tokenTouched?: boolean;
  ownerTurns?: OwnerTurn[];
  /** Pages the chat read with web_fetch, for a report's sources. */
  fetched?: string[];
  /** Checks that ran in the working copy, each with the files it ran on. */
  checked?: CheckRecord[];
}

const KEEP_DAYS = 60;
const SAFE_ID = /^[a-z0-9]{4,40}$/;

export const newSessionId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Sessions kept as one private JSON file each in ~/.annex/sessions. */
export class SessionStore {
  constructor(private home: string) {}

  private dir = () => join(this.home, "sessions");
  private file = (id: string) => join(this.dir(), `${id}.json`);

  save(s: SavedSession): void {
    if (!SAFE_ID.test(s.id)) throw new Error("Bad session id.");
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    const tmp = `${this.file(s.id)}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    replaceFile(tmp, this.file(s.id));
  }

  load(id: string): SavedSession | null {
    if (!SAFE_ID.test(id)) return null;
    try {
      const s = JSON.parse(readFileSync(this.file(id), "utf8")) as SavedSession;
      return s && s.id === id && Array.isArray(s.history) ? s : null;
    } catch {
      return null;
    }
  }

  /** Newest first. Sessions untouched for a couple of months are dropped. */
  list(repo?: string): SavedSession[] {
    if (!existsSync(this.dir())) return [];
    const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
    const out: SavedSession[] = [];
    for (const name of readdirSync(this.dir())) {
      if (!name.endsWith(".json")) continue;
      const s = this.load(name.slice(0, -5));
      if (!s) continue;
      if (Date.parse(s.updated) < cutoff) {
        this.remove(s.id);
        new PreviewStore(previewsFolder(this.home)).removeChat(s.id);
        continue;
      }
      if (!repo || s.repo === repo) out.push(s);
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }

  latest(repo: string): SavedSession | null {
    return this.list(repo)[0] ?? null;
  }

  remove(id: string): boolean {
    if (!SAFE_ID.test(id) || !existsSync(this.file(id))) return false;
    rmSync(this.file(id));
    return true;
  }
}
