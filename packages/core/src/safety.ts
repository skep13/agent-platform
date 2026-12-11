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

export function isPublishCommand(words: string[]): boolean {
  const [program = "", first = "", second = "", third = ""] = words;
  if (NETWORK_PROGRAMS.has(program)) return true;
  if (NETWORK_SUBCOMMANDS[program]?.includes(first)) return true;
  return PYTHONS.has(program) && first === "-m" && second.startsWith("pip") && PIP_NETWORK.has(third);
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
