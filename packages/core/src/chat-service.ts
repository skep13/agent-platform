import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { chatSystemPrompt, approvalKey, expandMentions, rememberable } from "./chat.js";
import { backupFolder } from "./backup.js";
import { asksEveryTime, type Tier } from "./safety.js";
import { detectRuntime, wantsContainer, type ContainerSettings, type JobContainer, type RuntimeDetector } from "./containers.js";
import { addEarlier, wholeChat } from "./earlier.js";
import { compactMessages, estimateTokens, SUMMARY_INSTRUCTION } from "./context.js";
import { parseArgs, runAgent, type AgentStep } from "./agent.js";
import type { ProviderConfig } from "./config.js";
import type { AgentMessage, ToolCall, TurnFn } from "./llm.js";
import { profileFor, profileOf, type ModelProfile } from "./profiles.js";
import { EFFORTS, type Effort, type Model, type Registry } from "./registry.js";
import {
  applySandbox,
  commitSandbox,
  createSandbox,
  snapshotOf,
  takeWork,
  diffSandbox,
  headSha,
  newChatCopyId,
  removeSandbox,
  reopenSandbox,
  repoRoot,
  resetSandbox,
  treeOf,
  type DiffResult,
  type Sandbox,
} from "./sandbox.js";
import { youPrompt } from "./you.js";
import { aboutOwnerPrompt, asTyped, knowledgePrompt, knowledgeTools, learnRequest, type ProjectMemory } from "./knowledge.js";
import type { ChatFilter } from "./chat-search.js";
import { chatOnSharedFolder, isSharedFolder, opensOnSharedFolder } from "./shared-folder.js";
import { DATA_LEVEL_OF_REMOVED_PROJECT, type ProjectStore } from "./projects.js";
import type { Browser } from "./browser.js";
import { loadInstructions } from "./instructions.js";
import { ACCOUNT_PROVIDER, accountPrompt, type Accounts } from "./accounts.js";
import { DEFAULT_CONFIG } from "./config.js";
import { AUTO_NOTE, decide, FINISH_IT, isWebRequest, outcome, saysUnfinished, type Reviewer } from "./auto.js";
import { Background, checkCommandTool } from "./background.js";
import { browserTools, type BrowserEvent } from "./browser-tools.js";
import { newSessionId, SessionStore, type AccountSession, type SavedSession } from "./sessions.js";
import type { ScheduleCreator } from "./schedules.js";
import { OWNER_ONLY_TIER } from "./owner-tools.js";
import { startRunTool, type RunRequest } from "./run-tool.js";
import type { SecretDesk, SecretUser } from "./secret-tools.js";
import { HARNESS_MARK, Thinking, withoutThoughts } from "./agent.js";
import { exploreTool } from "./explore.js";
import { lastSaid, secondLookOn, takeSecondLook } from "./second-look.js";
import type { CheckReport } from "./harness.js";
import { Leftovers, type ChatKind } from "./coding.js";
import { MadeFiles } from "./made-files.js";
import { NamedCommands } from "./named-commands.js";
import { applyMessage, noteChecks, proofOf, type CheckRecord, type Proof } from "./proof.js";
import { UntrustedGitError } from "./git-hardening.js";
import { clip, createRunCommand, DEFAULT_COMMAND_POLICY, describeCall, fail, normalizeArgs, type Tool } from "./tools.js";
import { createTodoTool, defaultTools, READ_ONLY, type TodoItem } from "./tools-extra.js";
import { createPreviewTool, PREVIEW_NOTE, type Preview, type PreviewStore } from "./previews.js";
import { cloudOffer, cloudQuestion, cloudRefused, consentTo, readConsent, type CloudConsent } from "./cloud-consent.js";
import { afterLook, FIRST_LOOK_MS, fixRequest, MOST_TRIES, newPull, pullIn, pullOpenedBy, watchPullTool, type PullStatus, type WatchedPull } from "./pull-watch.js";
import type { PullRequestRef } from "./github.js";
import { MOST_GOING_ON, MOST_SIDE_CHATS, MOST_STARTED, sideChatTools, sideReport, type SideChat, type SideOf, type SideState } from "./side-chats.js";
import { TurnWatch, type TurnFacts } from "./turn-facts.js";
import type { DataLevel, DataView, ProviderRule } from "./data-policy.js";
import { Guard, OWNER_NAME, type BudgetNotice, type Job } from "./guard.js";
import { checkHandoffRequest, HandoffError, handoffNote, handoffPrompt, handoffTool, lastOwnerMessage, rememberOwnerTurn, savedOwnerTurns, type HandoffAsk, type JobStarter, type OwnerTurn } from "./handoff.js";

/** What a client can see happen in a chat. Sent over the event stream, in order, each with a number. */
const CUT_OFF = '(The service stopped before it could answer. Changes made until then are kept. Say "continue" to go on.)';

/** Owner tools plan mode keeps: it can look at jobs, not make or delete them or forget notes. */
const READ_ONLY_OWNER = new Set(["list_jobs"]);
const NOTE_WRITERS = new Set(["remember", "forget"]);

export type ChatEvent =
  | { type: "status"; status: ChatStatus }
  | { type: "user"; text: string; attached: string[] }
  | { type: "text"; delta: string }
  /** What the model says to itself before it answers or acts, where that is known. `thought` ends it. */
  | { type: "thinking"; delta: string }
  | { type: "thought"; seconds: number }
  | { type: "step_start"; call: string }
  | BrowserEvent
  | { type: "step"; call: string; ok: boolean; output: string }
  | { type: "approval"; id: string; command: string; reason: string; tier?: Tier; everyTime?: boolean }
  | { type: "approval_answer"; id: string; decision: Decision }
  | { type: "todo"; items: TodoItem[] }
  | { type: "compact"; before: number; after: number }
  | { type: "changes"; files: string[] }
  | { type: "notice"; text: string }
  | { type: "done"; summary: string; stopReason: string; checks?: CheckReport; facts?: TurnFacts }
  | { type: "error"; message: string; facts?: TurnFacts }
  | { type: "mode"; mode: Mode; auto?: true }
  /** null: as hard as the model does by itself. */
  | { type: "effort"; effort: Effort | null }
  | { type: "model"; model: string }
  | { type: "handoff"; task: string; request: string }
  /** A chat this one started, whenever its state changes. */
  | { type: "side"; id: string; title: string; status: ChatStatus }
  | { type: "pull"; pull: WatchedPull | null }
  | { type: "preview"; preview: Preview }
  | { type: "secret"; name: string; use: string }
  | ({ type: "budget" } & BudgetNotice);

/** Long enough to be left alone for hours. The context is summarised on the way. */
const AUTO_TURNS = 400;
const DOES_SOMETHING = new Set(["run_command", "write_file", "edit_file"]);
const AUTO_COMMAND_MS = 20 * 60_000;

const MAY = {
  read: "You can look but not change anything.",
  edit: "You can change files here. The owner is asked about commands that need their yes.",
  auto: AUTO_NOTE.trim(),
};

/** Inside Codex's sandbox every address looks unreachable, and models have reported that as the answer. */
const NEEDS_NETWORK: Record<string, string> = {
  chatgpt: ' Your sandbox has no network, not even the local one. Run a command that needs it (curl, ssh, git push, gh) with sandbox_permissions "require_escalated" and a short justification from the first try. "Couldn\'t connect" inside the sandbox says nothing about the machine.',
  claude: " If you have a sandbox, a command that needs the network, such as git push, gh or ssh, has to run outside it: ask for that.",
};

/** Claude reads a project's instructions by itself only in folders it was told to trust, and Codex reads only AGENTS.md. */
function projectNotes(account: string, root: string): string {
  if (account === "chatgpt" && existsSync(join(root, "AGENTS.md"))) return "";
  const text = loadInstructions(root);
  return text ? `Project instructions from the owner. A line that starts with @ names another file to read, and a long file is cut here, so read the rest:\n${text}` : "";
}

export type ChatStatus = "idle" | "running" | "waiting";
export type Mode = "plan" | "build";
export type Decision = "once" | "always" | "deny";

export type Approver = (req: { command: string; reason: string; pin?: (addresses: string[]) => void; tier?: Tier; secret?: string; ownerOnly?: boolean; program?: true }) => Promise<boolean>;

export type RunStarter = (given: RunRequest) => { id: string; name: string };

export class ChatStateError extends Error {
  constructor(
    message: string,
    readonly kind: "not_found" | "conflict" | "unavailable" | "invalid",
  ) {
    super(message);
  }
}

export interface ChatSummary {
  id: string;
  title: string;
  repo: string;
  branch: string;
  model: string | null;
  mode: Mode;
  /** May leave Read only. Only for a chat that is open. */
  canAct?: boolean;
  auto?: true;
  /** How hard the owner wants it to think. Missing: as the model does by itself. */
  effort?: Effort;
  status: ChatStatus;
  updated: string;
  created: string;
  todos: TodoItem[];
  /** What the last turn came to. */
  last?: TurnFacts;
  /** The chat that started this one. */
  from?: string;
  /** The scheduled job this is a run of: its id, or "" for a run from before that was kept. */
  job?: string;
  /** The chats this one started. */
  sides?: (SideChat & { status: ChatStatus })[];
  pull?: WatchedPull;
  /** How full the model's context is, 0 to 100. */
  contextPct: number;
  data: DataLevel;
  providers?: ProviderRule;
  by: string;
  project?: string;
}

export interface ChatMessageView {
  role: "user" | "assistant" | "tool" | "thinking";
  /** For a tool, the call; its result is in `output`. */
  text: string;
  output?: string;
  /** How long it thought. */
  seconds?: number;
}

export interface ChatServiceDeps {
  registry: Registry;
  /** The app's name (brand.name), which the agent uses for itself. */
  name?: string;
  turn: TurnFn;
  /** Finds out how much a model holds from the server it runs on. */
  learnContext?: (provider: ProviderConfig, model: string) => Promise<void>;
  /** The owner's own Claude and ChatGPT sign-ins. */
  accounts?: Accounts;
  /** Folder for saved chats (the same one the terminal uses, ~/.annex). */
  home: string;
  /** Where working copies are made. */
  sandboxDir: string;
  repos: () => { name: string; path: string }[];
  resolveRepo: (given?: string) => string | null;
  /** Tools from MCP servers and Annex, offered next to the built-in ones in the owner's chats. */
  extraTools?: (view: DataView, unattended: boolean) => Tool[];
  tokenTools?: () => Tool[];
  /** A browser the agent drives in chats the owner is in, and the owner can take over. */
  browser?: Browser;
  browserForTokens?: boolean;
  /** Tools only for chats the owner is in (memory and schedules), never for unattended runs. */
  ownerTools?: (view: DataView, project?: ProjectMemory, creator?: ScheduleCreator) => Tool[];
  container?: ContainerSettings;
  detectRuntime?: RuntimeDetector;
  instance?: string;
  guard?: Guard;
  projects?: ProjectStore;
  startJob?: JobStarter;
  startRun?: RunStarter;
  /** Reads how a pull request does. Unset: none is followed. */
  pullStatus?: PullStatus;
  /** Where previews the agent shows are kept. Unset: no show_preview tool. */
  previews?: PreviewStore;
  secrets?: SecretDesk;
}

interface Pending {
  id: string;
  command: string;
  reason: string;
  tier?: Tier;
  resolve: (d: Decision) => void;
  answeredBy?: string;
}

