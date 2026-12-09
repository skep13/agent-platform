import { parseArgs } from "node:util";
import { UsageError } from "./errors.js";

export const DEFAULT_SERVER = "http://127.0.0.1:4400";

export const USAGE = `Usage: annex [--server <url>] [--json] <command>

Commands:
  start "<request>" [--watch]   Start a task; --watch follows it until it settles
  list                          List tasks, newest first
  show <id>                     Show one task with its timeline and result
  watch <id>                    Follow a task's timeline live
  approve <id>                  Approve a task that is waiting for approval
  message <id> "<note>"         Ask for a revision of a task waiting for approval
  stop <id>                     Stop a queued or running task
  stop --all                    Stop every queued or running task

Options:
  --server <url>   Address of the Annex server (else ANNEX_SERVER, else ${DEFAULT_SERVER})
  --json           Print JSON instead of text (watch prints one event per line)
  -h, --help       Show this help

An <id> can be shortened to any prefix that matches one task.
Exit codes: 0 success, 1 the request failed, 2 wrong usage.`;

export type Command =
  | { name: "help" }
  | { name: "start"; request: string; watch: boolean }
  | { name: "list" }
  | { name: "show"; id: string }
  | { name: "watch"; id: string }
  | { name: "approve"; id: string }
  | { name: "message"; id: string; note: string }
  | { name: "stop"; id: string }
  | { name: "stopAll" };

export interface Invocation {
  command: Command;
  server: string;
  json: boolean;
}

const OPTIONS = {
  server: { type: "string" },
  json: { type: "boolean" },
  watch: { type: "boolean" },
  all: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export function normalizeServer(value: string): string {
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `http://${value}`);
  } catch {
    throw new UsageError(`"${value}" is not a server address. Use something like ${DEFAULT_SERVER}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UsageError(`The server address must start with http:// or https://, not ${url.protocol}//`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new UsageError(`The server address must not have a path or query: ${value}`);
  }
  return url.origin;
}

function exactly(positionals: string[], names: string[], command: string): string[] {
  if (positionals.length === names.length) return positionals;
  const wanted = names.map((n) => `<${n}>`).join(" ");
  throw new UsageError(`annex ${command} takes ${names.length === 0 ? "no arguments" : wanted}, got ${positionals.length} argument${positionals.length === 1 ? "" : "s"}`);
}

function nonBlank(value: string, what: string): string {
  if (!value.trim()) throw new UsageError(`The ${what} must not be empty`);
  return value;
}

function onlyFor(flag: string, allowed: boolean, command: string): void {
  if (!allowed) throw new UsageError(`${flag} does not apply to annex ${command}`);
}

function buildCommand(name: string, positionals: string[], flags: { watch: boolean; all: boolean }): Command {
  onlyFor("--watch", !flags.watch || name === "start", name);
  onlyFor("--all", !flags.all || name === "stop", name);
  switch (name) {
    case "start": {
      const [request] = exactly(positionals, ["request"], name);
      return { name, request: nonBlank(request!, "request"), watch: flags.watch };
    }
    case "list":
      exactly(positionals, [], name);
      return { name };
    case "show":
    case "watch":
    case "approve": {
      const [id] = exactly(positionals, ["id"], name);
      return { name, id: id! };
    }
    case "message": {
      const [id, note] = exactly(positionals, ["id", "note"], name);
      return { name, id: id!, note: nonBlank(note!, "note") };
    }
    case "stop": {
      if (flags.all) {
        exactly(positionals, [], "stop --all");
        return { name: "stopAll" };
      }
      if (positionals.length === 0) throw new UsageError("annex stop needs a task <id>, or --all");
      const [id] = exactly(positionals, ["id"], name);
      return { name, id: id! };
    }
    default:
      throw new UsageError(`Unknown command "${name}"`);
  }
}

export function parseInvocation(argv: string[], env: Record<string, string | undefined>): Invocation {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = parsed;
  const json = values.json === true;
  if (values.help) return { command: { name: "help" }, server: DEFAULT_SERVER, json };
  const [name, ...rest] = positionals;
  if (name === undefined) throw new UsageError("No command given");
  const command = buildCommand(name, rest, { watch: values.watch === true, all: values.all === true });
  const serverValue = values.server ?? (env.ANNEX_SERVER?.trim() ? env.ANNEX_SERVER : DEFAULT_SERVER);
  return { command, server: normalizeServer(serverValue), json };
}
