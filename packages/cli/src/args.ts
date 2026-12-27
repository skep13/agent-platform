import { parseArgs } from "node:util";
import type { BrowserAccess } from "./client.js";
import type { EvalSkill } from "./eval-command.js";
import { UsageError } from "./errors.js";
import { checkSetupFlags, type SetupCommand } from "./tunnel.js";
import { buildRunCommand, RUN_USAGE, runFlagsGiven, type RunCommand } from "./run-args.js";
import { NETWORK_ACTIONS, type NetworkAction, type NetworkCommand } from "./network-args.js";
import { buildSecretCommand, SECRET_USAGE, secretFlagsGiven, type SecretCommand, type SecretFlags } from "./secret-args.js";

export const DEFAULT_SERVER = "http://127.0.0.1:4400";

export const USAGE = `Usage: annex [--server <url>] [--token <token>] [--json] <command>

Commands:
  eval <model>... [--skill s] [--yes]
  eval --all [--max <n>] [--skill s] [--yes]
                                Evaluate the named models, or every online model with
                                --all (refused over 10 models unless --max allows it).
                                Prints the models and request count, then asks before
                                starting unless --yes; shows progress and scores
  code [--repo <name>] [--model <name>] [--plan] [--continue | --resume <id>] [--project <id>]
                                With no request: work with the agent on the folder you are
                                in, in the terminal. Changes go to a working copy first;
                                /apply or leaving brings them into your folder
  code "<request>" [--repo <name>] [--model <name>] [--container] [--tier <tier>] [--project <id>] [--file <path>]...
       [--browser] [--site <name>]... [--local-site <host[:port]>]...
                                Work on a repository on the server, in its own copy.
                                Shows each step, asks before commands outside the
                                allowed list, then lets you apply, revise or reject.
                                --container runs its commands in a container.
                                --tier is read-only, workspace-write, commands or
                                ask (default ask here); see annex log.
                                --browser lets the job use a web browser of its own
                                (off unless browser.jobs is on in the server's config).
                                It reads the sites named with --site without asking and
                                asks for every other address; --local-site names a host
                                on your own network it may reach
  chat [--repo <name>] [--model <name>] [--plan] [--continue | --resume <id>] [--project <id>]
                                An interactive chat with the agent on the server. The same
                                chats show up in the desktop app. /help lists its commands
  acp [--repo <name>]            Serve Agent Client Protocol over stdio
  repos                         List the repositories the server lets you work on
  start "<request>" [--watch] [--tier <tier>] [--project <id>] [--file <path>]...
                                Start a task; --watch follows it until it settles
                                (--timeout <s> applies to --watch too). --tier limits
                                what a coding task may do (default commands).
                                --file uploads a screenshot or document with it
                                (png, jpg, webp, gif, txt, md, log, json, csv); repeat
                                it for more files
  list [--project <id>]         List tasks, newest first
  share <task or preview> [--days <n>] [--yes]
                                Make a read-only link to a finished task or a preview
                                (owner only). Anyone with the link can read a fixed
                                copy; it lasts 7 days, or --days from 1 to 30. Says
                                where it opens, then asks before making it unless
                                --yes. A preview's id is in annex show <id> --json
  shares                        List share links, and where they open
  unshare <id>                  Revoke a share link
  show <id>                     Show one task with its timeline and result
  watch <id> [--timeout <s>]    Follow a task's timeline live
  approve <id>                  Approve a task that is waiting for approval
  diff <id>                     Show what a coding task changed, against where it started
  log <id>                      Show a task's action log: who did what, when, and the result
  pr <id> [--base <branch>] [--title <text>] [--draft]
                                Push a coding task's branch to GitHub and open a pull
                                request, or push again to the one it has
  checks <id>                   Show the CI checks on a task's pull request
  reviews <id>                  Show new review comments on the pull request from people
                                with write access and, once you say yes, send them to
                                the worker, which revises the job
  apply <id> [--mode merge|ff|patch] [--target <branch>]
                                Bring an approved coding task's branch into its repository:
                                a merge commit (default), a fast-forward only, or a patch
                                printed here that leaves the repository alone. --target
                                names the branch (default: the one checked out)
  reject <id>                   Discard a task that is waiting for approval
  message <id> "<note>" [--file <path>]...
                                Ask for a revision of a task waiting for approval
  stop <id>                     Stop a queued or running task
  cancel <id>                   Take a task that is still waiting out of the queue
  queue                         Show each model's slots and the tasks waiting for them
  stop --all                    Stop every queued or running task
  token                         Show where the owner token is stored
  token new <name>              Make a named token for another device or script
  token list                    List named tokens (names and dates only)
  token revoke <name>           Revoke a named token
  phone [<name>] [--address <url>]
                                Pair the phone app: show a code to scan or type that
                                works once, for five minutes (owner only). The phone gets
                                a named token; end it with token revoke <name>.
                                --address picks one of the core's addresses
  network                       Show the link to Annex and the fixes made there for this computer
  network link | unlink         Link to your Annex account (asks for the key), or end the link
  network run <id>              Start one of those fixes; it asks before every step
  network worked|failed|decline <id>
                                Tell Annex how it went, or that you don't want it
  project                       List projects (a named token sees only those it is granted)
  project new <id> [--name <text>] [--repo <name>] [--data <level>]
                                Make a project: its own notes, approval rules, data level
                                (local-only, no-training or allow; default the install's)
  project show <id>             Show a project's settings, grants and spend
  project set <id> [--name <text>] [--repo <name>] [--data <level>]
                                Change a project; --repo "" or --data install clears it
  project rule <id> <action> <who>
                                Who may apply (apply), push and open pull requests
                                (pullRequest) or answer command questions (commands):
                                owner, or granted (the owner and granted tokens).
                                apply is owner by default: granting it lets a token's
                                code into your checkout, where your own work runs it.
                                Granting pullRequest lets a token push a branch and open
                                a pull request with your GitHub credentials; merge and
                                pull it, and your own work runs that code
  project grant <id> <token>    Let a named token see and use the project
  project revoke <id> <token>   Take a named token's grant away
  project remove <id>           Remove a project with no unfinished tasks, chats or jobs
  install [--config <file>]     Start the core on login (systemd user unit on Linux,
                                LaunchAgent on macOS); safe to run again
  install --force               Replace a service file annex install did not make; with
                                --system, also take over an annex account, /var/lib/annex
                                and /etc/annex it did not make
  install --print               Show what install would write, and write nothing
  uninstall                     Stop the service and remove what install made
  install --system [--print]    Run the core as its own locked-down "annex" account
                                (_annex on macOS) and start it with the computer.
                                Linux and macOS: needs sudo. Windows: as
                                administrator. --print shows the script and changes
                                nothing
  uninstall --system [--purge]  Remove the system service; --purge also removes the
                                annex account, its data and /etc/annex
  setup                         Check the core is ready for remote access through a
                                Cloudflare Tunnel, and show how to set one up
  setup --tunnel <name> [--hostname <host>] [--credentials <file>] [--service] [--print]
                                Write a named tunnel's ingress config, add the host name
                                (asked for when not given) to server.allowedHosts, and
                                print the steps that need your Cloudflare account;
                                --service runs it at login next to the core
  open                          Open the app in your browser, already signed in (on the
                                machine the core runs on; elsewhere it opens the sign-in)
  doctor                        Check the server, models, sandbox, jobs and messaging
${SECRET_USAGE}
${RUN_USAGE}

Options:
  --server <url>   Address of the Annex server (else ANNEX_SERVER, else ${DEFAULT_SERVER})
  --token <token>  Access token (else ANNEX_TOKEN, else the owner token file in
                   ANNEX_DATA_DIR, the own-account service's copy in
                   ~/.config/annex (port 4400 only), ANNEX_INSTALL_DATA_DIR
                   or ./data, when the server is on loopback).
                   Prefer ANNEX_TOKEN: --token is visible to other local users
  --config <file>  With install: the config file the service reads (sets
                   AGENT_PLATFORM_CONFIG; else the core's usual lookup applies)
  --force          With install: replace a file of the same name that it did not make
                   (with --system: also take over an existing annex account and folders)
  --print          With install: show the service file and write nothing
  --system         With install or uninstall: the own-account system service
  --purge          With uninstall --system: also remove the account and its data
  --json           Print JSON instead of text (watch prints one event per line;
                   start --watch prints {"taskId": ...} first)
  --timeout <s>    With watch: give up on a connection that sends nothing for
                   this many seconds, counted from the request (off by default,
                   at most 86400; the server pings every 15)
  -h, --help       Show this help (annex help does the same)

A request or note that starts with a dash needs "--" before it, or it is read
as an option:
  annex start -- "-1 is negative"
  annex message <id> -- "-shorter please"

An <id> can be shortened to any prefix that matches one task.
Exit codes: 0 success, 1 the request failed, 2 wrong usage.`;

