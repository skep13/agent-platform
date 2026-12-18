import { OWNER_ONLY_TIER } from "./owner-tools.js";
import { fail, ok, type Tool } from "./tools.js";

export const START_RUN_TOOL = "start_run";
const MAX_NAME_CHARS = 80;
const MAX_ARGS = 64;
const MAX_ARG_CHARS = 2_000;
const MAX_SHOWN_COMMAND_CHARS = 1_500;
const PLAIN_ARG = /^[\w@%+=:,./-]+$/;

export interface RunRequest {
  name: string;
  command: string[];
  repo?: string;
}

export interface RunToolDeps {
  start: (given: RunRequest) => { id: string; name: string };
  resolveRepo: (repo: string | undefined) => string | null;
  defaultRepo: string | undefined;
}

const PRINTABLE_ASCII_FIRST = 0x20;
const PRINTABLE_ASCII_LAST = 0x7e;

const escapeNonAscii = (text: string): string =>
  Array.from(text, (ch) => {
    const code = ch.codePointAt(0)!;
    return code >= PRINTABLE_ASCII_FIRST && code <= PRINTABLE_ASCII_LAST ? ch : `\\u{${code.toString(16)}}`;
  }).join("");

const escapeHidden = (text: string): string => escapeNonAscii(text.replace(/\\/g, "\\\\"));

const quoteArg = (arg: string): string => (PLAIN_ARG.test(arg) ? arg : `"${escapeNonAscii(arg.replace(/[\\"]/g, "\\$&"))}"`);

function readName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name && name.length <= MAX_NAME_CHARS ? name : null;
}

function readCommand(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ARGS) return null;
  if (!raw.every((arg) => typeof arg === "string" && arg.length <= MAX_ARG_CHARS)) return null;
  return (raw[0] as string).trim() ? (raw as string[]) : null;
}

export function startRunTool(deps: RunToolDeps): Tool {
  return {
    spec: {
      name: START_RUN_TOOL,
      description:
        "Start a training run: a command in one of the server's listed repositories, followed for metrics and alerts. " +
        "The command runs outside the sandbox with the server's GPU and network, so the owner approves every run, each time, and sees the whole command, which is why a very long one is refused. " +
        "Give the program and its arguments as a list; there is no shell.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: `A short name for the run, up to ${MAX_NAME_CHARS} characters.` },
          command: { type: "array", items: { type: "string" }, description: 'The program, then its arguments, for example ["python", "train.py", "--lr", "0.1"].' },
          repo: { type: "string", description: "A repository on the server's list. Defaults to this chat's repository; when the chat's folder is not on the list, name one." },
        },
        required: ["name", "command"],
      },
    },
    async run(args, ctx) {
      const name = readName(args.name);
      if (!name) return fail(`The run needs a name of up to ${MAX_NAME_CHARS} characters.`);
      const command = readCommand(args.command);
      if (!command) return fail(`The run needs a command: a list of up to ${MAX_ARGS} arguments, the program first.`);
      if (args.repo !== undefined && (typeof args.repo !== "string" || !args.repo.trim())) return fail("repo must be the name of a repository on the server's list.");
      const repo = args.repo === undefined ? deps.defaultRepo : args.repo.trim();
      if (repo === undefined) return fail("This chat's folder is not on the server's list of repositories, so name a listed one in repo.");
      const resolved = deps.resolveRepo(repo);
      if (resolved === null) return fail(`"${escapeHidden(repo)}" is not on this server's list of repositories, so a run cannot start there.`);
      const shown = command.map(quoteArg).join(" ");
      if (shown.length > MAX_SHOWN_COMMAND_CHARS) return fail(`The command is too long to show the owner in full (over ${MAX_SHOWN_COMMAND_CHARS} characters), so it cannot be approved. Put the long part in a file in the repository and pass its path.`);
      if (!ctx.approve) return fail("Starting a run needs the owner's yes, and nobody can answer.");
      const approved = await ctx.approve({ command: `start run ${escapeHidden(name)}: ${shown}`, reason: `Start a training run in ${escapeHidden(resolved)}. It runs outside the sandbox with the server's GPU and network.`, tier: OWNER_ONLY_TIER });
      if (!approved) return fail("The owner did not approve the run. Ask what they want done instead.");
      try {
        const run = deps.start({ name, command, repo: resolved });
        return ok(`Started run ${run.id} (${run.name}). The owner follows it under Training runs (annex run show ${run.id}).`);
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  };
}
