import { isAbsolute } from "node:path";
import { isPublishCommand, programName, publishReason, type Tier } from "./safety.js";

/**
 * Which programs a job may run, and for some, which first argument. There is no shell, so
 * pipes, redirects and substitutions do not exist. These programs still run as the service's
 * user, and a project's own tests can run any code: this limits mistakes, not a hostile project.
 */
export interface CommandPolicy {
  allow: Record<string, string[] | true>;
}

/** Asked before a command outside the allowlist runs. Resolves true to run it. */
export type ApproveFn = (request: { command: string; reason: string; /** A program to run, not a tool such as the browser. */ program?: true; tier?: Tier; secret?: string; pin?: (addresses: string[]) => void; until?: AbortSignal }) => Promise<boolean>;

export interface CommandClass {
  words: string[];
  tier: Extract<Tier, "allowlisted" | "outside" | "publish">;
  reason: string | null;
}

export function classifyCommand(command: string, policy: CommandPolicy): CommandClass {
  const words = splitCommand(command);
  const outside = checkCommand(words, policy);
  if (isPublishCommand(words)) return { words, tier: "publish", reason: [outside, publishReason(command)].filter(Boolean).join(" ") };
  return outside ? { words, tier: "outside", reason: outside } : { words, tier: "allowlisted", reason: null };
}

export const DEFAULT_COMMAND_POLICY: CommandPolicy = {
  allow: {
    node: true,
    python: true,
    python3: true,
    pytest: true,
    vitest: true,
    tsc: true,
    make: true,
    ls: true,
    cat: true,
    head: true,
    tail: true,
    wc: true,
    grep: true,
    rg: true,
    npm: ["test", "t", "run", "run-script", "ls"],
    cargo: ["test", "check", "build", "fmt", "clippy"],
    go: ["test", "build", "vet", "fmt"],
    git: ["status", "diff", "log", "show", "ls-files", "grep", "rev-parse"],
  },
};

const SHELL_CHARS = new Set([";", "|", "&", "<", ">", "`", "$", "(", ")", "\\", "\n", "\r"]);

/** Splits a command into words, honouring quotes, and refuses anything a shell would act on. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === " " || ch === "\t") {
      if (started || word) words.push(word);
      word = "";
      started = false;
    } else if (SHELL_CHARS.has(ch)) {
      throw new Error(`Shell syntax ("${ch.trim() || "\\n"}") is not available. Run one program with plain arguments.`);
    } else {
      word += ch;
    }
  }
  if (quote) throw new Error("A quote is not closed.");
  if (started || word) words.push(word);
  return words;
}

const OPENS_FILES_IN_A_PROGRAM = /^(-[^-]*O|--op)/;
const GIT_OPTIONS_WITH_A_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const GIT_OPTIONS_ALLOWED_BEFORE_THE_SUBCOMMAND = new Set(["--no-pager", "--version"]);

function gitSubcommandAt(words: string[]): number {
  let i = 1;
  while (i < words.length && words[i]!.startsWith("-")) i += GIT_OPTIONS_WITH_A_VALUE.has(words[i]!) ? 2 : 1;
  return i;
}

function refuseGitOptionsBeforeTheSubcommand(words: string[]): void {
  const option = words.slice(1, gitSubcommandAt(words)).find((word) => word.startsWith("-") && !GIT_OPTIONS_ALLOWED_BEFORE_THE_SUBCOMMAND.has(word));
  if (option === undefined) return;
  throw new Error(`git options before the subcommand ("${option.split("=")[0]}") are not allowed: Annex runs git in the job's folder with its own settings. Put the subcommand first, for example "git diff --stat".`);
}

/**
 * Refuses what no approval can fix (paths outside the folder, git flags that write elsewhere).
 * Returns why the command is outside the allowlist, or null when it is on it.
 */
function checkCommand(words: string[], policy: CommandPolicy): string | null {
  const program = words[0];
  if (!program) throw new Error("The command is empty.");
  if (program.includes("/") || program.includes("\\")) throw new Error("Give a program name, not a path.");
  let outside: string | null = null;
  const rule = policy.allow[program];
  if (rule === undefined) {
    outside = `"${program}" is not on the allowed list (${Object.keys(policy.allow).sort().join(", ")}).`;
  } else if (rule !== true && !rule.includes(words[1] ?? "")) {
    outside = `"${program} ${words[1] ?? ""}" is not allowed. ${program} may only run: ${rule.join(", ")}.`;
  }
  const isGit = programName(program) === "git";
  const runsGitGrep = isGit && words[gitSubcommandAt(words)] === "grep";
  for (const arg of words.slice(1)) {
    if (arg.startsWith("~") || isAbsolute(arg) || arg.split(/[\\/]/).includes("..")) {
      throw new Error(`The argument "${arg}" points outside the job's folder.`);
    }
    if (isGit && /^--(output|exec-path|upload-pack|receive-pack)/.test(arg)) throw new Error(`git ${arg.split("=")[0]} is not allowed.`);
    if (runsGitGrep && OPENS_FILES_IN_A_PROGRAM.test(arg)) throw new Error("git grep may not open files in another program (-O).");
  }
  if (isGit) refuseGitOptionsBeforeTheSubcommand(words);
  return outside;
}