export type Command =
  | { name: "help" }
  | { name: "eval"; models?: string[]; all?: true; max?: number; skill?: EvalSkill; yes: boolean }
  | { name: "start"; request: string; watch: boolean; idleSeconds?: number; tier?: TierLevel; priority?: Priority; project?: string; files?: string[] }
  | { name: "code"; request: string; repo?: string; model?: string; container?: boolean; tier?: TierLevel; priority?: Priority; project?: string; browser?: BrowserAccess; files?: string[] }
  | { name: "log"; id: string }
  | { name: "pr"; id: string; base?: string; title?: string; draft?: boolean }
  | { name: "checks"; id: string }
  | { name: "reviews"; id: string }
  | { name: "chat"; repo?: string; model?: string; resume?: string; plan: boolean; project?: string; coding?: boolean }
  | { name: "acp"; repo?: string }
  | { name: "repos" }
  | { name: "list"; project?: string }
  | { name: "show"; id: string }
  | { name: "watch"; id: string; idleSeconds?: number }
  | { name: "approve"; id: string }
  | { name: "diff"; id: string }
  | { name: "apply"; id: string; mode?: ApplyMode; target?: string }
  | { name: "reject"; id: string }
  | { name: "message"; id: string; note: string; files?: string[] }
  | { name: "stop"; id: string }
  | { name: "stopAll" }
  | { name: "cancel"; id: string }
  | { name: "queue" }
  | { name: "tokenInfo" }
  | { name: "tokenNew"; tokenName: string }
  | { name: "tokenList" }
  | { name: "tokenRevoke"; tokenName: string }
  | { name: "projectList" }
  | { name: "projectNew"; id: string; settings: ProjectFlags }
  | { name: "projectShow"; id: string }
  | { name: "projectSet"; id: string; settings: ProjectFlags }
  | { name: "projectRule"; id: string; action: ApprovalAction; who: WhoApproves }
  | { name: "projectGrant"; id: string; tokenName: string }
  | { name: "projectRevoke"; id: string; tokenName: string }
  | { name: "projectRemove"; id: string }
  | { name: "install"; print: boolean; force: boolean; system: boolean; config?: string }
  | SetupCommand
  | { name: "uninstall"; system: boolean; print: boolean; purge: boolean }
  | { name: "share"; id: string; days?: number; yes: boolean }
  | { name: "shares" }
  | NetworkCommand
  | { name: "phone"; phoneName?: string; address?: string }
  | { name: "unshare"; id: string }
  | { name: "doctor" }
  | { name: "open" }
  | SecretCommand
  | RunCommand;

