import type { ApproveFn, CommandPolicy } from "./commands.js";
import type { ImageInput } from "@agent-platform/registry";
import type { ToolSpec } from "./turns.js";

export interface ToolResult {
  ok: boolean;
  output: string;
  ran?: false;
  images?: ImageInput[];
}

export interface ToolContext<Container = unknown> {
  /** The job's worktree. Every path a tool touches must stay inside it. */
  root: string;
  signal?: AbortSignal;
  policy: CommandPolicy;
  commandTimeoutMs: number;
  /** When set, a command outside the allowlist is put to the owner instead of refused. */
  approve?: ApproveFn;
  /** Nobody is watching: commands run in the sandbox, including ones the owner approved. */
  jail?: boolean;
  container?: Container;
  hide?: (text: string) => string;
}

export interface Tool<Container = unknown> {
  spec: ToolSpec;
  run(args: Record<string, unknown>, ctx: ToolContext<Container>): Promise<ToolResult>;
}

export const fail = (output: string): ToolResult => ({ ok: false, output });
export const ok = (output: string): ToolResult => ({ ok: true, output });

export function str(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (typeof v === "string") return v;
  if (!required && v === undefined) return "";
  throw new Error(`"${key}" must be text`);
}

export function int(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`"${key}" must be a whole number`);
  return v;
}

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text);

/** Keeps the start and the end of long output, where errors and summaries usually are. */
export function headTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[… ${text.length - max} characters left out …]\n${text.slice(-half)}`;
}

/**
 * Names models commonly use instead of ours. Applied only when the real name is missing, so a
 * correct call is never changed. Small and abliterated models are the reason this exists.
 */
const ARG_ALIASES: Record<string, Record<string, string>> = {
  write_file: { new_text: "content", text: "content", contents: "content", file_text: "content", file: "path", filename: "path", file_path: "path" },
  edit_file: { file: "path", filename: "path", file_path: "path", old: "old_text", old_string: "old_text", new: "new_text", new_string: "new_text" },
  read_file: { file: "path", filename: "path", file_path: "path" },
  list_files: { dir: "path", directory: "path", folder: "path" },
  run_command: { cmd: "command", shell_command: "command" },
};

export function normalizeArgs(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const aliases = ARG_ALIASES[tool];
  if (!aliases) return args;
  const out = { ...args };
  for (const [alias, real] of Object.entries(aliases)) {
    if (alias in out && !(real in out)) {
      out[real] = out[alias];
      delete out[alias];
    }
  }
  return out;
}

/** A short line for the timeline: the tool and its main argument. */
export function describeCall(name: string, args: Record<string, unknown>): string {
  const key = ["command", "path", "url", "query", "pattern", "name", "title", "text", "note", "open", "id"].find((k) => typeof args[k] === "string" && (args[k] as string).trim());
  const main = key ? (args[key] as string).replace(/\s+/g, " ").trim() : "";
  return clip(`${name}${main ? ` ${main}` : ""}`, 160);
}
