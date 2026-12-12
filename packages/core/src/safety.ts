export type Tier = "read-only" | "workspace-write" | "allowlisted" | "outside" | "publish";

export type TierLevel = "read-only" | "workspace-write" | "commands" | "ask";

export const TIER_LEVELS: TierLevel[] = ["read-only", "workspace-write", "commands", "ask"];

const READ_TOOLS = new Set(["list_files", "read_file"]);
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);

const NETWORK_PROGRAMS = new Set([
  "curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "netcat", "telnet", "ftp",
  "gh", "hub", "glab", "docker", "podman", "kubectl", "helm", "aws", "gcloud", "az",
  "npx", "pnpx", "bunx", "twine", "vercel", "netlify", "fly", "flyctl", "heroku", "wrangler", "firebase",
]);

const NETWORK_SUBCOMMANDS: Record<string, string[]> = {
  git: ["push", "pull", "fetch", "clone", "ls-remote", "submodule", "send-email"],
  npm: ["publish", "unpublish", "install", "i", "ci", "add", "update", "up", "exec", "x", "login", "adduser", "deprecate", "dist-tag", "owner", "access", "audit"],
  yarn: ["add", "install", "publish", "npm", "dlx", "up", "upgrade"],
  pnpm: ["add", "install", "i", "publish", "dlx", "update", "up"],
  bun: ["add", "install", "i", "publish", "x"],
  cargo: ["publish", "install", "login", "yank", "owner", "fetch", "update"],
  go: ["get", "install", "mod"],
  pip: ["install", "download", "upload"],
  pip3: ["install", "download", "upload"],
  uv: ["pip", "add", "sync", "tool", "publish"],
  poetry: ["publish", "add", "install", "update"],
  gem: ["push", "install", "yank"],
  dotnet: ["nuget", "add", "restore", "publish"],
  mvn: ["deploy", "install"],
  gradle: ["publish"],
};

const PYTHONS = new Set(["python", "python3"]);
const PIP_NETWORK = new Set(["install", "download"]);

const WRAPPER_VALUE_OPTIONS: Record<string, string[]> = {
  env: ["-u", "--unset", "-C", "--chdir"],
  sudo: ["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from", "-D", "--chdir", "-r", "--role", "-t", "--type", "-U", "--other-user", "-T", "--command-timeout"],
  nice: ["-n", "--adjustment"],
  timeout: ["-k", "--kill-after", "-s", "--signal"],
  nohup: [],
  command: [],
  exec: ["-a"],
  xargs: ["-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "--max-lines", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"],
};
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const ENV_SPLIT = new Set(["-S", "--split-string"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_SCRIPT_FLAG = /^-[a-z]*c[a-z]*$/i;
const UNREADABLE_SCRIPT = /\$\(|`|\beval\b|\bsource\b/;
const SCRIPT_SEPARATORS = /&&|\|\||[;|&\n]/;
const PUBLISH_TARGET = /publish|deploy|release|upload|push/i;
const SCRIPT_RUNNERS = new Set(["make", "pnpm", "yarn", "bun"]);
const NPM_RUN = new Set(["run", "run-script"]);
const MAX_NESTING = 4;

export const wrapsAnother = (program: string): boolean => program in WRAPPER_VALUE_OPTIONS || SHELLS.has(program);

const looseWords = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/^['"]|['"]$/g, ""));

function unwrap(words: string[]): string[] {
  let rest = words;
  while (rest.length && rest[0]! in WRAPPER_VALUE_OPTIONS) {
    const wrapper = rest[0]!;
    const valued = WRAPPER_VALUE_OPTIONS[wrapper]!;
    let i = 1;
    while (i < rest.length && rest[i]!.startsWith("-") && rest[i] !== "-") {
      if (rest[i] === "--") {
        i++;
        break;
      }
      if (wrapper === "env" && ENV_SPLIT.has(rest[i]!)) return ["sh", "-c", rest.slice(i + 1).join(" ")];
      i += valued.includes(rest[i]!) ? 2 : 1;
    }
    if (wrapper === "env") while (i < rest.length && ENV_ASSIGNMENT.test(rest[i]!)) i++;
    if (wrapper === "timeout" && i < rest.length) i++;
    rest = rest.slice(i);
  }
  return rest;
}

function shellScript(words: string[]): string | null {
  if (!SHELLS.has(words[0] ?? "")) return null;
  const flag = words.findIndex((w, i) => i > 0 && SHELL_SCRIPT_FLAG.test(w));
  return flag > 0 ? (words[flag + 1] ?? "") : null;
}

function commandsIn(words: string[], depth = 0): string[][] | null {
  if (depth > MAX_NESTING) return null;
  const inner = unwrap(words);
  const script = shellScript(inner);
  if (script === null) return [inner];
  if (UNREADABLE_SCRIPT.test(script)) return null;
  const found: string[][] = [];
  for (const part of script.split(SCRIPT_SEPARATORS).map(looseWords).filter((p) => p.length)) {
    const nested = commandsIn(part, depth + 1);
    if (nested === null) return null;
    found.push(...nested);
  }
  return found;
}

function runsPublishTarget([program = "", ...args]: string[]): boolean {
  const named = args.filter((a) => !a.startsWith("-"));
  if (program === "npm") {
    const run = named.findIndex((a) => NPM_RUN.has(a));
    return run >= 0 && named.slice(run + 1).some((a) => PUBLISH_TARGET.test(a));
  }
  return SCRIPT_RUNNERS.has(program) && named.some((a) => PUBLISH_TARGET.test(a));
}

function publishesDirectly(words: string[]): boolean {
  const [program = "", first = "", second = "", third = ""] = words;
  if (NETWORK_PROGRAMS.has(program)) return true;
  if (NETWORK_SUBCOMMANDS[program]?.includes(first)) return true;
  if (PYTHONS.has(program) && first === "-m" && (second === "twine" || (second.startsWith("pip") && PIP_NETWORK.has(third)))) return true;
  return runsPublishTarget(words);
}

export function isPublishCommand(words: string[]): boolean {
  const commands = commandsIn(words);
  return commands === null || commands.some(publishesDirectly);
}

export const publishReason = (command: string) =>
  `"${command}" can reach the network or publish something, so the owner is asked every time.`;

export function toolTier(tool: string, commandTier?: Tier): Tier {
  if (READ_TOOLS.has(tool)) return "read-only";
  if (WRITE_TOOLS.has(tool)) return "workspace-write";
  return commandTier ?? "outside";
}

export function toolsAllowed(level: TierLevel): (tool: string) => boolean {
  if (level === "read-only") return (tool) => READ_TOOLS.has(tool);
  if (level === "workspace-write") return (tool) => READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool);
  return () => true;
}

export const asksEveryTime = (tier: Tier | undefined): boolean => tier === "publish";

export const levelOf = (given: TierLevel | undefined, interactive: boolean | undefined): TierLevel => given ?? (interactive ? "ask" : "commands");