export interface Invocation {
  command: Command;
  server: string;
  token?: string;
  json: boolean;
}

const OPTIONS = {
  skill: { type: "string" },
  max: { type: "string" },
  yes: { type: "boolean" },
  days: { type: "string" },
  server: { type: "string" },
  token: { type: "string" },
  json: { type: "boolean" },
  watch: { type: "boolean" },
  all: { type: "boolean" },
  repo: { type: "string" },
  model: { type: "string" },
  continue: { type: "boolean", short: "c" },
  resume: { type: "string" },
  plan: { type: "boolean" },
  print: { type: "boolean" },
  force: { type: "boolean" },
  system: { type: "boolean" },
  purge: { type: "boolean" },
  config: { type: "string" },
  mode: { type: "string" },
  container: { type: "boolean" },
  browser: { type: "boolean" },
  site: { type: "string", multiple: true },
  "local-site": { type: "string", multiple: true },
  tier: { type: "string" },
  target: { type: "string" },
  base: { type: "string" },
  title: { type: "string" },
  draft: { type: "boolean" },
  priority: { type: "string" },
  tunnel: { type: "string" },
  hostname: { type: "string" },
  address: { type: "string" },
  credentials: { type: "string" },
  service: { type: "boolean" },
  timeout: { type: "string" },
  project: { type: "string" },
  name: { type: "string" },
  data: { type: "string" },
  file: { type: "string", multiple: true },
  allow: { type: "string" },
  metric: { type: "string" },
  stall: { type: "string" },
  above: { type: "string" },
  below: { type: "string" },
  goal: { type: "string" },
  hosts: { type: "string" },
  header: { type: "string" },
  programs: { type: "string" },
  env: { type: "string" },
  projects: { type: "string" },
  jobs: { type: "string" },
  tokens: { type: "boolean" },
  "trust-programs": { type: "boolean" },
  "stop-running": { type: "boolean" },
  "keep-running": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** The words of a command line that are not options or option values: the command and its arguments. */
export function words(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") return [...out, ...argv.slice(i + 1)];
    const long = a.startsWith("--") ? a.slice(2) : "";
    const option = (OPTIONS as Record<string, { type: string }>)[long];
    if (option?.type === "string") i++;
    else if (!a.startsWith("-")) out.push(a);
  }
  return out;
}