interface Live {
  id: string;
  /** Its commands that are still running. */
  background?: Background;
  /** What Auto's check said about the last command it refused. */
  whyRefused?: string;
  /** When it was last saved: chat lists put the newest first, and `--continue` takes it. */
  updated?: string;
  sandbox: Sandbox;
  base: string;
  checkpoints: string[];
  checked: CheckRecord[];
  history: AgentMessage[];
  /** What was said before the part that is now a summary. */
  earlier: AgentMessage[];
  todos: TodoItem[];
  last?: TurnFacts;
  side?: SideOf;
  sides: SideChat[];
  pull?: WatchedPull;
  /** What its side chats said that it has not heard yet. */
  reports: string[];
  /** A tool that waits for the next report. */
  hearing?: (report: string) => void;
  /** Counted since the owner last wrote. */
  startedSides: number;
  wentOn: number;
  /** The owner stopped it: nothing makes it go on but the owner. */
  isHalted?: true;
  mode: Mode;
  model: Model | null;
  title: string;
  created: string;
  status: ChatStatus;
  abort: AbortController | null;
  pending: Map<string, Pending>;
  always: Set<string>;
  alwaysFromTokens: Set<string>;
  tokenTouched: boolean;
  turnBy: string;
  turnToken?: string;
  /** Messages sent while the agent works, not yet handed to it. */
  notes: { expanded: string; text: string; isReport?: true }[];
  /** The agent is still taking its steps, so a new message will be read. */
  takingNotes: boolean;
  seq: number;
  /** The number of the last event before the running turn. */
  turnSeq: number;
  /** A Claude or ChatGPT turn that is running: how long the history was before it. What came since is in the events. */
  turnFrom?: number;
  /** Started by a schedule or a message: no one is watching, so questions are refused. */
  unattended: boolean;
  /** For unattended chats: answers a command that is not on the allowed list. */
  approver?: Approver;
  log: { seq: number; event: ChatEvent }[];
  listeners: Set<(seq: number, event: ChatEvent) => void>;
  /** Only the owner turns this on, and only their own turns use it. */
  auto?: true;
  hasCopy?: true;
  effort?: Effort;
  accountSession?: AccountSession;
  /** Passes a message on to a Claude or ChatGPT session that is working. */
  steer?: (text: string) => boolean;
  data: DataLevel;
  providers?: ProviderRule;
  cloudModel?: CloudConsent;
  by: string;
  byToken?: string;
  project?: string;
  onSharedFolder?: boolean;
  schedule?: string;
  job?: string;
  secretsWithoutAsking?: string[];
  ownerTurns: OwnerTurn[];
  /** Pages this chat read with web_fetch (URL to title), for a report's sources. */
  fetched: Map<string, string>;
}

type ProjectAccess = "none" | "full" | "locked";

const madeByToken = (saved: SavedSession): boolean => saved.by !== undefined && saved.by !== OWNER_NAME;
/** Until 0.2.1 a job's run was a chat with a clock or a hook before its title. */
const OLD_RUN_TITLE = /^(?:\u23f0|\u{1fa9d}) /u;

const savedOnSharedFolder = (saved: SavedSession): boolean => chatOnSharedFolder(saved.onSharedFolder, saved.repo);

const madeBy = (saved: SavedSession, creator: ScheduleCreator): boolean =>
  saved.by !== undefined && saved.by.toLowerCase() === creator.by.toLowerCase() && saved.byToken !== undefined && saved.byToken === creator.byToken;

const writtenOnlyByOwner = (saved: SavedSession): boolean => !madeByToken(saved) && saved.tokenTouched !== true;

const EVERY_CHAT: ChatFilter = () => true;

function chatsShownTo(creator: ScheduleCreator | undefined, runsJailed: boolean): ChatFilter {
  if (creator !== undefined) return (saved) => madeBy(saved, creator) || !savedOnSharedFolder(saved);
  return runsJailed ? EVERY_CHAT : writtenOnlyByOwner;
}

function savedUnattended(saved: SavedSession): boolean {
  if (saved.unattended !== undefined) return saved.unattended;
  return madeByToken(saved) && OLD_RUN_TITLE.test(saved.title);
}

/** Which scheduled job a saved chat is a run of. "" when it is so old that only its title says it is one. */
const jobOf = (saved: SavedSession): string | undefined => saved.job ?? (saved.unattended !== false && OLD_RUN_TITLE.test(saved.title) ? "" : undefined);
const titleOf = (saved: SavedSession): string => (saved.job === undefined && jobOf(saved) === "" ? saved.title.replace(OLD_RUN_TITLE, "") : saved.title);

const PROJECT_BOUND_TOOLS = new Set(["remember", "forget", "search_chats", "list_jobs", "cancel_job", "schedule_job"]);
const GRANT_GONE = "This chat's project is no longer open to the person who sent the message, so this tool is off.";

const LOG_KEPT = 600;
const MAX_TEXT = 20_000;
const MAX_NOTES = 5;
const TOOL_VIEW_CHARS = 1_500;

/**
 * Chats that live in the core, so the terminal and the desktop app work on the same ones. A chat is
 * a saved conversation plus its own working copy of a repository; the owner's checkout changes only on apply.
 */
/**
 * A folder the owner points at from this machine. The home folder itself, anything above it and the
 * hidden folders in it (keys, tokens) are refused.
 */