const DASHED_PREVIEW_ID = /^-[A-Za-z0-9_-]{21}$/;

function markDashedValues(argv: string[]): string[] {
  const end = argv.includes("--") ? argv.indexOf("--") : argv.length;
  const sharing = words(argv)[0] === "share";
  const options: string[] = [];
  const ids: string[] = [];
  for (let i = 0; i < end; i++) {
    const given = argv[i]!;
    const next = i + 1 < end ? argv[i + 1]! : "";
    if (given === "--token" && DASHED_TOKEN.test(next)) {
      options.push(`--token=${next}`);
      i++;
    } else if (sharing && DASHED_PREVIEW_ID.test(given)) ids.push(given);
    else options.push(given);
  }
  return ids.length ? [...options, "--", ...ids, ...argv.slice(end + 1)] : [...options, ...argv.slice(end)];
}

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

const MAX_IDLE_SECONDS = 24 * 60 * 60;

function parseIdleSeconds(value: string): number {
  const seconds = Number(value);
  if (value.trim() === "" || !Number.isFinite(seconds) || seconds <= 0) {
    throw new UsageError(`--timeout needs a number of seconds above 0, got "${value}"`);
  }
  if (seconds > MAX_IDLE_SECONDS) {
    throw new UsageError(`--timeout must be at most ${MAX_IDLE_SECONDS} seconds (24 hours), got "${value}"`);
  }
  return seconds;
}

interface Flags {
  skill?: string;
  max?: string;
  yes?: boolean;
  days?: string;
  watch: boolean;
  all: boolean;
  print: boolean;
  force: boolean;
  system: boolean;
  purge: boolean;
  config: string | undefined;
  idleSeconds: number | undefined;
  repo?: string;
  model?: string;
  resume?: string;
  plan?: boolean;
  mode?: string;
  target?: string;
  container?: boolean;
  browser?: BrowserAccess;
  tier?: string;
  base?: string;
  title?: string;
  draft?: boolean;
  priority?: string;
  tunnel?: string;
  hostname?: string;
  address?: string;
  credentials?: string;
  service?: boolean;
  project?: string;
  projectName?: string;
  data?: string;
  files?: string[];
  allow?: string;
  metric?: string;
  stall?: string;
  above?: string;
  below?: string;
  goal?: string;
  secret: SecretFlags;
}

export type ApprovalAction = "apply" | "pullRequest" | "commands";

export type WhoApproves = "owner" | "granted";

export interface ProjectFlags {
  name?: string;
  repo?: string | null;
  data?: DataLevel | null;
}

type DataLevel = "local-only" | "no-training" | "allow";

const DATA_LEVELS: DataLevel[] = ["local-only", "no-training", "allow"];
const APPROVAL_ACTIONS: ApprovalAction[] = ["apply", "pullRequest", "commands"];
const APPROVERS: WhoApproves[] = ["owner", "granted"];
const INSTALL_LEVEL = "install";

function projectFlags(flags: Flags, clearing: boolean): ProjectFlags {
  const settings: ProjectFlags = {};
  if (flags.projectName !== undefined) settings.name = nonBlank(flags.projectName, "project name");
  if (flags.repo !== undefined) settings.repo = flags.repo === "" && clearing ? null : nonBlank(flags.repo, "repository");
  if (flags.data !== undefined) {
    if (clearing && flags.data === INSTALL_LEVEL) settings.data = null;
    else if (DATA_LEVELS.includes(flags.data as DataLevel)) settings.data = flags.data as DataLevel;
    else throw new UsageError(`--data must be ${DATA_LEVELS.join(", ")}${clearing ? `, or ${INSTALL_LEVEL}` : ""}, got "${flags.data}"`);
  }
  return settings;
}

function buildProjectCommand(positionals: string[], flags: Flags): Command {
  const [sub, ...rest] = positionals;
  const settingFlags = sub === "new" || sub === "set";
  onlyFor("--name", flags.projectName === undefined || settingFlags, `project ${sub ?? ""}`.trim());
  onlyFor("--data", flags.data === undefined || settingFlags, `project ${sub ?? ""}`.trim());
  onlyFor("--repo", flags.repo === undefined || settingFlags, `project ${sub ?? ""}`.trim());
  switch (sub) {
    case undefined:
    case "list":
      exactly(rest, [], "project list");
      return { name: "projectList" };
    case "new": {
      const [id] = exactly(rest, ["id"], "project new");
      return { name: "projectNew", id: nonBlank(id!, "project id"), settings: projectFlags(flags, false) };
    }
    case "set": {
      const [id] = exactly(rest, ["id"], "project set");
      const settings = projectFlags(flags, true);
      if (!Object.keys(settings).length) throw new UsageError("annex project set needs --name, --repo or --data");
      return { name: "projectSet", id: nonBlank(id!, "project id"), settings };
    }
    case "rule": {
      const [id, action, who] = exactly(rest, ["id", "action", "who"], "project rule");
      if (!APPROVAL_ACTIONS.includes(action as ApprovalAction)) throw new UsageError(`The action must be ${APPROVAL_ACTIONS.join(", ")}, got "${action}"`);
      if (!APPROVERS.includes(who as WhoApproves)) throw new UsageError(`Who must be ${APPROVERS.join(" or ")}, got "${who}"`);
      return { name: "projectRule", id: nonBlank(id!, "project id"), action: action as ApprovalAction, who: who as WhoApproves };
    }
    case "grant":
    case "revoke": {
      const [id, tokenName] = exactly(rest, ["id", "token"], `project ${sub}`);
      return { name: sub === "grant" ? "projectGrant" : "projectRevoke", id: nonBlank(id!, "project id"), tokenName: nonBlank(tokenName!, "token name") };
    }
    case "show":
    case "remove": {
      const [id] = exactly(rest, ["id"], `project ${sub}`);
      return { name: sub === "show" ? "projectShow" : "projectRemove", id: nonBlank(id!, "project id") };
    }
    default:
      throw new UsageError(`Unknown project command "${sub}". Use annex project, project new, show, set, rule, grant, revoke or remove`);
  }
}

function browserAccess(values: { browser?: boolean; site?: string[]; "local-site"?: string[] }): BrowserAccess | undefined {
  const sites = (values.site ?? []).map((site) => nonBlank(site, "--site name").trim());
  const local = (values["local-site"] ?? []).map((host) => nonBlank(host, "--local-site host").trim());
  return values.browser || sites.length || local.length ? { sites, local } : undefined;
}

export type Priority = "low" | "normal" | "high";

const PRIORITIES: Priority[] = ["low", "normal", "high"];

function priorityOf(value: string | undefined): { priority?: Priority } {
  if (value === undefined) return {};
  if (!PRIORITIES.includes(value as Priority)) throw new UsageError(`--priority must be ${PRIORITIES.join(", ")}, got "${value}"`);
  return { priority: value as Priority };
}

export type TierLevel = "read-only" | "workspace-write" | "commands" | "ask";

const TIER_LEVELS: TierLevel[] = ["read-only", "workspace-write", "commands", "ask"];

function tierLevel(value: string | undefined): { tier?: TierLevel } {
  if (value === undefined) return {};
  if (!TIER_LEVELS.includes(value as TierLevel)) throw new UsageError(`--tier must be ${TIER_LEVELS.join(", ")}, got "${value}"`);
  return { tier: value as TierLevel };
}

export type ApplyMode = "merge" | "ff" | "patch";

const APPLY_MODES: ApplyMode[] = ["merge", "ff", "patch"];

function applyMode(value: string | undefined): ApplyMode | undefined {
  if (value === undefined) return undefined;
  if (!APPLY_MODES.includes(value as ApplyMode)) throw new UsageError(`--mode must be merge, ff or patch, got "${value}"`);
  return value as ApplyMode;
}

function buildTokenCommand(positionals: string[]): Command {
  const [sub, ...rest] = positionals;
  switch (sub) {
    case undefined:
      return { name: "tokenInfo" };
    case "list":
      exactly(rest, [], "token list");
      return { name: "tokenList" };
    case "new": {
      const [tokenName] = exactly(rest, ["name"], "token new");
      return { name: "tokenNew", tokenName: nonBlank(tokenName!, "token name") };
    }
    case "revoke": {
      const [tokenName] = exactly(rest, ["name"], "token revoke");
      return { name: "tokenRevoke", tokenName: nonBlank(tokenName!, "token name") };
    }
    default:
      throw new UsageError(`Unknown token command "${sub}". Use annex token, token new, token list or token revoke`);
  }
}

const EVAL_SKILLS: EvalSkill[] = ["answer", "code", "research", "ops"];
const WHOLE_NUMBER = /^\d+$/;

function parseMaxModels(value: string): number {
  const max = Number(value.trim());
  if (!WHOLE_NUMBER.test(value.trim()) || max < 1) throw new UsageError(`--max needs a whole number of models of at least 1, got "${value}"`);
  return max;
}

const MAX_SHARE_DAYS = 30;

function parseShareDays(value: string): number {
  const days = Number(value);
  if (!WHOLE_NUMBER.test(value) || days < 1 || days > MAX_SHARE_DAYS) throw new UsageError(`--days needs a whole number from 1 to ${MAX_SHARE_DAYS}, got "${value}"`);
  return days;
}