export function checkFolder(given: string, home = homedir()): string {
  let real: string;
  try {
    real = realpathSync.native(given);
    if (!statSync(real).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new ChatStateError(`"${given}" is not a folder on this machine.`, "invalid");
  }
  const realHome = realpathSync.native(home);
  const inHome = relative(real, realHome);
  if (!inHome || !(inHome === ".." || inHome.startsWith(`..${sep}`) || isAbsolute(inHome))) throw new ChatStateError("That folder is too wide (your home folder or above it). Go into a project or documents folder first.", "invalid");
  const fromHome = relative(realHome, real);
  if (fromHome.split(sep).some((part) => part.startsWith(".") && part !== "..")) throw new ChatStateError("Hidden folders in your home folder are off limits.", "invalid");
  return real;
}

function onlyOwnerAnswers(tool: Tool): Tool {
  return {
    spec: tool.spec,
    run: (args, ctx) => {
      const approve = ctx.approve;
      return tool.run(args, approve ? { ...ctx, approve: (req) => approve({ ...req, tier: OWNER_ONLY_TIER }) } : ctx);
    },
  };
}

/** A chat on a plain folder (not a git repository) has no working copy, so it can only read. */
const readOnlyFolder = (s: Sandbox): boolean => s.branch === "";

export class ChatService {
  private live = new Map<string, Live>();
  private looks = new Map<string, NodeJS.Timeout>();
  private store: SessionStore;
  private guard: Guard;

  get previewStore(): PreviewStore | undefined {
    return this.deps.previews;
  }

  constructor(private deps: ChatServiceDeps) {
    this.store = new SessionStore(deps.home);
    this.guard = deps.guard ?? new Guard(() => deps.registry.list());
  }

  readonly hide = (text: string): string => this.deps.secrets?.mask.hide(text) ?? text;

  private hideIn<T>(value: T): T {
    return this.deps.secrets?.mask.hideIn(value) ?? value;
  }

  private secretUser(l: Live, actor: string): SecretUser {
    const access = [l.by, actor].map((name) => this.projectAccess(l, name));
    return {
      ids: access.includes("locked") ? [] : [l.id, ...(l.schedule === undefined ? [] : [l.schedule])],
      ...(l.project === undefined ? {} : { project: l.project }),
      hasProject: access.every((each) => each === "full"),
      byToken: this.causedByToken(l, actor),
      ...(l.schedule === undefined || l.secretsWithoutAsking === undefined ? {} : { unattended: { job: l.schedule, secrets: l.secretsWithoutAsking } }),
    };
  }

  private secretTools(l: Live, actor: string): Tool[] {
    if (l.mode === "plan" || !this.deps.secrets) return [];
    return this.deps.secrets.tools(() => this.secretUser(l, actor), (name, use) => this.emit(l, { type: "secret", name, use }));
  }

  private jobOf(l: Live, by = l.by): Job {
    return { data: this.levelOf(l), by, ref: l.id, onBudget: (notice) => this.emit(l, { type: "budget", ...notice }), ...(l.providers ? { providers: l.providers } : {}), ...(l.cloudModel === undefined || this.projectGone(l) ? {} : { cloudModel: l.cloudModel }), ...(l.project === undefined ? {} : { project: l.project }) };
  }

  // ---- lookup

  list(): ChatSummary[] {
    const seen = new Set<string>();
    const out: ChatSummary[] = [];
    for (const l of this.live.values()) {
      seen.add(l.id);
      out.push(this.summary(l));
    }
    for (const s of this.store.list()) if (!seen.has(s.id)) out.push(this.savedSummary(s));
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }

  scope(id: string): { by: string; byToken?: string; project?: string; unattended: boolean; onSharedFolder: boolean } | null {
    const l = this.live.get(id);
    if (l) return { by: l.by, ...(l.byToken === undefined ? {} : { byToken: l.byToken }), ...(l.project === undefined ? {} : { project: l.project }), unattended: l.unattended, onSharedFolder: chatOnSharedFolder(l.onSharedFolder, l.sandbox.repo) };
    const saved = this.store.load(id);
    if (!saved) return null;
    return { by: saved.by ?? OWNER_NAME, ...(saved.byToken === undefined ? {} : { byToken: saved.byToken }), ...(saved.project === undefined ? {} : { project: saved.project }), unattended: savedUnattended(saved), onSharedFolder: savedOnSharedFolder(saved) };
  }

  projectRepo(project: string | undefined): string | undefined {
    const repo = project === undefined ? undefined : this.deps.projects?.get(project)?.repo;
    return repo !== undefined && this.deps.resolveRepo(repo) !== null ? repo : undefined;
  }

  private projectGone(l: Live): boolean {
    return l.project !== undefined && !this.deps.projects?.get(l.project);
  }

  dataLevelsOf(id: string): (DataLevel | undefined)[] | null {
    const chat = this.live.get(id) ?? this.store.load(id);
    if (!chat) return null;
    const own = chat.data ?? this.guard.jobLevel(undefined, true);
    return chat.project === undefined ? [own] : [own, this.deps.projects?.dataBase(chat.project, this.guard.installLevel)];
  }

  private levelOf(l: Live): DataLevel {
    return this.projectGone(l) ? DATA_LEVEL_OF_REMOVED_PROJECT : l.data;
  }

  private whileGranted(l: Live, actor: string, tool: Tool): Tool {
    if (l.project === undefined || !PROJECT_BOUND_TOOLS.has(tool.spec.name)) return tool;
    return { spec: tool.spec, run: async (args, ctx) => (this.projectAccess(l, actor) === "full" ? tool.run(args, ctx) : fail(GRANT_GONE)) };
  }

  private projectAccess(l: Live, actor: string): ProjectAccess {
    if (l.project === undefined) return "none";
    if (this.projectGone(l) || !this.deps.projects!.actorGranted(actor, l.project)) return "locked";
    return "full";
  }

  /** `since` is where to start following: the messages cover everything before it. */
  async get(id: string): Promise<{ chat: ChatSummary; messages: ChatMessageView[]; since: number; previews: Preview[] }> {
    const l = await this.open(id);
    return { chat: this.summary(l), messages: this.hideIn(viewOf(wholeChat({ earlier: l.earlier, history: l.history.slice(0, l.turnFrom) }))), since: l.status === "idle" ? l.seq : l.turnSeq, previews: this.deps.previews?.forChat(id) ?? [] };
  }

  private recordingFetches(l: Live, tool: Tool): Tool {
    return {
      spec: tool.spec,
      run: async (args, ctx) => {
        const result = await tool.run(args, ctx);
        if (result.ok && typeof args.url === "string") {
          try {
            const url = new URL(args.url);
            url.hash = "";
            l.fetched.set(url.href, "");
          } catch {
            /* the tool already refused it */
          }
        }
        return result;
      },
    };
  }

  /** May leave Read only: in a working copy, or the owner's own chat in the shared folder, where changes are made to the files themselves. */
  private mayAct(l: Live): boolean {
    return !readOnlyFolder(l.sandbox) || (!l.unattended && l.by === OWNER_NAME && l.byToken === undefined && !l.tokenTouched && isSharedFolder(l.sandbox.repo));
  }

  /** The shared folder has no undo, so it is copied once before a chat's first turn that may change it. */
  private keepCopy(l: Live): void {
    if (l.hasCopy || l.mode !== "build" || l.unattended || !readOnlyFolder(l.sandbox)) return;
    l.hasCopy = true;
    try {
      backupFolder(l.sandbox.repo, this.deps.home);
    } catch {
      this.emit(l, { type: "notice", text: "The shared folder is too big to copy first, so a change to its files can't be taken back. Commands and everything else work as usual." });
    }
  }

  private summary(l: Live): ChatSummary {
    return {
      id: l.id,
      title: l.title,
      repo: l.sandbox.repo,
      branch: l.sandbox.branch,
      model: l.model?.id ?? null,
      mode: l.mode,
      canAct: this.mayAct(l),
      ...(l.auto ? { auto: true as const } : {}),
      ...(l.effort ? { effort: l.effort } : {}),
      status: l.status,
      updated: l.updated ?? l.created,
      created: l.created,
      todos: l.todos,
      ...(l.last ? { last: l.last } : {}),
      ...(l.side ? { from: l.side.from } : {}),
      ...(l.job === undefined ? {} : { job: l.job }),
      ...(l.pull ? { pull: l.pull } : {}),
      ...(l.sides.length ? { sides: l.sides.map((s) => ({ ...s, status: this.live.get(s.id)?.status ?? ("idle" as const) })) } : {}),
      contextPct: Math.min(100, Math.round((estimateTokens(l.history) / (this.profileIn(l).contextTokens || 8192)) * 100)),
      data: this.levelOf(l),
      ...(l.providers ? { providers: l.providers } : {}),
      by: l.by,
      ...(l.project === undefined ? {} : { project: l.project }),
    };
  }

  private savedSummary(s: SavedSession): ChatSummary {
    const job = jobOf(s);
    return { id: s.id, title: titleOf(s), repo: s.repo, branch: s.branch, model: s.provider && s.model ? (s.provider === ACCOUNT_PROVIDER ? s.model : `${s.provider}/${s.model}`) : null, mode: s.mode, ...(s.auto ? { auto: true as const } : {}), ...(s.effort ? { effort: s.effort } : {}), status: "idle", updated: s.updated, created: s.created, todos: s.todos ?? [], ...(s.last ? { last: s.last } : {}), ...(s.side ? { from: s.side.from } : {}), ...(job === undefined ? {} : { job }), ...(s.pull ? { pull: s.pull } : {}), contextPct: 0, data: s.data ?? this.guard.jobLevel(undefined, true), ...(s.providers ? { providers: s.providers } : {}), by: s.by ?? OWNER_NAME, ...(s.project === undefined ? {} : { project: s.project }) };
  }

  /** A chat in memory, loading it from its saved file if the core was restarted. */
  private async open(id: string): Promise<Live> {
    const hit = this.live.get(id);
    if (hit) return hit;
    const saved = this.store.load(id);
    if (!saved) throw new ChatStateError("No such chat.", "not_found");
    const sandbox = saved.branch === "" ? { path: checkFolder(saved.repo), repo: saved.repo, branch: "" } : ((await reopenSandbox(saved.repo, saved.sandboxPath, saved.branch)) ?? (await this.freshSandbox(saved.repo)));
    const reopened = sandbox.branch === saved.branch;
    const l = this.blank(id, sandbox, titleOf(saved), saved.created);
    l.job = jobOf(saved);
    l.updated = saved.updated;
    l.mode = saved.branch === "" ? "plan" : saved.mode;
    if (saved.auto === true && l.mode === "build") l.auto = true;
    l.effort = EFFORTS.find((e) => e === saved.effort);
    l.accountSession = saved.accountSession;
    l.history = saved.history;
    l.earlier = Array.isArray(saved.earlier) ? saved.earlier : [];
    l.ownerTurns = savedOwnerTurns(saved.ownerTurns);
    l.fetched = new Map((saved.fetched ?? []).filter((u): u is string => typeof u === "string").map((u) => [u, ""]));
    l.todos = saved.todos ?? [];
    l.last = saved.last;
    l.sides = saved.sides ?? [];
    l.pull = saved.pull;
    if (saved.side) l.side = { from: saved.side.from, start: saved.side.start, root: saved.side.root, ...(saved.side.taken ? { taken: saved.side.taken } : {}) };
    l.base = readOnlyFolder(sandbox) ? "" : reopened ? saved.base : await headSha(sandbox);
    l.checkpoints = reopened ? saved.checkpoints : [];
    if (!reopened && l.side) l.side = { from: l.side.from, start: l.base, root: l.base };
    l.checked = reopened ? (saved.checked ?? []) : [];
    l.data = saved.data ?? this.guard.jobLevel(undefined, true);
    l.providers = saved.providers;
    l.cloudModel = readConsent(saved.cloudModel, "chat");
    l.by = saved.by ?? OWNER_NAME;
    l.byToken = saved.byToken;
    l.project = saved.project;
    l.unattended = savedUnattended(saved);
    l.onSharedFolder = saved.onSharedFolder;
    l.tokenTouched = saved.tokenTouched === true;
    // After a restart the accounts may not have been looked at yet.
    if (saved.provider === ACCOUNT_PROVIDER) await this.deps.accounts?.check().catch(() => undefined);
    l.model = (saved.provider && saved.model ? this.deps.registry.list().find((m) => m.provider === saved.provider && m.name === saved.model) : undefined) ?? null;
    // Another call may have opened it during the wait.
    const already = this.live.get(id);
    if (already) return already;
    this.live.set(id, l);
    if (saved.provider === ACCOUNT_PROVIDER && !l.model) this.emit(l, { type: "notice", text: `${saved.model} is not signed in any more, so another model will answer. Sign in again under Settings, Accounts.` });
    return l;
  }

  private blank(id: string, sandbox: Sandbox, title: string, created: string): Live {
    // Event numbers start from the clock, not 0: after a restart they carry on above the ones a page last saw, so it misses nothing.
    const seq = Date.now();
    return { id, sandbox, base: "", checkpoints: [], checked: [], history: [], earlier: [], todos: [], sides: [], reports: [], startedSides: 0, wentOn: 0, mode: "build", model: null, title, created, status: "idle", abort: null, pending: new Map(), notes: [], takingNotes: false, always: new Set(), alwaysFromTokens: new Set(), tokenTouched: false, turnBy: OWNER_NAME, seq, turnSeq: seq, unattended: false, log: [], listeners: new Set(), data: this.guard.jobLevel(undefined, true), by: OWNER_NAME, ownerTurns: [], fetched: new Map() };
  }

  private freshSandbox(repo: string): Promise<Sandbox> {
    return createSandbox(repo, newChatCopyId(), this.deps.sandboxDir);
  }

  private pickModel(job: Job, given?: string): Model {
    const barred = this.guard.barred(job);
    const online = this.deps.registry.list().filter((m) => m.online);
    const allowed = online.filter((m) => !barred.includes(m.id));
    const found = given ? (online.find((m) => m.id === given) ?? (online.filter((m) => m.name === given).length === 1 ? online.find((m) => m.name === given) : undefined)) : this.deps.registry.pick("worker", "code", barred) ?? allowed.find((m) => m.provider !== ACCOUNT_PROVIDER);
    if (!found) throw new ChatStateError(given ? `No online model called "${given}".` : online.length ? this.guard.explain(job, "worker") : "No model is online. Connect one first.", given ? "invalid" : "unavailable");
    const refused = this.guard.refusal(found, job);
    if (refused) throw new ChatStateError(`${found.id} cannot be used in this chat: ${refused.reason}.`, given ? "invalid" : "unavailable");
    return found;
  }

  private cloudOffer(job: Job, unattended: boolean): Model | undefined {
    const isProjectGone = job.project !== undefined && !this.deps.projects?.get(job.project);
    const { registry } = this.deps;
    const barred = this.guard.barred(job);
    if (unattended || isProjectGone || registry.list().some((m) => m.online && m.provider !== ACCOUNT_PROVIDER && !barred.includes(m.id))) return undefined;
    return cloudOffer(this.guard, registry, job, (excluded) => registry.pick("worker", "code", excluded));
  }

  private async askBeforeCloud(l: Live, model: Model, job: Job, startTurn: (job: Job) => Promise<void>): Promise<void> {
    if (!this.guard.refusal(model, job)) return startTurn(job);
    const isAllowed = await this.askOwner(l, cloudQuestion(model, "chat"));
    const isStopped = l.abort?.signal.aborted === true;
    if (isAllowed && !isStopped) l.cloudModel = consentTo(model, "chat");
    const jobNow = this.jobOf(l, job.by);
    if (isAllowed && !isStopped && !this.guard.refusal(model, jobNow)) return startTurn(jobNow);
    l.model = null;
    const refusal = isAllowed ? this.guard.explain(jobNow, "worker") : cloudRefused(this.guard.explain(jobNow, "worker"), model);
    this.emit(l, { type: "error", message: isStopped ? "Stopped." : refusal });
    l.abort = null;
    this.setStatus(l, "idle");
  }

  // ---- create and delete

  async create(opts: { repo?: string; model?: string; mode?: Mode; anyFolder?: boolean; title?: string; unattended?: boolean; writes?: boolean; approver?: Approver; data?: DataLevel; providers?: ProviderRule; by?: string; byToken?: string; project?: string; schedule?: string; secretsWithoutAsking?: string[] }): Promise<ChatSummary> {
    if (opts.project !== undefined && !this.deps.projects?.get(opts.project)) throw new ChatStateError(`No project called "${opts.project}".`, "invalid");
    let repo = this.deps.resolveRepo(opts.repo);
    let plain = false;
    if (!repo && opts.repo && opts.anyFolder && isAbsolute(opts.repo)) {
      const folder = checkFolder(opts.repo);
      const top = await repoRoot(folder).catch((e) => {
        throw new ChatStateError(e instanceof Error ? e.message : String(e), "unavailable");
      });
      repo = top ? checkFolder(top) : folder;
      plain = !top;
    }
    if (!repo) throw new ChatStateError(opts.repo ? `"${opts.repo}" is not on this server's list of repositories.` : "This server has no coding repository set (tasks.workspace).", "invalid");
    const by = opts.by ?? OWNER_NAME;
    const data = this.guard.jobLevel(opts.data, by === OWNER_NAME, this.deps.projects?.dataBase(opts.project, this.guard.installLevel));
    const job = { data, by, ref: "", ...(opts.providers ? { providers: opts.providers } : {}), ...(opts.project === undefined ? {} : { project: opts.project }) };
    const isAskedLater = opts.model === undefined && this.cloudOffer(job, opts.unattended === true) !== undefined;
    const model = isAskedLater ? null : this.pickModel(job, opts.model);
    const sandbox = plain
      ? { path: repo, repo, branch: "" }
      : await this.freshSandbox(repo).catch((e) => {
          throw new ChatStateError(e instanceof Error ? e.message : String(e), "unavailable");
        });
    const l = this.blank(newSessionId(), sandbox, opts.title ?? "New chat", new Date().toISOString());
    l.unattended = opts.unattended === true;
    l.model = model;
    l.data = data;
    l.providers = opts.providers;
    l.by = by;
    l.byToken = opts.byToken;
    l.onSharedFolder = opensOnSharedFolder(sandbox.repo);
    l.project = opts.project;
    l.schedule = opts.schedule;
    l.job = opts.schedule;
    l.secretsWithoutAsking = opts.secretsWithoutAsking;
    // A plain folder has no working copy, so it is edited only by a job the owner gave that right.
    l.mode = opts.writes ? "build" : plain ? (opts.mode === "build" && this.mayAct(l) ? "build" : "plan") : (opts.mode ?? "build");
    l.approver = opts.approver;
    l.base = plain ? "" : await headSha(sandbox);
    if (this.projectGone(l)) {
      if (!plain) await removeSandbox(sandbox);
      throw new ChatStateError(`No project called "${opts.project}".`, "invalid");
    }
    this.live.set(l.id, l);
    return this.summary(l);
  }

  async remove(id: string): Promise<void> {
    const l = this.live.get(id) ?? (this.store.load(id) ? await this.open(id) : null);
    if (!l) throw new ChatStateError("No such chat.", "not_found");
    l.abort?.abort();
    for (const p of l.pending.values()) p.resolve("deny");
    await l.background?.stopAll();
    await this.leaveSides(l);
    this.lookLater(id, null);
    if (!readOnlyFolder(l.sandbox)) await removeSandbox(l.sandbox);
    this.live.delete(id);
    this.store.remove(id);
    this.deps.previews?.removeChat(id);
  }

  // ---- events

  private emit(l: Live, given: ChatEvent): void {
    const event = this.hideIn(given);
    const seq = ++l.seq;
    l.log.push({ seq, event });
    if (l.log.length > LOG_KEPT) l.log.splice(0, l.log.length - LOG_KEPT);
    for (const fn of l.listeners) fn(seq, event);
  }

  private setStatus(l: Live, status: ChatStatus): void {
    l.status = status;
    this.emit(l, { type: "status", status });
    const from = l.side && this.live.get(l.side.from);
    if (from) this.emit(from, { type: "side", id: l.id, title: l.title, status });
  }

  /** Events after a number (0 for all that are kept), then live ones. Returns a function that stops listening. */
  async subscribe(id: string, since: number, fn: (seq: number, event: ChatEvent) => void): Promise<() => void> {
    const l = await this.open(id);
    for (const e of l.log) if (e.seq > since) fn(e.seq, e.event);
    l.listeners.add(fn);
    return () => l.listeners.delete(fn);
  }

  // ---- a turn

  /** A message for an agent that is already working. It reads it before its next step. Only from whoever started this turn, since the turn runs with their rights. */
  private addNote(l: Live, rawText: string, by: string, byToken?: string): void {
    if (l.turnBy !== by || l.turnToken !== byToken) throw new ChatStateError("The agent is working on someone else's message. Wait for it to finish.", "conflict");
    const text = this.hide(rawText.trim());
    if (!text) throw new ChatStateError("Say something first.", "invalid");
    if (text.length > MAX_TEXT) throw new ChatStateError("That message is too long.", "invalid");
    if (l.notes.length >= MAX_NOTES) throw new ChatStateError("The agent has not read your last messages yet. Wait a moment, or stop it.", "conflict");
    const { text: expanded, attached } = expandMentions(text, this.rootOf(l), this.hide);
    if (l.steer?.(expanded)) l.history.push({ role: "user", content: expanded });
    else l.notes.push({ expanded, text });
    this.emit(l, { type: "user", text, attached });
    if (by === OWNER_NAME) l.ownerTurns = rememberOwnerTurn(l.ownerTurns, { content: expanded, text });
  }

  private takeNotes(l: Live): string[] {
    return l.notes.splice(0).map((n) => n.expanded);
  }

  /** The agent stopped before it read these: they stay in the conversation, and the owner is told. */
  private keepUnreadNotes(l: Live): void {
    l.takingNotes = false;
    // Its side chats are heard in a turn of their own.
    l.reports.push(...l.notes.filter((n) => n.isReport).map((n) => n.expanded));
    l.notes = l.notes.filter((n) => !n.isReport);
    const unread = this.takeNotes(l);
    if (!unread.length) return;
    for (const content of unread) l.history.push({ role: "user", content });
    this.emit(l, { type: "notice", text: 'It stopped before reading your last message. Say "continue" and it will.' });
  }

  async send(id: string, rawText: string, by = OWNER_NAME, byToken?: string, during = false): Promise<void> {
    const l = await this.open(id);
    // Written by hand, so what comes of it is between this chat and whoever wrote.
    if (l.side && by === OWNER_NAME) delete l.side.isAwaited;
    return this.sendTo(l, rawText, by, byToken, during);
  }

  /** `via`: from another chat and not from the owner. Nothing in it counts as the owner's word. */
  private async sendTo(l: Live, rawText: string, by: string, byToken?: string, during = false, via?: "request" | "report" | "checks"): Promise<void> {
    if (during && l.takingNotes && l.abort?.signal.aborted === false) return this.addNote(l, rawText, by, byToken);
    if (l.status !== "idle") throw new ChatStateError("The agent is still working on the last message.", "conflict");
    const text = this.hide(rawText.trim());
    if (!text) throw new ChatStateError("Say something first.", "invalid");
    if (text.length > MAX_TEXT) throw new ChatStateError("That message is too long.", "invalid");
    const job = this.jobOf(l, by);
    const keep = l.model && !this.guard.refusal(l.model, job) ? l.model : null;
    const model = keep ?? this.cloudOffer(job, l.unattended) ?? this.pickModel(job);
    if (l.model && model !== l.model) this.emit(l, { type: "model", model: model.id });
    l.model = model;
    const provider: ProviderConfig | undefined = this.deps.registry.provider(model.provider);
    const isAccount = model.provider === ACCOUNT_PROVIDER;
    if (!provider && !isAccount) throw new ChatStateError(`No provider "${model.provider}".`, "unavailable");
    if (isAccount && (this.causedByToken(l, by) || l.unattended || !this.deps.accounts)) throw new ChatStateError("Only the owner can use their own accounts, in a chat nobody else has written in. Choose another model.", "invalid");
    if (by !== OWNER_NAME) this.markTokenTouched(l);
    if (l.mode === "build" && !l.unattended && !this.mayAct(l)) l.mode = "plan";
    this.keepCopy(l);
    l.turnBy = by;
    l.turnToken = byToken;
    l.notes = [];
    l.takingNotes = true;
    const { text: expanded, attached } = via ? { text, attached: [] } : expandMentions(learnRequest(text) ?? text, this.rootOf(l), this.hide);
    if (!via) {
      l.startedSides = 0;
      l.wentOn = 0;
      delete l.isHalted;
      for (const content of l.reports.splice(0)) l.history.push({ role: "user", content });
    }
    if (l.title === "New chat") {
      const line = text.replace(/\s+/g, " ");
      l.title = line.length > 60 ? `${line.slice(0, 57)}…` : line;
    }
    l.abort = new AbortController();
    l.turnSeq = l.seq;
    delete l.last;
    l.updated = new Date().toISOString();
    this.setStatus(l, "running");
    if (via === "report") this.emit(l, { type: "notice", text: "Its side chats are done, so it goes on." });
    else if (via !== "checks") this.emit(l, { type: "user", text, attached });
    // A list that was finished belongs to the last request.
    if (l.todos.length && l.todos.every((t) => t.status === "done")) this.setTodos(l, []);
    if (by === OWNER_NAME && !via) l.ownerTurns = rememberOwnerTurn(l.ownerTurns, { content: expanded, text });
    // Saved before any work: if the core dies now, the message and the working copy are still there. The end of the turn saves over this.
    this.persist(l, [...l.history, { role: "user", content: expanded }, { role: "assistant", content: CUT_OFF }]);
    const label = via === "report" ? "went on after its side chats" : via === "checks" ? "fix the pull request" : text;
    void this.askBeforeCloud(l, model, job, (agreed) => !provider ? this.accountTurn(l, model, expanded, label, agreed) : this.runTurn(l, provider, model, expanded, label, agreed, by === OWNER_NAME ? undefined : { by, ...(byToken === undefined ? {} : { byToken }) }));
  }

  /** Reading looks at the real folder, so uncommitted files are seen, until there is work in the copy. */
  private rootOf(l: Live): string {
    return l.mode === "plan" && !l.checkpoints.length && !this.causedByToken(l, l.turnBy) ? l.sandbox.repo : l.sandbox.path;
  }

  /** Sends a message and waits for the whole answer. */
  async ask(id: string, text: string, by = OWNER_NAME, byToken?: string): Promise<string> {
    const l = await this.open(id);
    const from = l.seq;
    return new Promise((resolve, reject) => {
      const listen = (seq: number, e: ChatEvent) => {
        if (seq <= from || (e.type !== "done" && e.type !== "error")) return;
        // The status goes idle just after, once the chat is saved.
        const settle = () => (l.status === "idle" ? (l.listeners.delete(listen), e.type === "done" ? resolve(e.summary) : reject(new Error(e.message))) : setTimeout(settle, 5));
        settle();
      };
      l.listeners.add(listen);
      this.send(id, text, by, byToken).catch((err) => {
        l.listeners.delete(listen);
        reject(err);
      });
    });
  }

  private stopListening(l: Live): void {
    delete l.steer;
    this.keepUnreadNotes(l);
  }

  /** Another model's turn may have summarised what an account's session has seen: then its place is lost, and it starts again. */
  private replaceHistory(l: Live, history: AgentMessage[]): void {
    const at = (l.accountSession?.seen ?? 0) - 1;
    if (at >= 0 && l.history[at]?.content !== history[at]?.content) delete l.accountSession;
    l.history = history;
  }

  // ---- side chats

  private isWorking = (s: SideChat): boolean => (this.live.get(s.id)?.status ?? "idle") !== "idle";

  /** Only for the owner's own work on a project: a side chat's changes need a copy to live in. */
  private sideTools(l: Live, actor: string): Tool[] {
    if (l.side || l.unattended || readOnlyFolder(l.sandbox) || this.causedByToken(l, actor)) return [];
    const mine = (id: string): Live => {
      const side = l.sides.some((s) => s.id === id) ? this.live.get(id) : undefined;
      if (!side) throw new Error("That side chat is not open any more.");
      return side;
    };
    return sideChatTools({
      isAuto: () => l.auto === true && l.mode === "build",
      start: (title, request) => this.startSide(l, title, request),
      list: () => l.sides.map((s): SideState => ({ ...s, state: { idle: "done", running: "working", waiting: "waiting for the owner" }[this.live.get(s.id)?.status ?? "idle"] as SideState["state"] })),
      wait: (seconds, signal) =>
        new Promise((resolve) => {
          const end = (report: string | null) => (clearTimeout(timer), signal?.removeEventListener("abort", stop), delete l.hearing, resolve(report));
          const stop = () => end(null);
          const timer = setTimeout(stop, seconds * 1000);
          signal?.addEventListener("abort", stop, { once: true });
          l.hearing = end;
        }),
      tell: async (id, text) => {
        const side = mine(id);
        if (side.status !== "idle") throw new Error("It is still working. Wait until it is done.");
        if (l.sides.filter(this.isWorking).length >= MOST_SIDE_CHATS) throw new Error(`${MOST_SIDE_CHATS} side chats are working already.`);
        if (++l.startedSides > MOST_STARTED) throw new Error("That is enough side chats for one request. Finish what is left here.");
        side.side!.isAwaited = true;
        delete side.isHalted;
        await this.sendTo(side, text, OWNER_NAME, undefined, false, "request");
      },
      take: async (id) => {
        const side = mine(id);
        if (side.status !== "idle") throw new Error("It is still working. Wait until it is done.");
        return this.takeSide(l, side);
      },
      stop: (id) => mine(id).abort?.abort(),
    });
  }

  private async startSide(l: Live, title: string, request: string): Promise<SideChat> {
    if (l.sides.filter(this.isWorking).length >= MOST_SIDE_CHATS) throw new Error(`${MOST_SIDE_CHATS} side chats are working already. Wait for one, or do this part yourself.`);
    if (l.startedSides >= MOST_STARTED) throw new Error("That is enough side chats for one request. Finish what is left here.");
    l.startedSides++;
    const start = await snapshotOf(l.sandbox);
    const sandbox = await createSandbox(l.sandbox.repo, newChatCopyId(), this.deps.sandboxDir, undefined, start);
    const side = this.blank(newSessionId(), sandbox, title, new Date().toISOString());
    // The same rights as the chat that asked for it, never more.
    Object.assign(side, { model: l.model, mode: l.mode, data: l.data, by: l.by, base: start, onSharedFolder: l.onSharedFolder });
    if (l.auto) side.auto = true;
    if (l.effort) side.effort = l.effort;
    if (l.providers) side.providers = l.providers;
    if (l.cloudModel) side.cloudModel = l.cloudModel;
    if (l.project !== undefined) side.project = l.project;
    // What the owner said, for the safety check. The request is the model's, so it isn't among them.
    side.ownerTurns = [...l.ownerTurns];
    side.side = { from: l.id, start, root: l.base, isAwaited: true };
    this.live.set(side.id, side);
    const chat = { id: side.id, title };
    l.sides = [...l.sides, chat];
    try {
      await this.sendTo(side, request, OWNER_NAME, undefined, false, "request");
    } catch (e) {
      l.sides = l.sides.filter((s) => s.id !== side.id);
      this.live.delete(side.id);
      await removeSandbox(sandbox);
      throw e;
    }
    return chat;
  }

  /** What a side chat did since it was last taken, on top of what this chat has. */
  private async takeSide(l: Live, side: Live): Promise<string[]> {
    const of = side.side!;
    if (l.mode === "plan") throw new Error("This chat is in Read only, so it can't take changes.");
    const to = await headSha(side.sandbox);
    const files = await takeWork(l.sandbox, side.sandbox, of.taken ?? of.start);
    of.taken = to;
    this.persist(side);
    return files;
  }

  /** After a turn: whoever waits for this chat hears of it, and it hears of the ones it waits for. */
  private async turnOver(l: Live): Promise<void> {
    const from = l.side?.isAwaited ? this.live.get(l.side.from) : undefined;
    if (l.side) delete l.side.isAwaited;
    if (from) {
      const said = l.history.at(-1);
      const report = this.hide(sideReport({ id: l.id, title: l.title }, said?.role === "assistant" ? (said.content ?? "") : "", l.last));
      if (from.hearing) from.hearing(report);
      else if (from.takingNotes && from.abort?.signal.aborted === false) {
        if (from.steer?.(report)) from.history.push({ role: "user", content: report });
        else from.notes.push({ expanded: report, text: report, isReport: true });
      } else from.reports.push(report);
      await this.goOn(from);
    }
    await this.goOn(l);
  }

  /** A chat that finished before its side chats did goes on once all of them are done. */
  private async goOn(l: Live): Promise<void> {
    if (l.status !== "idle" || !l.reports.length || l.isHalted || this.live.get(l.id) !== l || l.sides.some(this.isWorking)) return;
    if (l.wentOn >= MOST_GOING_ON) return this.emit(l, { type: "notice", text: 'Its side chats are done, but it has gone on by itself often enough. Say "continue" and it will.' });
    l.wentOn++;
    const reports = l.reports.splice(0);
    await this.sendTo(l, reports.join("\n\n"), OWNER_NAME, undefined, false, "report").catch((e: unknown) => {
      l.reports.unshift(...reports);
      this.emit(l, { type: "notice", text: `Its side chats are done, but it could not go on: ${e instanceof Error ? e.message : String(e)}` });
    });
  }

  // ---- pull requests

  private lookLater(id: string, ms: number | null): void {
    clearTimeout(this.looks.get(id));
    this.looks.delete(id);
    if (ms === null || !this.deps.pullStatus) return;
    const timer = setTimeout(() => void this.lookAtPull(id), ms);
    timer.unref();
    this.looks.set(id, timer);
  }

  private setPull(l: Live, pull: WatchedPull | undefined): void {
    if (JSON.stringify(pull) === JSON.stringify(l.pull)) return;
    if (pull) l.pull = pull;
    else delete l.pull;
    this.emit(l, { type: "pull", pull: pull ?? null });
  }

  private follow(l: Live, ref: PullRequestRef, fixes: boolean): void {
    if (!this.deps.pullStatus) return;
    this.setPull(l, newPull(ref, fixes));
    this.lookLater(l.id, FIRST_LOOK_MS);
  }

  /** A pull request opened by this step. In Auto the chat also fixes what fails, since the owner is not asked there. */
  private notePull(l: Live, command: string, output: string, isOk: boolean): void {
    const ref = pullOpenedBy(command, output, isOk);
    if (ref && l.pull?.url !== ref.url) this.follow(l, ref, l.auto === true);
  }

  private pullTools(l: Live, actor: string): Tool[] {
    if (!this.deps.pullStatus || l.unattended || l.mode === "plan" || readOnlyFolder(l.sandbox) || this.causedByToken(l, actor)) return [];
    return [watchPullTool((ref) => this.follow(l, ref, true), () => l.auto === true)];
  }

  /** The owner's own setting: what to follow, and whether the chat fixes what fails. `url` null: follow nothing. */
  async setPullWatch(id: string, given: { url?: string | null; fixes?: boolean }): Promise<void> {
    const l = await this.open(id);
    if (!this.deps.pullStatus) throw new ChatStateError("This server can't look at GitHub.", "unavailable");
    if (given.url === null) (this.setPull(l, undefined), this.lookLater(id, null));
    else if (given.url !== undefined) {
      const ref = pullIn(given.url);
      if (!ref) throw new ChatStateError("Give the pull request's whole link, https://github.com/OWNER/REPO/pull/NUMBER.", "invalid");
      this.follow(l, ref, given.fixes === true);
    } else if (l.pull) {
      // Said again with the new setting, so a check that has failed already is fixed too.
      this.setPull(l, { ...l.pull, fixes: given.fixes === true, tries: 0, ...(given.fixes ? { told: undefined } : {}) });
      delete l.isHalted;
      this.lookLater(id, 0);
    } else throw new ChatStateError("This chat has no pull request yet.", "conflict");
    this.persist(l);
  }

  private async lookAtPull(id: string): Promise<void> {
    const l = await this.open(id).catch(() => null);
    if (!l?.pull) return;
    const now = await this.deps.pullStatus!(l.pull).catch(() => null);
    if (!l.pull || this.live.get(id) !== l) return;
    if (!now) return this.lookLater(id, FIRST_LOOK_MS * 15);
    const { pull, next, againMs } = afterLook(l.pull, now);
    // It waits its turn: the same look is made again when the chat has finished what it does.
    if (next === "fix" && (l.status !== "idle" || l.sides.some(this.isWorking))) return this.lookLater(id, FIRST_LOOK_MS);
    // The owner stopped the chat, so only the owner makes it go on.
    const isHeld = next === "fix" && l.isHalted === true;
    this.setPull(l, isHeld ? { ...pull, tries: l.pull.tries } : pull);
    this.persist(l);
    this.lookLater(id, againMs);
    const name = `Pull request ${pull.number}`;
    if (next === "say passed") this.emit(l, { type: "notice", text: `${name}: all checks passed.` });
    else if (next === "say failed" || isHeld) this.emit(l, { type: "notice", text: `${name}: ${pull.failing.join(", ")} failed.` });
    else if (next === "give up") this.emit(l, { type: "notice", text: `${name}: still failing after ${MOST_TRIES} fixes, so it stopped trying. Failed: ${pull.failing.join(", ")}.` });
    else if (next === "fix") {
      this.emit(l, { type: "notice", text: `${name}: ${pull.failing.join(", ")} failed. Looking into it.` });
      await this.sendTo(l, fixRequest(pull), OWNER_NAME, undefined, false, "checks").catch((e: unknown) => this.emit(l, { type: "notice", text: `It could not start on that: ${e instanceof Error ? e.message : String(e)}` }));
    }
  }

  /** After a restart: goes on following what was followed. */
  followAgain(): void {
    for (const s of this.store.list()) if (s.pull?.state === "open") this.lookLater(s.id, FIRST_LOOK_MS);
  }

  private haltSides(l: Live): void {
    for (const s of l.sides) {
      const side = this.live.get(s.id);
      if (side?.side) delete side.side.isAwaited;
      side?.abort?.abort();
    }
  }

  /** Before a chat goes: the ones it started stay, as chats of their own that show all their work. */
  private async leaveSides(l: Live): Promise<void> {
    this.haltSides(l);
    const from = l.side && (this.live.get(l.side.from) ?? null);
    if (from) {
      from.sides = from.sides.filter((s) => s.id !== l.id);
      this.persist(from);
    }
    for (const s of l.sides) {
      const side = await this.open(s.id).catch(() => null);
      if (!side?.side) continue;
      side.base = side.side.root;
      delete side.side;
      this.persist(side);
    }
  }

  private setTodos(l: Live, items: TodoItem[]): void {
    l.todos = items;
    this.emit(l, { type: "todo", items });
  }

  /** What the turn came to. Files are counted in the working copy, since a command can change them too. */
  private async factsOf(l: Live, watch: TurnWatch, isCommitted: boolean): Promise<{ facts?: TurnFacts }> {
    const files = readOnlyFolder(l.sandbox) ? undefined : isCommitted ? await diffSandbox(l.sandbox, undefined, l.checkpoints.at(-2) ?? l.base).then((d) => d.files.length, () => undefined) : 0;
    const facts = this.hideIn(watch.facts(l.todos, files));
    if (!facts) return {};
    l.last = facts;
    return { facts };
  }

  /** Memory, skills, earlier chats and scheduled jobs: what makes it the owner's assistant, whichever model answers. */
  private ownersTools(l: Live, job: Job, creator?: ScheduleCreator, forAccount = false): { level: DataLevel; view: DataView; project: ProjectMemory | undefined; locked: boolean; bound: Tool[] } {
    const byToken = this.causedByToken(l, job.by);
    const level = this.levelOf(l);
    const view = this.guard.viewFor(level, l.providers);
    const access = this.projectAccess(l, job.by);
    const locked = access === "locked" || job.cloudModel !== undefined;
    const project = access === "full" ? this.deps.projects!.memory(l.project, level, this.guard.installLevel) : undefined;
    const knowledge = knowledgeTools(this.deps.home, !l.unattended && !locked && !byToken && !l.providers, l.id, view, project, chatsShownTo(creator, byToken), forAccount).filter((t) => !locked || t.spec.name !== "search_chats");
    const owned = l.unattended || locked ? [] : (this.deps.ownerTools?.(view, project, creator) ?? []).filter((t) => (l.mode !== "plan" || READ_ONLY_OWNER.has(t.spec.name)) && !(byToken && NOTE_WRITERS.has(t.spec.name)));
    const bound = [...knowledge, ...owned].map((t) => this.whileGranted(l, job.by, t));
    return { level, view, project, locked, bound };
  }

  /** A turn by the owner's own Claude or ChatGPT account. Its program works in the same copy, so changes are shown and applied as always. */
  private async accountTurn(l: Live, model: Model, expanded: string, label: string, job: Job): Promise<void> {
    const signal = l.abort!.signal;
    const [account] = model.name.split("/") as [string];
    const root = this.rootOf(l);
    const may = l.mode === "plan" ? "read" : l.auto ? "auto" : "edit";
    const { view, project, locked, bound } = this.ownersTools(l, job, undefined, true);
    const others = this.deps.extraTools?.(view, l.unattended) ?? [];
    const watch = new TurnWatch(true);
    const own = [createTodoTool((items) => ((watch.isListed = true), this.setTodos(l, items))), ...this.sideTools(l, job.by), ...this.pullTools(l, job.by), ...bound, ...(l.mode === "plan" ? others.filter((t) => READ_ONLY.has(t.spec.name)) : others)];
    const toolNames = own.map((t) => t.spec.name).join(" ");
    const place = this.kindOf(l) === "chat" ? "You are in the owner's folder of shared files, and help with anything they ask: their files, their machines, their home, the web. When you change code that has tests, add one for the change and run them. When code and data disagree, fix the code: other things may read the data, so rewrite it only when that is what was asked." : "You are in a copy of the owner's project. Find the cause, fix the same mistake elsewhere too, and run the project's tests.";
    const system = [`You are ${this.deps.name ?? DEFAULT_CONFIG.brand.name}, the owner's agent. ${place} ${MAY[may]}${l.mode === "plan" ? "" : NEEDS_NETWORK[account] ?? ""} Before you say you can't do or reach something, look for a skill that fits and load it with use_skill: skills say how the owner's own machines and services are reached. For work of three steps or more, keep the list the owner sees with todo_write: send it before you begin, and again each time a step is done.`, youPrompt(this.deps.home), aboutOwnerPrompt(this.deps.home, view), knowledgePrompt(this.deps.home, view, project, !locked), projectNotes(account, root)].filter(Boolean).join("\n\n");
    const session = l.accountSession?.account === account && l.accountSession.tools === toolNames && l.accountSession.seen <= l.history.length ? l.accountSession : undefined;
    const before = l.history.slice();
    const user = { role: "user" as const, content: expanded };
    // Whole words only, so a stored secret can't slip through in two halves.
    const thinking = new Thinking((delta) => this.emit(l, { type: "thinking", delta }), ({ seconds }) => this.emit(l, { type: "thought", seconds }), this.hide);
    let held = "";
    const say = (more: string, isEnd = false) => {
      held += more;
      const upTo = isEnd ? held.length : held.search(/\s\S*$/) + 1;
      if (upTo > 0) this.emit(l, { type: "text", delta: this.hide(held.slice(0, upTo)) });
      held = held.slice(upTo);
    };
    l.turnFrom = before.length;
    l.history.push(user);
    try {
      this.guard.check(model, job);
      const answer = this.hide(await this.deps.accounts!.run(model, {
        system: this.hide(system),
        prompt: accountPrompt(before, expanded),
        ...(session ? { resume: { session: session.id, prompt: `${session.may === may ? "" : `(The owner changed what you may do. This counts from now on, whatever was said before: ${MAY[may]})\n\n`}${accountPrompt(before.slice(session.seen), expanded)}` } } : {}),
        onSession: (id) => (l.accountSession = { account, id, seen: before.length, may, tools: toolNames }),
        onSteer: (steer) => {
          l.steer = steer;
          for (const note of this.takeNotes(l)) if (steer(note)) l.history.push({ role: "user", content: note });
        },
        tools: own.map((t) => ({
          spec: t.spec,
          run: async (args) => {
            const said = await t.run(args, { root, signal, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 0, approve: (req) => this.askOwner(l, req) });
            return { ok: said.ok, output: this.hide(said.output) };
          },
        })),
        isCode: this.kindOf(l) === "code",
        // Kept when the model changes, and used only where it can be.
        ...(l.effort && model.efforts?.includes(l.effort) ? { effort: l.effort } : {}),
        cwd: root,
        may,
        signal,
        onText: (delta) => (thinking.end(), say(delta)),
        onThinking: (delta) => (say("", true), thinking.hear(delta)),
        onStep: (s) => (thinking.end(), say("", true), s.did && watch.note({ ...s.did, args: { ...s.did.args }, ok: s.ok, output: s.output }), s.did && "command" in s.did.args && this.notePull(l, s.did.args.command, s.output, s.ok), this.emit(l, { type: "step", call: this.hide(s.call), ok: s.ok, output: clip(this.hide(s.output), TOOL_VIEW_CHARS) })),
        // Asked every time: these are whole shell lines, so "always" would allow more than was seen.
        approve: (req) => this.askOwner(l, { ...req, tier: "publish" }),
      }));
      const isAllRead = !l.notes.length;
      this.stopListening(l);
      thinking.end();
      say("", true);
      this.guard.record(model, job, undefined);
      l.history.push({ role: "assistant", content: answer, ...thinking.all() });
      const isCommitted = l.mode === "build" && !readOnlyFolder(l.sandbox) && (await this.checkpoint(l, label));
      const ran = watch.ran();
      if (l.mode === "build" && !readOnlyFolder(l.sandbox) && ran) l.checked = noteChecks(l.checked, await treeOf(l.sandbox), ran);
      if (isCommitted) await this.announceChanges(l);
      // After a failure, or with a message it never got, its place stays before this turn: hearing something twice does no harm.
      if (l.accountSession && isAllRead) l.accountSession.seen = l.history.length;
      this.emit(l, { type: "done", summary: answer, stopReason: "done", ...(await this.factsOf(l, watch, isCommitted)) });
    } catch (e) {
      this.stopListening(l);
      thinking.end();
      const message = signal.aborted ? "Stopped." : e instanceof Error ? e.message : String(e);
      l.history.push({ role: "assistant", content: `(${message})` });
      const isCommitted = l.mode === "build" && !readOnlyFolder(l.sandbox) && (await this.checkpoint(l, label).catch(() => false));
      if (isCommitted) await this.announceChanges(l).catch(() => undefined);
      this.emit(l, { type: "error", message, ...(await this.factsOf(l, watch, isCommitted)) });
    } finally {
      for (const p of l.pending.values()) p.resolve("deny");
      delete l.turnFrom;
      l.abort = null;
      this.persist(l);
      this.setStatus(l, "idle");
      void this.turnOver(l);
    }
  }

  private async runTurn(l: Live, provider: ProviderConfig, model: Model, expanded: string, label: string, job: Job, creator?: ScheduleCreator): Promise<void> {
    const signal = l.abort!.signal;
    const profile = profileOf(provider, model.name);
    // Not waited for: what the server says counts from the next step on.
    void this.deps.learnContext?.(provider, model.name).catch(() => undefined);
    const watch = new TurnWatch();
    const todoTool = createTodoTool((items) => ((watch.isListed = true), this.setTodos(l, items)));
    const byToken = this.causedByToken(l, job.by);
    const auto = l.auto === true && l.mode === "build" && !byToken && !l.unattended;
    const mcpTools = !byToken ? (this.deps.extraTools?.(this.guard.viewFor(this.levelOf(l)), l.unattended) ?? []) : l.unattended ? [] : (this.deps.tokenTools?.() ?? []);
    const turn = this.guard.turnFn(this.deps.turn, () => this.jobOf(l, job.by));
    const did: string[] = [];
    const made = auto && this.kindOf(l) === "chat" ? new MadeFiles(this.rootOf(l), label, JSON.stringify(withoutThoughts(l.history))) : undefined;
    const named = auto ? new NamedCommands(label, this.rootOf(l)) : undefined;
    delete l.whyRefused;
    const reviewer: Reviewer | undefined = auto ? { provider, model: model.name, turn, said: () => l.ownerTurns.map((t) => t.text), did: () => did, signal } : undefined;
    const onStep = (s: AgentStep) => this.emit(l, { type: "step", call: s.call, ok: s.ok, output: clip(s.output, TOOL_VIEW_CHARS) });
    const explore = exploreTool({ provider, model: model.name, turn, contextTokens: profile.contextTokens, temperature: profile.temperature, onStep });
    // Pages read here become a report's sources; the fetch tool itself is unchanged.
    // Only for commands on this computer that someone watches: those of a job live and end with its sandbox.
    const background = l.mode === "build" && !l.unattended && !byToken ? (l.background ??= new Background()) : undefined;
    const reading = defaultTools().map((t) => (t.spec.name === "web_fetch" ? this.recordingFetches(l, t) : t.spec.name === "run_command" && background ? createRunCommand({ background, whyNot: () => l.whyRefused }) : t));
    const kind = this.kindOf(l);
    const leftovers = kind === "code" && l.mode === "build" ? new Leftovers() : undefined;
    const all: Tool[] = [...(leftovers ? reading.map((t) => leftovers.watch(t)) : reading), ...(kind === "code" ? [explore] : []), todoTool, ...(background ? [checkCommandTool(background)] : []), ...mcpTools];
    const previewing = this.deps.previews ? [createPreviewTool(this.deps.previews, l.id, () => this.rootOf(l), () => l.fetched, (preview) => this.emit(l, { type: "preview", preview }), () => this.levelOf(l) === "local-only")] : [];
    const { level, view, project, locked, bound } = this.ownersTools(l, job, creator);
    const browserOffered = !l.unattended && this.deps.browser?.available && (!byToken || this.deps.browserForTokens === true);
    const browsing = browserOffered ? browserTools(this.deps.browser!, l.id, (e) => this.emit(l, e), { readOnly: l.mode === "plan", askBeforeActing: byToken }).map((t) => (byToken ? onlyOwnerAnswers(t) : t)) : [];
    const handing = this.mayHandOff(l, job.by) && !locked ? [handoffTool((ask) => this.startHandoff(l, ask, { content: expanded, text: label }), this.handoffRepo(l) !== undefined)] : [];
    const running = this.mayStartRun(l, job.by) && !locked ? [startRunTool({ start: this.deps.startRun!, resolveRepo: (repo) => this.deps.resolveRepo(repo), defaultRepo: this.handoffRepo(l) })] : [];
    const tools = [...(l.mode === "plan" ? all.filter((t) => READ_ONLY.has(t.spec.name)) : all), ...previewing, ...this.sideTools(l, job.by), ...this.pullTools(l, job.by), ...bound, ...browsing, ...handing, ...running, ...(locked ? [] : this.secretTools(l, job.by))];
    const known = [...(byToken ? [] : [youPrompt(this.deps.home), aboutOwnerPrompt(this.deps.home, view)]), knowledgePrompt(this.deps.home, view, project, !locked)].filter(Boolean).join("\n\n");
    const read: string[] = [];
    const forgotten: AgentMessage[] = [];
    try {
      const jailed = l.unattended || byToken;
      const container = jailed ? await this.containerFor(l) : undefined;
      const result = await runAgent({
        provider,
        model: model.name,
        turn,
        task: expanded,
        root: this.rootOf(l),
        system: `${chatSystemPrompt(l.mode, this.rootOf(l), !byToken && !chatOnSharedFolder(l.onSharedFolder, l.sandbox.repo), this.deps.name, kind)}${previewing.length && (kind === "code" || l.mode === "build") ? PREVIEW_NOTE : ""}${auto ? AUTO_NOTE : ""}${made?.hint() ?? ""}`,
        ...(known ? { notes: { text: known, level } } : {}),
        history: l.history,
        tools,
        signal,
        maxTurns: auto ? AUTO_TURNS : 40,
        ...(auto ? { commandTimeoutMs: AUTO_COMMAND_MS } : {}),
        beforeDone: (said) => {
          const left = [auto && saysUnfinished(said) ? FINISH_IT : null, leftovers?.ask(l.sandbox.path), made?.ask(), named?.ask(), background?.ask()].filter((x) => typeof x === "string").join("\n\n");
          return left ? this.hide(left) : null;
        },
        contextTokens: () => profileOf(provider, model.name).contextTokens,
        temperature: profile.temperature,
        approve: (req) => this.askOwner(l, req, reviewer),
        ...(this.deps.secrets ? { hide: this.hide } : {}),
        jail: jailed,
        container,
        onText: (delta) => this.emit(l, { type: "text", delta }),
        onThinking: (delta) => this.emit(l, { type: "thinking", delta }),
        onThought: ({ seconds }) => this.emit(l, { type: "thought", seconds }),
        onStepStart: (call: string) => this.emit(l, { type: "step_start", call }),
        onStep: (s) => {
          if (DOES_SOMETHING.has(s.tool ?? "")) did.push(`${s.tool === "run_command" ? this.hide(String(s.args?.command ?? s.call)) : s.call} (${outcome(s.call, s.ok, s.output)})`);
          named?.note(s);
          made?.note(s);
          watch.note(s);
          if (s.tool === "run_command") this.notePull(l, String(s.args?.command ?? ""), s.output, s.ok);
          onStep(s);
        },
        takeNotes: () => {
          const notes = this.takeNotes(l);
          read.push(...notes);
          return notes;
        },
        keepWorkOnError: true,
        ...(l.mode === "build" && !readOnlyFolder(l.sandbox) && secondLookOn(this.deps.home)
          ? {
              secondLook: (claim, checks) =>
                takeSecondLook(
                  {
                    provider,
                    model: model.name,
                    turn,
                    root: l.sandbox.path,
                    request: [expanded, ...read].join("\n\n"),
                    before: lastSaid(l.history),
                    changes: async () => this.hideIn(await diffSandbox(l.sandbox, signal, l.checkpoints.at(-1) ?? l.base)),
                    signal,
                    contextTokens: profile.contextTokens,
                    temperature: profile.temperature,
                    ...(this.deps.secrets ? { hide: this.hide } : {}),
                    onStep,
                    onNotice: (text) => this.emit(l, { type: "notice", text }),
                  },
                  claim,
                  checks,
                ),
            }
          : {}),
        onNotice: (text) => this.emit(l, { type: "notice", text }),
        pinned: () => (l.todos.length ? `The to-do list:\n${l.todos.map((t) => `- [${t.status}] ${t.text}`).join("\n")}` : ""),
        onCompact: (before, after) => this.emit(l, { type: "compact", before, after }),
        onForgotten: (messages) => forgotten.push(...messages),
      });
      l.takingNotes = false;
      // Together, so a turn that fails half way leaves neither a gap nor a double.
      this.replaceHistory(l, result.messages.slice(1));
      l.earlier = addEarlier(l.earlier, forgotten);
      let changed = false;
      if (l.mode === "build" && !readOnlyFolder(l.sandbox)) {
        changed = await this.checkpoint(l, label);
        if (result.ran) l.checked = noteChecks(l.checked, await treeOf(l.sandbox), result.ran);
        if (changed) await this.announceChanges(l);
      }
      this.keepUnreadNotes(l);
      const facts = await this.factsOf(l, watch, changed);
      if (result.stopReason === "model_error") this.emit(l, { type: "error", message: `${result.error ?? "The model stopped answering."} What it did so far is kept: say "continue" to carry on.`, ...facts });
      else this.emit(l, { type: "done", summary: result.summary, stopReason: result.stopReason, ...(result.checks ? { checks: result.checks } : {}), ...facts });
    } catch (e) {
      if (l.takingNotes) l.history.push(...[expanded, ...read].map((content) => ({ role: "user" as const, content })), { role: "assistant", content: e instanceof Error && e.name === "TimeoutError" ? "(No answer: the model took too long.)" : "(No answer: the model could not be reached.)" });
      this.keepUnreadNotes(l);
      this.emit(l, { type: "error", message: signal.aborted ? "Stopped." : e instanceof Error ? e.message : String(e) });
    } finally {
      for (const p of l.pending.values()) p.resolve("deny");
      l.abort = null;
      this.persist(l);
      this.setStatus(l, "idle");
      void this.turnOver(l);
    }
  }

  private profileIn(l: Live): ModelProfile {
    return l.model ? profileOf(this.deps.registry.provider(l.model.provider), l.model.name) : profileFor("");
  }

  private kindOf(l: Live): ChatKind {
    return isSharedFolder(l.sandbox.repo) ? "chat" : "code";
  }

  private mayHandOff(l: Live, actor: string): boolean {
    return this.deps.startJob !== undefined && !l.unattended && !this.causedByToken(l, actor);
  }

  private mayStartRun(l: Live, actor: string): boolean {
    return this.deps.startRun !== undefined && l.mode !== "plan" && !l.unattended && !this.causedByToken(l, actor);
  }

  private handoffRepo(l: Live): string | undefined {
    if (readOnlyFolder(l.sandbox)) return undefined;
    return this.deps.resolveRepo(l.sandbox.repo) ?? undefined;
  }

  private async startHandoff(l: Live, ask: HandoffAsk, current?: OwnerTurn): Promise<{ task: string }> {
    const history: AgentMessage[] = current === undefined ? l.history : [...l.history, { role: "user", content: current.content }];
    const repo = this.handoffRepo(l);
    if (ask.code && repo === undefined) throw new ChatStateError("This chat's folder is not on the server's list of repositories, so a coding job cannot work on it. Hand it off without code.", "invalid");
    if (l.project !== undefined && this.projectAccess(l, OWNER_NAME) !== "full") throw new ChatStateError(`This chat's project "${l.project}" is gone, so its work cannot be handed off.`, "conflict");
    const options = { ...(ask.code ? { skill: "code" as const, repo } : {}), data: this.levelOf(l), ...(l.providers ? { providers: l.providers } : {}), ...(l.project === undefined ? {} : { project: l.project }) };
    const { id } = this.deps.startJob!(handoffPrompt(ask.request, history, l.ownerTurns, l.title), options);
    this.emit(l, { type: "handoff", task: id, request: ask.request });
    return { task: id };
  }

  async handoff(id: string, given: { request?: unknown; code?: unknown }, by = OWNER_NAME): Promise<{ task: string }> {
    const l = await this.open(id);
    this.idle(l);
    if (!this.deps.startJob) throw new ChatStateError("This server cannot start jobs from a chat.", "unavailable");
    if (l.unattended || this.causedByToken(l, by)) throw new ChatStateError("Only the owner's own chats can be handed off to a job, and not one a named token has written in.", "conflict");
    const request = this.handoffRequest(given.request === undefined ? lastOwnerMessage(l.ownerTurns) : given.request);
    const started = await this.startHandoff(l, { request, code: given.code === true });
    l.history.push({ role: "user", content: handoffNote(started.task, request) });
    this.persist(l);
    return started;
  }

  private handoffRequest(raw: unknown): string {
    try {
      return checkHandoffRequest(raw);
    } catch (e) {
      if (e instanceof HandoffError) throw new ChatStateError(e.message, "invalid");
      throw e;
    }
  }

  private causedByToken(l: Live, actor: string): boolean {
    return l.tokenTouched || l.by !== OWNER_NAME || actor !== OWNER_NAME;
  }

  private async containerFor(l: Live): Promise<JobContainer | undefined> {
    const settings = this.deps.container;
    if (!settings) return undefined;
    const repo = this.deps.repos().find((r) => r.path === l.sandbox.repo) ?? { name: "", path: l.sandbox.repo };
    if (!wantsContainer(settings, repo, undefined)) return undefined;
    const runtime = await (this.deps.detectRuntime ?? detectRuntime)(settings.runtime);
    return runtime ? { runtime, settings, taskId: l.id, instance: this.deps.instance } : undefined;
  }

  private async askOwner(l: Live, req: Parameters<Approver>[0], reviewer?: Reviewer): Promise<boolean> {
    if (l.unattended) return l.approver ? l.approver({ ...req, ownerOnly: req.tier === "publish" || this.deps.projects?.ruleFor(l.project, "commands") === "owner" }).catch(() => false) : false;
    if (reviewer && (req.program || isWebRequest(req.command))) {
      const { answer, why } = await decide(req.command, reviewer);
      if (l.abort?.signal.aborted) return false;
      delete l.whyRefused;
      if (answer === "run") return true;
      if (answer === "refuse") {
        l.whyRefused = why;
        this.emit(l, { type: "notice", text: `Auto didn't run \`${this.hide(req.command)}\`. ${why}`.trim() });
        return false;
      }
      req = { ...req, reason: `Auto stopped to ask. ${why}` };
    }
    const key = approvalKey(req.command);
    const everyTime = asksEveryTime(req.tier) || !rememberable(req.command);
    const tokenTurn = l.turnBy !== OWNER_NAME;
    if (!everyTime && (l.always.has(key) || (tokenTurn && l.alwaysFromTokens.has(key)))) return true;
    const id = randomUUID();
    let asked: Pending | undefined;
    const decision = await new Promise<Decision>((resolve) => {
      asked = { id, command: req.command, reason: req.reason, tier: req.tier, resolve };
      l.pending.set(id, asked);
      this.setStatus(l, "waiting");
      this.emit(l, { type: "approval", id, command: req.command, reason: req.reason, ...(req.tier ? { tier: req.tier } : {}), everyTime });
      l.abort?.signal.addEventListener("abort", () => resolve("deny"), { once: true });
    });
    l.pending.delete(id);
    this.emit(l, { type: "approval_answer", id, decision });
    if (l.abort && !l.abort.signal.aborted) this.setStatus(l, "running");
    const grantedByToken = (asked?.answeredBy ?? OWNER_NAME) !== OWNER_NAME;
    if (decision === "always" && !everyTime) (grantedByToken ? l.alwaysFromTokens : l.always).add(key);
    return decision !== "deny";
  }

  get browser(): Browser | undefined {
    return this.deps.browser?.available ? this.deps.browser : undefined;
  }

  approvalTier(id: string, approvalId: string): Tier | null {
    return this.live.get(id)?.pending.get(approvalId)?.tier ?? null;
  }

  answerApproval(id: string, approvalId: string, decision: Decision, by = OWNER_NAME): void {
    const l = this.live.get(id);
    const p = l?.pending.get(approvalId);
    if (!l || !p) throw new ChatStateError("That question was already answered.", "not_found");
    if (by !== OWNER_NAME) this.markTokenTouched(l);
    p.answeredBy = by;
    p.resolve(decision);
  }

  stop(id: string): void {
    const l = this.live.get(id);
    if (!l) throw new ChatStateError("No such chat.", "not_found");
    if (!l.abort && !l.sides.some(this.isWorking)) throw new ChatStateError("Nothing is running.", "conflict");
    l.isHalted = true;
    this.haltSides(l);
    l.abort?.abort();
  }

  // ---- changes

  private async checkpoint(l: Live, label: string): Promise<boolean> {
    const committed = await commitSandbox(l.sandbox, `Annex chat: ${label.slice(0, 60)}`);
    if (committed) l.checkpoints.push(await headSha(l.sandbox));
    return committed;
  }

  private async announceChanges(l: Live): Promise<void> {
    const d = await diffSandbox(l.sandbox, undefined, l.base);
    this.emit(l, { type: "changes", files: d.files });
  }

  private idle(l: Live): void {
    if (l.status !== "idle") throw new ChatStateError("Wait for the agent to finish, or stop it first.", "conflict");
  }

  private writable(l: Live): void {
    if (readOnlyFolder(l.sandbox)) throw new ChatStateError("This folder is not a git repository, so the chat can only read it. Run git init and commit first to let it edit.", "conflict");
  }

  /** What changed, and what is known to work about it. */
  async diff(id: string): Promise<DiffResult & { proof: Proof | null }> {
    const l = await this.open(id);
    if (readOnlyFolder(l.sandbox)) return { files: [], patch: "", proof: null };
    const look = async () => ({ ...(await diffSandbox(l.sandbox, undefined, l.base)), proof: await proofOf(l.sandbox, l.base, l.checked) });
    return look().then((diff) => this.hideIn(diff), (e: unknown) => {
      if (e instanceof UntrustedGitError) throw new ChatStateError(e.message, "conflict");
      throw e;
    });
  }

  async undo(id: string): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    if (!l.checkpoints.length) throw new ChatStateError("Nothing to undo.", "conflict");
    l.checkpoints.pop();
    await resetSandbox(l.sandbox, l.checkpoints.at(-1) ?? l.base);
    l.history.push({ role: "user", content: "(The owner undid your last changes. The files are back as they were before that request.)" });
    await this.announceChanges(l);
    this.persist(l);
  }

  /** Merges the work into the owner's checkout, then starts a fresh working copy. */
  async apply(id: string): Promise<{ merged: boolean }> {
    const l = await this.open(id);
    this.idle(l);
    this.writable(l);
    if (l.side) return this.applyToFrom(l);
    if (l.sides.some(this.isWorking)) throw new ChatStateError("A side chat is still working. Wait for it, or stop it.", "conflict");
    await this.checkpoint(l, "before apply");
    try {
      const proof = this.hideIn(await proofOf(l.sandbox, l.base, l.checked));
      const r = await applySandbox(l.sandbox, applyMessage(proof));
      l.sandbox = await this.freshSandbox(l.sandbox.repo);
      l.base = await headSha(l.sandbox);
      l.checkpoints = [];
      l.checked = [];
      this.emit(l, { type: "changes", files: [] });
      this.persist(l);
      return r;
    } catch (e) {
      throw new ChatStateError(e instanceof Error ? e.message : String(e), "conflict");
    }
  }

  /** A side chat's work goes to the chat that started it, never past it into the project. */
  private async applyToFrom(l: Live): Promise<{ merged: boolean }> {
    const from = await this.open(l.side!.from);
    this.idle(from);
    try {
      const files = await this.takeSide(from, l);
      if (files.length && (await this.checkpoint(from, `took ${l.title}`))) await this.announceChanges(from);
      this.persist(from);
      return { merged: files.length > 0 };
    } catch (e) {
      throw new ChatStateError(e instanceof Error ? e.message : String(e), "conflict");
    }
  }

  async discard(id: string): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    this.writable(l);
    const repo = l.sandbox.repo;
    await removeSandbox(l.sandbox);
    l.sandbox = await this.freshSandbox(repo);
    l.base = await headSha(l.sandbox);
    if (l.side) l.side = { from: l.side.from, start: l.base, root: l.base };
    l.checkpoints = [];
    l.checked = [];
    this.emit(l, { type: "changes", files: [] });
    this.persist(l);
  }

  // ---- settings and history

  async setMode(id: string, mode: Mode, auto = false): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    if (mode === "build" && !this.mayAct(l)) throw new ChatStateError("This folder is not a git repository, so the chat can only read it. Run git init and commit first to let it edit.", "conflict");
    l.mode = mode;
    if (auto && mode === "build") l.auto = true;
    else delete l.auto;
    this.emit(l, { type: "mode", mode, ...(l.auto ? { auto: true as const } : {}) });
    this.persist(l);
  }

  async setEffort(id: string, effort: Effort | null): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    if (effort) l.effort = effort;
    else delete l.effort;
    this.emit(l, { type: "effort", effort });
    this.persist(l);
  }

  async setModel(id: string, given: string): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    l.model = this.pickModel(this.jobOf(l), given);
    this.emit(l, { type: "model", model: l.model.id });
    this.persist(l);
  }

  async clear(id: string): Promise<void> {
    const l = await this.open(id);
    this.idle(l);
    l.history = [];
    delete l.accountSession;
    this.setTodos(l, []);
    delete l.last;
    l.earlier = [];
    l.ownerTurns = [];
    this.store.remove(id);
  }

  async compact(id: string): Promise<{ before: number; after: number } | null> {
    const l = await this.open(id);
    this.idle(l);
    const model = l.model;
    const provider = model ? this.deps.registry.provider(model.provider) : undefined;
    if (model?.provider === ACCOUNT_PROVIDER) throw new ChatStateError("ChatGPT and Claude shorten a long chat by themselves when it is needed.", "invalid");
    if (!model || !provider) throw new ChatStateError("No model is selected.", "unavailable");
    const before = estimateTokens(l.history);
    const compacted = await compactMessages(
      [{ role: "system", content: "" }, ...l.history],
      async (t) => (await this.guard.turnFn(this.deps.turn, () => this.jobOf(l))({ provider, model: model.name, messages: [{ role: "system", content: SUMMARY_INSTRUCTION }, { role: "user", content: t }], maxTokens: 1024 })).content,
      4,
    ).catch(() => null);
    if (!compacted) return null;
    l.earlier = addEarlier(l.earlier, l.history.slice(0, l.history.length - (compacted.length - 2)));
    this.replaceHistory(l, compacted.slice(1));
    const after = estimateTokens(l.history);
    this.emit(l, { type: "compact", before, after });
    this.persist(l);
    return { before, after };
  }

  // ---- saving

  private markTokenTouched(l: Live): void {
    if (l.tokenTouched) return;
    l.tokenTouched = true;
    try {
      this.saveSession(l);
    } catch (e) {
      throw new ChatStateError(`This chat could not be saved, so nothing from a named token was taken: ${e instanceof Error ? e.message : String(e)}`, "unavailable");
    }
  }

  private persist(l: Live, history = l.history): void {
    try {
      this.saveSession(l, history);
    } catch {
      /* a chat that cannot be saved must not stop the work */
    }
  }

  private saveSession(l: Live, history = l.history): void {
    // A chat deleted while it worked still finishes its turn, and must not come back by being saved then.
    if (!history.length || this.live.get(l.id) !== l) return;
    this.store.save({
      id: l.id,
      repo: l.sandbox.repo,
      sandboxPath: l.sandbox.path,
      branch: l.sandbox.branch,
      base: l.base,
      checkpoints: l.checkpoints,
      ...(l.checked.length ? { checked: l.checked } : {}),
      provider: l.model?.provider,
      model: l.model?.name,
      mode: l.mode,
      ...(l.auto ? { auto: true as const } : {}),
      ...(l.effort ? { effort: l.effort } : {}),
      ...(l.accountSession ? { accountSession: l.accountSession } : {}),
      history,
      ...(l.earlier.length ? { earlier: l.earlier } : {}),
      todos: l.todos,
      ...(l.last ? { last: l.last } : {}),
      ...(l.side ? { side: l.side } : {}),
      ...(l.pull ? { pull: l.pull } : {}),
      ...(l.sides.length ? { sides: l.sides } : {}),
      ...(l.job === undefined ? {} : { job: l.job }),
      title: l.title,
      created: l.created,
      updated: (l.updated = new Date().toISOString()),
      data: l.data,
      ...(l.providers ? { providers: l.providers } : {}),
      ...(l.cloudModel === undefined ? {} : { cloudModel: l.cloudModel }),
      by: l.by,
      ...(l.byToken === undefined ? {} : { byToken: l.byToken }),
      ...(l.project === undefined ? {} : { project: l.project }),
      unattended: l.unattended,
      ...(l.onSharedFolder === undefined ? {} : { onSharedFolder: l.onSharedFolder }),
      ...(l.tokenTouched ? { tokenTouched: true } : {}),
      ...(l.ownerTurns.length ? { ownerTurns: l.ownerTurns } : {}),
      ...(l.fetched.size ? { fetched: [...l.fetched.keys()] } : {}),
    });
  }

  /** Stops every running turn. Called when the core shuts down. */
  stopAll(): void {
    for (const timer of this.looks.values()) clearTimeout(timer);
    this.looks.clear();
    for (const l of this.live.values()) l.abort?.abort();
  }
}

function stepLine(call: ToolCall): string {
  const parsed = parseArgs(call.arguments);
  return describeCall(call.name, "args" in parsed ? normalizeArgs(call.name, parsed.args) : {});
}

/** The conversation as a client shows it: what was said, and one line per tool result. */
export function viewOf(history: AgentMessage[]): ChatMessageView[] {
  const out: ChatMessageView[] = [];
  for (const m of history) {
    if (m.role === "user" && typeof m.content === "string" && m.content.startsWith(HARNESS_MARK)) continue;
    else if (m.role === "user" && typeof m.content === "string") out.push({ role: "user", text: asTyped(m.content) });
    else if (m.role === "assistant") {
      if (m.thought) out.push({ role: "thinking", text: m.thought.text, seconds: m.thought.seconds });
      if (m.content) out.push({ role: "assistant", text: m.content });
      for (const c of "toolCalls" in m ? m.toolCalls : []) out.push({ role: "tool", text: stepLine(c) });
    } else if (m.role === "tool") {
      const waiting = out.find((v) => v.role === "tool" && v.output === undefined);
      if (waiting) waiting.output = clip(String(m.content), TOOL_VIEW_CHARS);
    }
  }
  return out;
}