function buildEvalCommand(positionals: string[], flags: Flags): Command {
  if (flags.skill !== undefined && !EVAL_SKILLS.includes(flags.skill as EvalSkill)) throw new UsageError("--skill must be answer, code, research or ops");
  if (flags.all && positionals.length) throw new UsageError("Give model ids or --all, not both");
  if (!flags.all && !positionals.length) throw new UsageError("Choose what to evaluate: give model ids or --all");
  if (flags.max !== undefined && !flags.all) throw new UsageError("--max applies only with --all");
  const selection = flags.all ? { all: true as const } : { models: positionals.map((id) => nonBlank(id, "model")) };
  const max = flags.max === undefined ? {} : { max: parseMaxModels(flags.max) };
  const skill = flags.skill === undefined ? {} : { skill: flags.skill as EvalSkill };
  return { name: "eval", ...selection, ...max, ...skill, yes: flags.yes === true };
}

function buildCommand(name: string, positionals: string[], flags: Flags): Command {
  onlyFor("--skill", flags.skill === undefined || name === "eval", name);
  onlyFor("--watch", !flags.watch || name === "start", name);
  onlyFor("--all", !flags.all || name === "stop" || name === "eval", name);
  onlyFor("--max", flags.max === undefined || name === "eval", name);
  onlyFor("--yes", !flags.yes || name === "eval" || name === "share", name);
  onlyFor("--address", flags.address === undefined || name === "phone", name);
  onlyFor("--days", flags.days === undefined || name === "share", name);
  onlyFor("--repo", flags.repo === undefined || name === "code" || name === "chat" || name === "acp" || name === "project" || name === "run", name);
  const runOptions = runFlagsGiven(flags);
  onlyFor(runOptions[0] ?? "", !runOptions.length || name === "run", name);
  const secretOptions = secretFlagsGiven(flags.secret);
  onlyFor(secretOptions[0] ?? "", !secretOptions.length || name === "secret", name);
  onlyFor("--project", flags.project === undefined || name === "start" || name === "code" || name === "chat" || name === "list", name);
  onlyFor("--name", flags.projectName === undefined || name === "project", name);
  onlyFor("--data", flags.data === undefined || name === "project", name);
  const inProject = flags.project === undefined ? {} : { project: nonBlank(flags.project, "project id") };
  onlyFor("--model", flags.model === undefined || name === "code" || name === "chat", name);
  onlyFor("--continue/--resume", flags.resume === undefined || name === "chat" || name === "code", name);
  onlyFor("--plan", !flags.plan || name === "chat" || name === "code", name);
  onlyFor("--print", !flags.print || name === "install" || name === "setup" || (name === "uninstall" && flags.system), name);
  onlyFor("--system", !flags.system || name === "install" || name === "uninstall", name);
  onlyFor("--purge", !flags.purge || (name === "uninstall" && flags.system), name);
  for (const [flag, given] of [["--tunnel", flags.tunnel !== undefined], ["--hostname", flags.hostname !== undefined], ["--credentials", flags.credentials !== undefined], ["--service", flags.service]] as const) {
    onlyFor(flag, !given || name === "setup", name);
  }
  onlyFor("--force", !flags.force || name === "install", name);
  onlyFor("--config", flags.config === undefined || name === "install", name);
  onlyFor("--mode", flags.mode === undefined || name === "apply", name);
  onlyFor("--container", !flags.container || name === "code", name);
  onlyFor("--browser, --site and --local-site", flags.browser === undefined || name === "code", name);
  onlyFor("--tier", flags.tier === undefined || name === "code" || name === "start", name);
  onlyFor("--target", flags.target === undefined || name === "apply", name);
  onlyFor("--base", flags.base === undefined || name === "pr", name);
  onlyFor("--title", flags.title === undefined || name === "pr", name);
  onlyFor("--draft", !flags.draft || name === "pr", name);
  onlyFor("--priority", flags.priority === undefined || name === "code" || name === "start", name);
  onlyFor("--file", !flags.files?.length || name === "start" || name === "code" || name === "message", name);
  const files = flags.files?.length ? { files: flags.files.map((path) => nonBlank(path, "--file path")) } : {};
  const following = name === "watch" || (name === "start" && flags.watch);
  onlyFor("--timeout", flags.idleSeconds === undefined || following, name);
  const idle = flags.idleSeconds === undefined ? {} : { idleSeconds: flags.idleSeconds };
  switch (name) {
    case "eval":
      return buildEvalCommand(positionals, flags);
    case "share": {
      const [id] = exactly(positionals, ["task or preview"], name);
      return { name, id: nonBlank(id!, "task or preview id"), ...(flags.days === undefined ? {} : { days: parseShareDays(flags.days) }), yes: flags.yes === true };
    }
    case "phone": {
      const [phoneName] = positionals.length ? exactly(positionals, ["name"], name) : [];
      return { name, ...(phoneName === undefined ? {} : { phoneName: nonBlank(phoneName, "phone name") }), ...(flags.address === undefined ? {} : { address: nonBlank(flags.address, "address") }) };
    }
    case "network": {
      const [action = "status", ...rest] = positionals;
      if (!NETWORK_ACTIONS.includes(action as NetworkAction)) throw new UsageError(`network takes ${NETWORK_ACTIONS.join(", ")}, got "${action}"`);
      if (["status", "link", "unlink"].includes(action)) {
        exactly(rest, [], `network ${action}`);
        return { name, action: action as NetworkAction };
      }
      const [id] = exactly(rest, ["id"], `network ${action}`);
      if (!WHOLE_NUMBER.test(id!)) throw new UsageError(`network ${action} needs the fix's number, got "${id}"`);
      return { name, action: action as NetworkAction, fix: Number(id) };
    }
    case "shares":
      exactly(positionals, [], name);
      return { name };
    case "secrets":
      exactly(positionals, [], name);
      return { name };
    case "secret":
      return buildSecretCommand(positionals, flags.secret);
    case "unshare": {
      const [id] = exactly(positionals, ["id"], name);
      return { name, id: nonBlank(id!, "share link id") };
    }
    case "help":
      exactly(positionals, [], name);
      return { name };
    case "start": {
      const [request] = exactly(positionals, ["request"], name);
      return { name, request: nonBlank(request!, "request"), watch: flags.watch, ...idle, ...tierLevel(flags.tier), ...priorityOf(flags.priority), ...inProject, ...files };
    }
    case "code": {
      if (positionals.length === 0) {
        // No request: an interactive session in this folder, through the same chats the app shows.
        for (const [flag, given] of [["--container", flags.container], ["--browser", flags.browser !== undefined], ["--tier", flags.tier !== undefined], ["--priority", flags.priority !== undefined], ["--file", Boolean(flags.files?.length)]] as const) {
          if (given) throw new UsageError(`${flag} is for a code request, not the interactive session`);
        }
        return { name: "chat", coding: true, ...(flags.repo ? { repo: flags.repo } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.resume ? { resume: flags.resume } : {}), plan: flags.plan === true, ...inProject };
      }
      if (flags.resume !== undefined || flags.plan) throw new UsageError("--continue, --resume and --plan are for the interactive session (annex code with no request)");
      const [request] = exactly(positionals, ["request"], name);
      return { name, request: nonBlank(request!, "request"), ...(flags.repo ? { repo: flags.repo } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.container ? { container: true } : {}), ...(flags.browser ? { browser: flags.browser } : {}), ...tierLevel(flags.tier), ...priorityOf(flags.priority), ...inProject, ...files };
    }
    case "chat":
      exactly(positionals, [], name);
      return { name, ...(flags.repo ? { repo: flags.repo } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.resume ? { resume: flags.resume } : {}), plan: flags.plan === true, ...inProject };
    case "acp":
      exactly(positionals, [], name);
      return { name, ...(flags.repo ? { repo: flags.repo } : {}) };
    case "repos":
    case "queue":
      exactly(positionals, [], name);
      return { name };
    case "list":
      exactly(positionals, [], name);
      return { name, ...inProject };
    case "project":
      return buildProjectCommand(positionals, flags);
    case "watch": {
      const [id] = exactly(positionals, ["id"], name);
      return { name, id: id!, ...idle };
    }
    case "apply": {
      const [id] = exactly(positionals, ["id"], name);
      const mode = applyMode(flags.mode);
      if (mode === "patch" && flags.target !== undefined) throw new UsageError("--target does not apply to a patch");
      return { name, id: id!, ...(mode ? { mode } : {}), ...(flags.target !== undefined ? { target: nonBlank(flags.target, "target branch") } : {}) };
    }
    case "pr": {
      const [id] = exactly(positionals, ["id"], name);
      return {
        name,
        id: id!,
        ...(flags.base !== undefined ? { base: nonBlank(flags.base, "base branch") } : {}),
        ...(flags.title !== undefined ? { title: nonBlank(flags.title, "title") } : {}),
        ...(flags.draft ? { draft: true } : {}),
      };
    }
    case "checks":
    case "reviews":
    case "cancel":
    case "show":
    case "log":
    case "diff":
    case "reject":
    case "approve": {
      const [id] = exactly(positionals, ["id"], name);
      return { name, id: id! };
    }
    case "message": {
      const [id, note] = exactly(positionals, ["id", "note"], name);
      return { name, id: id!, note: nonBlank(note!, "note"), ...files };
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
    case "token":
      return buildTokenCommand(positionals);
    case "install": {
      exactly(positionals, [], name);
      return { name, print: flags.print, force: flags.force, system: flags.system, ...(flags.config === undefined ? {} : { config: nonBlank(flags.config, "config path") }) };
    }
    case "uninstall":
      exactly(positionals, [], name);
      return { name, system: flags.system, print: flags.print, purge: flags.purge };
    case "setup": {
      exactly(positionals, [], name);
      const setup = { service: flags.service === true, print: flags.print, ...(flags.tunnel !== undefined ? { tunnel: flags.tunnel } : {}), ...(flags.hostname !== undefined ? { hostname: flags.hostname.toLowerCase() } : {}), ...(flags.credentials !== undefined ? { credentials: nonBlank(flags.credentials, "credentials file") } : {}) };
      checkSetupFlags(setup);
      return { name, ...setup };
    }
    case "doctor":
    case "open":
      exactly(positionals, [], name);
      return { name };
    case "run":
      return buildRunCommand(positionals, flags);
    case "runs":
      exactly(positionals, [], name);
      return { name: "runList" };
    case "alerts":
      exactly(positionals, [], name);
      return { name: "alerts" };
    case "watchers":
      exactly(positionals, [], name);
      return { name: "watchers" };
    case "watcher": {
      const [sub, watcher, ...extra] = positionals;
      if (sub !== "check" || !watcher?.trim() || extra.length) throw new UsageError("Usage: annex watcher check <name>");
      return { name: "watcherCheck", watcher };
    }
    default:
      throw new UsageError(`Unknown command "${name}"`);
  }
}

/** A long word that starts with a dash and can only be a token made before tokens stopped starting with one. */
const DASHED_TOKEN = /^-[A-Za-z0-9_-]{20,}$/;

export function parseInvocation(argv: string[], env: Record<string, string | undefined>): Invocation {
  let parsed;
  try {
    parsed = parseArgs({ args: markDashedValues(argv), options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = parsed;
  const json = values.json === true;
  if (values.help) return { command: { name: "help" }, server: DEFAULT_SERVER, json };
  const [name, ...rest] = positionals;
  if (name === undefined) throw new UsageError("No command given");
  const idleSeconds = values.timeout === undefined ? undefined : parseIdleSeconds(values.timeout);
  const command = buildCommand(name, rest, { skill: values.skill, max: values.max, yes: values.yes === true, days: values.days?.trim(), watch: values.watch === true, all: values.all === true, print: values.print === true, force: values.force === true, system: values.system === true, purge: values.purge === true, config: values.config, idleSeconds, repo: values.repo?.trim(), model: values.model?.trim(), resume: values.resume?.trim() || (values.continue ? "latest" : undefined), plan: values.plan === true, mode: values.mode?.trim(), target: values.target?.trim(), container: values.container === true, browser: browserAccess(values), tier: values.tier?.trim(), base: values.base?.trim(), title: values.title?.trim(), draft: values.draft === true, priority: values.priority?.trim(), tunnel: values.tunnel?.trim(), hostname: values.hostname?.trim(), address: values.address?.trim(), credentials: values.credentials?.trim(), service: values.service === true, project: values.project?.trim(), projectName: values.name, data: values.data?.trim(), files: values.file, allow: values.allow?.trim(), metric: values.metric?.trim(), stall: values.stall?.trim(), above: values.above?.trim(), below: values.below?.trim(), goal: values.goal?.trim(), secret: { hosts: values.hosts, header: values.header?.trim(), programs: values.programs, env: values.env?.trim(), projects: values.projects, jobs: values.jobs, tokens: values.tokens, "trust-programs": values["trust-programs"], "stop-running": values["stop-running"], "keep-running": values["keep-running"] } });
  if (values.token !== undefined && !values.token.trim()) throw new UsageError("--token needs a token, got an empty value");
  if (name === "install" || name === "uninstall") {
    onlyFor("--server", values.server === undefined, name);
    onlyFor("--token", values.token === undefined, name);
  }
  const serverValue = values.server ?? (env.ANNEX_SERVER?.trim() ? env.ANNEX_SERVER : DEFAULT_SERVER);
  const token = values.token?.trim();
  return { command, server: normalizeServer(serverValue), ...(token ? { token } : {}), json };
}
