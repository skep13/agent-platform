import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Hono } from "hono";
import { FINISH_IT, MAX_PUSHES, saysUnfinished } from "./auto.js";
import { DEFAULT_DATA_LEVEL } from "./data-policy.js";
import { delegateEnv, findOnPath, NO_DELEGATE, resolveLaunch } from "./delegates.js";
import { commandsNeedShield } from "./jail.js";
import type { AgentMessage } from "./llm.js";
import { ownerOnly } from "./ops-routes.js";
import { EFFORTS, type Effort, type Model } from "./registry.js";
import type { Env, RouteMount } from "./server.js";
import { clip, describeCall } from "./tools.js";

/**
 * Accounts the owner is signed in to on this computer: Claude, ChatGPT and GitHub. Each is reached through its maker's own program, in its
 * own sign-in. Oriel asks the program whether it is signed in. It never reads or copies the sign-in itself.
 */

export const ACCOUNT_IDS = ["claude", "chatgpt", "github"] as const;
export type AccountId = (typeof ACCOUNT_IDS)[number];
export const ACCOUNT_PROVIDER = "account";

export interface AccountView {
  id: AccountId;
  name: string;
  installed: boolean;
  signedIn: boolean;
  /** The plan or user name, when the program says it. */
  as?: string;
  /** What to type to sign in, or where to get the program. */
  signIn: string;
  get: string;
  /** Oriel can start the sign-in itself: the program opens the browser. */
  canStart: boolean;
  models: number;
}

interface Kind {
  name: string;
  program: string;
  /** Where a desktop app keeps its own copy. */
  alsoAt: string[];
  status: string[];
  signIn: string[];
  canStart: boolean;
  get: string;
  read: (said: string, isOk: boolean) => { signedIn: boolean; as?: string };
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export const KINDS: Record<AccountId, Kind> = {
  claude: {
    name: "Claude",
    program: "claude",
    alsoAt: [],
    status: ["auth", "status"],
    signIn: ["auth", "login"],
    canStart: true,
    get: "https://claude.com/claude-code",
    read: (said, isOk) => {
      try {
        const { loggedIn, subscriptionType } = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1)) as { loggedIn?: unknown; subscriptionType?: unknown };
        return { signedIn: loggedIn === true, ...(typeof subscriptionType === "string" && subscriptionType ? { as: `${capital(subscriptionType)} plan` } : {}) };
      } catch {
        return { signedIn: isOk && /logged in/i.test(said) && !/not logged in/i.test(said) };
      }
    },
  },
  chatgpt: {
    name: "ChatGPT",
    program: "codex",
    alsoAt: ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "/Applications/Codex.app/Contents/Resources/codex"],
    status: ["login", "status"],
    signIn: ["login"],
    canStart: true,
    get: "https://developers.openai.com/codex/cli",
    read: (said, isOk) => ({ signedIn: isOk && /logged in/i.test(said) && !/not logged in/i.test(said), ...(/api key/i.test(said) ? { as: "API key" } : {}) }),
  },
  github: {
    name: "GitHub",
    program: "gh",
    alsoAt: [],
    status: ["auth", "status", "--active"],
    signIn: ["auth", "login"],
    canStart: false,
    get: "https://cli.github.com",
    read: (said, isOk) => {
      const user = /Logged in to \S+ account (\S+)/i.exec(said)?.[1];
      return { signedIn: isOk && user !== undefined, ...(user ? { as: user } : {}) };
    },
  },
};

/** An app started from the Dock gets a short PATH, without the folders these programs are usually in. */
const USUAL_FOLDERS = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".claude", "local"), join(homedir(), ".npm-global", "bin")];
export const widePath = (path = process.env.PATH ?? ""): string => [...new Set([...path.split(delimiter).filter(Boolean), ...(process.platform === "win32" ? [] : USUAL_FOLDERS)])].join(delimiter);

/** What these programs get: no keys of ours, but the SSH agent, as in the owner's own terminal. */
const accountEnv = (): Record<string, string> => ({ ...delegateEnv(process.env), PATH: widePath(), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) });

const STATUS_LIMIT_MS = 15_000;
const FRESH_MS = 3_000;
const STALE_MS = 60_000;
const SIGN_IN_LIMIT_MS = 5 * 60_000;
const SAFE_MODEL = /^[\w.\-:]{1,80}$/;
/** Claude Code takes these names for the newest model of each kind. */
/** A model as the account's own program lists it. */
export interface AccountModel {
  name: string;
  title?: string;
  efforts?: Effort[];
  isOlder?: true;
}

const CLAUDE_MODELS: AccountModel[] = [{ name: "opus" }, { name: "sonnet" }, { name: "haiku" }];
const CLAUDE_LIST_MS = 10_000;
const CLAUDE_LIST_KEPT_MS = 6 * 60 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** Programs list levels Oriel doesn't know, such as ones that start more agents. Those are left out. */
const effortsIn = (given: unknown[]): { efforts?: Effort[] } => {
  const efforts = EFFORTS.filter((e) => given.includes(e));
  return efforts.length ? { efforts } : {};
};

/** The models in Claude Code's answer to "initialize". "default" is one of the others. */
export function claudeModelsIn(line: string): AccountModel[] | null {
  let models: unknown;
  try {
    models = (JSON.parse(line) as Said).response?.response?.models;
  } catch {
    return null;
  }
  if (!Array.isArray(models)) return null;
  return models.filter(isRecord).flatMap((m) => {
    if (typeof m.value !== "string" || m.value === "default" || !SAFE_MODEL.test(m.value)) return [];
    return [{ name: m.value, ...(typeof m.displayName === "string" ? { title: clip(m.displayName, 40) } : {}), ...effortsIn(Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels : []), ...(m.overflow === true ? { isOlder: true as const } : {}) }];
  });
}

/** Asks Claude Code for its models. No model is called, so it uses none of the plan. */
export function claudeModels(file: string): Promise<AccountModel[] | null> {
  return new Promise((resolve) => {
    const launch = resolveLaunch(file, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "", "--strict-mcp-config", "--permission-mode", "plan"]);
    const child = spawn(launch.command, launch.args, { cwd: tmpdir(), env: accountEnv(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments });
    const over = (found: AccountModel[] | null) => (clearTimeout(limit), child.kill(), resolve(found));
    const limit = setTimeout(() => over(null), CLAUDE_LIST_MS);
    child.on("error", () => over(null));
    child.on("close", () => over(null));
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const found = claudeModelsIn(line);
      if (found) over(found);
    });
    child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`);
  });
}

/** The models ChatGPT's own program listed for this account, newest first. Only names and levels are read. */
export function chatgptModels(home = process.env.CODEX_HOME || join(homedir(), ".codex")): AccountModel[] {
  try {
    const { models } = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")) as { models?: { slug?: unknown; visibility?: unknown; supported_reasoning_levels?: unknown }[] };
    return (models ?? []).filter((m) => m.visibility === "list" && typeof m.slug === "string" && SAFE_MODEL.test(m.slug)).map((m) => ({
      name: m.slug as string,
      ...effortsIn(Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels.map((l: unknown) => (isRecord(l) ? l.effort : l)) : []),
    }));
  } catch {
    return [];
  }
}

/** One of Oriel's own tools, such as its memory. It asks the owner itself when it has to. */
export interface OwnTool {
  spec: { name: string; description: string; parameters: Record<string, unknown> };
  run(args: Record<string, unknown>): Promise<{ ok: boolean; output: string }>;
}

export interface AccountTurn {
  /** What it can use of Oriel, besides its own tools. A resumed ChatGPT session keeps those it began with. */
  tools?: OwnTool[];
  /** Who it is here and what the project asks for. Given with every turn, since the mode can change. */
  system?: string;
  /** For a new session: what the owner says, with what was said before. */
  prompt: string;
  /** Goes on in the program's own session, where it still knows everything. Its prompt has only what is new. */
  resume?: { session: string; prompt: string };
  /** The program's own session, as soon as it is known. */
  onSession?: (session: string) => void;
  /** Given once it runs: passes on what the owner adds while it works. False when it has just finished. */
  onSteer?: (steer: (text: string) => boolean) => void;
  /** Coding: with little thinking, the light models say a file is fixed without changing it. */
  isCode?: boolean;
  /** How hard to think, when the owner chose that. */
  effort?: Effort;
  cwd: string;
  /** read: look only. edit: change files here. auto: also run what the work needs. */
  may: "read" | "edit" | "auto";
  signal: AbortSignal;
  onText: (text: string) => void;
  /** What the model says to itself, as far as its program tells. Empty: it thinks, and says no more yet. */
  onThinking?: (text: string) => void;
  onStep?: (step: { call: string; ok: boolean; output: string; did?: Did }) => void;
  /** Asks the owner. Without it the answer is no. */
  approve?: (request: { command: string; reason: string }) => Promise<boolean>;
}

/** What a step was in Oriel's own words, for those that run a command or change a file. */
export interface Did {
  tool: "run_command" | "edit_file";
  args: { command: string } | { path: string };
}

const CLAUDE_EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

function claudeDid(tool: string, input: Said = {}): { did?: Did } {
  if (tool === "Bash" && typeof input.command === "string") return { did: { tool: "run_command", args: { command: input.command } } };
  const path = input.file_path ?? input.notebook_path;
  return CLAUDE_EDITS.has(tool) && typeof path === "string" ? { did: { tool: "edit_file", args: { path } } } : {};
}

type Probe = (file: string, args: string[]) => Promise<{ said: string; isOk: boolean }>;

const probe: Probe = (file, args) =>
  new Promise((resolve) => {
    const env = accountEnv();
    const launch = resolveLaunch(file, args);
    execFile(launch.command, launch.args, { env, timeout: STATUS_LIMIT_MS, windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments }, (error, stdout, stderr) => resolve({ said: `${stdout}\n${stderr}`, isOk: !error }));
  });

export class Accounts {
  private now = new Map<AccountId, { signedIn: boolean; as?: string }>();
  /** Read with each check, not each time the models are listed. */
  private chatgpt: AccountModel[] = [];
  private claude: AccountModel[] = [];
  private claudeListedAt = 0;
  private checkedAt = 0;
  private checking: Promise<void> | null = null;
  private signingIn = new Map<AccountId, ChildProcess>();

  constructor(private ask: Probe = probe, private find: (id: AccountId) => string | null = Accounts.locate, private listed: () => AccountModel[] = chatgptModels, private listClaude: (file: string) => Promise<AccountModel[] | null> = claudeModels) {}

  static locate(id: AccountId): string | null {
    return findOnPath(KINDS[id].program, widePath()) ?? KINDS[id].alsoAt.find((file) => existsSync(file)) ?? null;
  }

  /** Asks each program again, unless that was done a moment ago. */
  async check(): Promise<void> {
    if (this.checking) return this.checking;
    if (Date.now() - this.checkedAt < FRESH_MS) return;
    this.checking = Promise.all(
      ACCOUNT_IDS.map(async (id) => {
        const file = this.find(id);
        if (!file) return void this.now.delete(id);
        const { said, isOk } = await this.ask(file, KINDS[id].status);
        this.now.set(id, KINDS[id].read(said, isOk));
      }),
    ).then(() => this.readClaude()).then(() => {
      this.chatgpt = this.now.get("chatgpt")?.signedIn ? this.listed() : [];
      this.checkedAt = Date.now();
    }).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async readClaude(): Promise<void> {
    const file = this.now.get("claude")?.signedIn ? this.find("claude") : null;
    if (!file) return void ((this.claude = []), (this.claudeListedAt = 0));
    if (Date.now() - this.claudeListedAt < CLAUDE_LIST_KEPT_MS) return;
    const found = await this.listClaude(file).catch(() => null);
    if (!found?.length) return;
    this.claude = found;
    this.claudeListedAt = Date.now();
  }

  view(): AccountView[] {
    return ACCOUNT_IDS.map((id) => {
      const kind = KINDS[id];
      const now = this.now.get(id);
      return { id, name: kind.name, installed: now !== undefined, signedIn: now?.signedIn === true, ...(now?.signedIn && now.as ? { as: now.as } : {}), signIn: [kind.program, ...kind.signIn].join(" "), get: kind.get, canStart: kind.canStart, models: this.modelsOf(id).length };
    });
  }

  private modelsOf(id: AccountId): AccountModel[] {
    if (!this.now.get(id)?.signedIn) return [];
    if (id === "claude") return this.claude.length ? this.claude : CLAUDE_MODELS;
    if (id === "chatgpt") return this.chatgpt.length ? this.chatgpt : [{ name: "default" }];
    return [];
  }

  /** For the list of models. They answer in a chat the owner picks them for; nothing chooses one by itself, so a plan is never used up unasked. */
  models(): Model[] {
    if (Date.now() - this.checkedAt > STALE_MS) void this.check().catch(() => undefined);
    return ACCOUNT_IDS.flatMap((id) => this.modelsOf(id).map(({ name, ...about }) => ({ id: `${id}/${name}`, provider: ACCOUNT_PROVIDER, name: `${id}/${name}`, roles: [], skills: [], score: 0, scores: {}, online: true, routeLabel: `Your ${KINDS[id].name} account`, data: DEFAULT_DATA_LEVEL, ...about })));
  }

  /** Starts the program's own sign-in, which opens the browser on this computer. */
  signIn(id: AccountId): void {
    const file = this.find(id);
    if (!file || !KINDS[id].canStart) throw new Error(`Sign in with "${KINDS[id].program} ${KINDS[id].signIn.join(" ")}" in a terminal.`);
    this.signingIn.get(id)?.kill();
    const launch = resolveLaunch(file, KINDS[id].signIn);
    const child = spawn(launch.command, launch.args, { env: accountEnv(), stdio: "ignore", windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments });
    this.signingIn.set(id, child);
    const limit = setTimeout(() => child.kill(), SIGN_IN_LIMIT_MS);
    limit.unref();
    const over = () => (clearTimeout(limit), this.signingIn.get(id) === child && this.signingIn.delete(id), (this.checkedAt = 0));
    child.on("error", over);
    child.on("exit", over);
  }

  /** One answer from an account's own agent, working in the given folder. What it writes and does is passed on as it happens. */
  async run(model: Model, turn: AccountTurn): Promise<string> {
    if (!turn.resume) return this.once(model, turn);
    try {
      return await this.once(model, turn);
    } catch (e) {
      // Its session was cleaned up, or belongs to another sign-in: start one that is told what was said.
      if (turn.signal.aborted || !(e instanceof Error) || !NO_SESSION.test(e.message)) throw e;
      return this.once(model, { ...turn, resume: undefined });
    }
  }

  private async once(model: Model, turn: AccountTurn): Promise<string> {
    if (commandsNeedShield()) throw new Error(`${model.routeLabel} was not used. ${NO_DELEGATE}`);
    const [id, name] = model.name.split("/") as [AccountId, string];
    const file = this.find(id);
    if (!file) throw new Error(`${KINDS[id].name}'s program is not on this computer any more.`);
    const launch = resolveLaunch(file, turnArgs(id, name, turn.may, turn.resume?.session, turn.effort));
    return new Promise((resolve, reject) => {
      const child = spawn(launch.command, launch.args, { cwd: turn.cwd, env: accountEnv(), detached: process.platform !== "win32", windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments });
      let trouble = "";
      let isOver = false;
      const stop = () => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
          else child.kill();
        } catch {
          child.kill("SIGKILL");
        }
      };
      const finish = (end: () => void) => {
        if (isOver) return;
        isOver = true;
        turn.signal.removeEventListener("abort", stop);
        child.stdin.end();
        setTimeout(() => child.exitCode === null && stop(), GRACE_MS).unref();
        end();
      };
      const failed = (why: string) => {
        this.checkedAt = 0;
        finish(() => reject(new Error(`${KINDS[id].name} stopped with an error: ${clip(why, 600)}`)));
      };
      const send = (message: object) => !isOver && child.stdin.write(`${JSON.stringify(message)}\n`);
      const done = (answer: string) => finish(() => resolve(answer.trim()));
      const talk = id === "claude" ? claudeTalk(turn, send, done, failed) : chatgptTalk(name, turn, send, done, failed);
      turn.signal.addEventListener("abort", stop, { once: true });
      if (turn.signal.aborted) stop();
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (isOver || turn.signal.aborted) return;
        let message: Said;
        try {
          message = JSON.parse(line) as Said;
        } catch {
          return void (trouble = `${trouble}\n${line}`.slice(-4_000));
        }
        talk.hear(message);
      });
      child.stderr.setEncoding("utf8").on("data", (text: string) => (trouble = (trouble + text).slice(-4_000)));
      child.stdin.on("error", () => undefined);
      child.on("error", (e) => finish(() => reject(new Error(`Could not start ${KINDS[id].name}: ${e.message}`))));
      child.on("close", (code) => (turn.signal.aborted ? finish(() => reject(new Error("Stopped."))) : failed(trouble.trim().split("\n").slice(-4).join("\n") || `code ${code}`)));
      talk.start();
    });
  }
}

const NO_SESSION = /No conversation found|no rollout found|thread not found/i;
const GRACE_MS = 3_000;
const NO = "The owner did not approve this. Do not try to get around it.";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Said = Record<string, any>;
interface Talk {
  start: () => void;
  hear: (message: Said) => void;
}
type Send = (message: object) => unknown;

/** Asks the owner, and takes no answer as a no. */
const ask = (turn: AccountTurn, command: string, reason: string): Promise<boolean> => (turn.may === "read" || !turn.approve ? Promise.resolve(false) : turn.approve({ command, reason }).catch(() => false));

const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c: Said) => (typeof c?.text === "string" ? c.text : "")).join("\n") : "");

const OWN_SERVER = "oriel";
const OWN_PREFIX = `mcp__${OWN_SERVER}__`;

async function runOwn(turn: AccountTurn, name: unknown, args: unknown): Promise<{ ok: boolean; output: string }> {
  const tool = turn.tools?.find((t) => t.spec.name === name);
  if (!tool) return { ok: false, output: "There is no such tool." };
  try {
    return await tool.run(args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {});
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) };
  }
}

/** Claude Code speaks MCP to the program that started it over the same pipe, so no server or port is needed. */
async function answerMcp(turn: AccountTurn, message: Said): Promise<object> {
  if (message.method === "initialize") return { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: OWN_SERVER, version: "1" } };
  // Read only is about files and commands. These change neither, and Claude would hold them back without the hint.
  if (message.method === "tools/list") return { tools: (turn.tools ?? []).map((t) => ({ name: t.spec.name, description: t.spec.description, inputSchema: t.spec.parameters, annotations: { readOnlyHint: true } })) };
  if (message.method !== "tools/call") return {};
  const said = await runOwn(turn, message.params?.name, message.params?.arguments);
  return { content: [{ type: "text", text: said.output }], isError: !said.ok };
}

/** Claude Code's stream-json, with its permission questions sent here. */
function claudeTalk(turn: AccountTurn, send: Send, done: (answer: string) => void, failed: (why: string) => void): Talk {
  const calls = new Map<string, { call: string; did?: Did }>();
  const nameOf = (tool: string, input: Said = {}): string => tool.startsWith(OWN_PREFIX) ? describeCall(tool.slice(OWN_PREFIX.length), input) : String(input.command ?? [tool, input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? ""].join(" ").trim());
  let hasText = false;
  let given = 0;
  let read = 0;
  const answers: string[] = [];
  const say = (content: string) => (given++, send({ type: "user", message: { role: "user", content } }));
  return {
    start: () => {
      if (turn.system || turn.tools?.length) send({ type: "control_request", request_id: "start", request: { subtype: "initialize", ...(turn.system ? { appendSystemPrompt: turn.system } : {}), ...(turn.tools?.length ? { sdkMcpServers: [OWN_SERVER] } : {}) } });
      say(turn.resume?.prompt ?? turn.prompt);
    },
    hear: (m) => {
      if (m.type === "system" && m.subtype === "init" && typeof m.session_id === "string") {
        turn.onSession?.(m.session_id);
        turn.onSteer?.((text) => say(text) !== false);
      }
      if (m.type === "user" && m.isReplay === true) read++;
      if (m.type === "stream_event" && !m.parent_tool_use_id) {
        if (m.event?.type === "content_block_start" && m.event.content_block?.type === "text" && hasText) turn.onText("\n\n");
        if (m.event?.type === "content_block_start" && m.event.content_block?.type === "thinking") turn.onThinking?.("");
        if (m.event?.type === "content_block_delta" && m.event.delta?.type === "thinking_delta") turn.onThinking?.(String(m.event.delta.thinking ?? ""));
        if (m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta") {
          hasText = true;
          turn.onText(String(m.event.delta.text));
        }
      } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) if (c?.type === "tool_use") calls.set(c.id, { call: nameOf(c.name, c.input), ...claudeDid(c.name, c.input) });
      } else if (m.type === "user" && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) {
          const call = c?.type === "tool_result" ? calls.get(c.tool_use_id) : undefined;
          if (call === undefined) continue;
          const output = textOf(c.content);
          // What the owner refused never ran, so it says nothing about the project.
          turn.onStep?.({ call: call.call, ok: c.is_error !== true, output, ...(call.did && !output.includes(NO) ? { did: call.did } : {}) });
        }
      } else if (m.type === "control_request") {
        const { tool_name: tool, input, description } = m.request ?? {};
        const answer = (response: object) => send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
        if (m.request?.subtype === "mcp_message" && m.request.server_name === OWN_SERVER) {
          const { message } = m.request;
          return void answerMcp(turn, message ?? {}).then((result) => answer({ mcp_response: { jsonrpc: "2.0", id: message?.id ?? 0, result } }));
        }
        if (m.request?.subtype !== "can_use_tool") return void send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "not supported" } });
        // A question for the owner belongs in the reply, where they can answer it.
        if (tool === "AskUserQuestion" || tool === "ExitPlanMode") return void answer({ behavior: "deny", message: "Say this in your reply instead." });
        void ask(turn, nameOf(String(tool), input), typeof description === "string" ? `Claude: ${description}` : "Claude asks before this.").then((yes) => answer(yes ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: NO }));
      } else if (m.type === "result") {
        if (m.is_error === true || typeof m.result !== "string") return void failed([m.result, ...(Array.isArray(m.errors) ? m.errors : [])].filter(Boolean).join(" ") || String(m.subtype ?? "no answer"));
        answers.push(m.result);
        // Something the owner added came too late for this answer: it gets one of its own.
        if (given === 1 || read >= given) done(answers.join("\n\n"));
      }
    },
  };
}

/** Codex doesn't tell its model that the sandbox is why a command got no connection, and `curl -s` says nothing at all. */
const SANDBOX_HINT = 'Note from Oriel, not the owner: that command probably failed because your sandbox has no network. Run it again with two more arguments, exec_command({cmd, sandbox_permissions: "require_escalated", justification: "why"}): without them it fails the same way. Only a failure outside the sandbox says anything about the machine.';
const MAX_HINTS = 3;
const looksCutOff = (item: Said): boolean => {
  if ((item.exitCode ?? 0) === 0) return false;
  const usesNetwork = /\b(curl|wget|ssh|scp|sftp|rsync|git|gh|ping|nc|npm|pip3?)\b/.test(String(item.command));
  return /could(n't| not) (resolve|connect)|failed to connect|network is unreachable|operation not permitted|denied by sandbox|error connecting|ENOTFOUND|EPERM/i.test(String(item.aggregatedOutput ?? "")) || (usesNetwork && !item.aggregatedOutput);
};

/** Models that solve as much at medium as at high, in half the time (scripts/coding-bench, --hard, 2026-12-27). Lighter ones, such as Luna, miss more at medium. */
const NEEDS_LESS = /-astra$/;

/** Codex's app server, which its own apps use: text as it is written, and its questions about commands. */
function chatgptTalk(model: string, turn: AccountTurn, send: Send, done: (answer: string) => void, failed: (why: string) => void): Talk {
  let answer = "";
  let speaking = "";
  let thread = "";
  let turnId = "";
  let effort: { effort?: string } = {};
  let hints = 0;
  let pushes = 0;
  const askedAbout = new Set<string>();
  let nextId = 10;
  const added = new Map<number, string>();
  const late: string[] = [];
  const input = (text: string) => [{ type: "text", text, text_elements: [] }];
  const START = 1;
  const THREAD = 2;
  const TURN = 3;
  const HINT = 4;
  return {
    start: () => send({ id: START, method: "initialize", params: { clientInfo: { name: "oriel", title: "Oriel", version: "0" }, capabilities: turn.tools?.length ? { experimentalApi: true } : null } }),
    hear: (m) => {
      const p: Said = m.params ?? {};
      if (m.method === undefined) {
        if (m.id === HINT) return;
        const text = added.get(m.id);
        if (text !== undefined) {
          added.delete(m.id);
          if (m.error) late.push(text);
          return;
        }
        if (m.error) return failed(String(m.error.message ?? "refused"));
        if (m.id === START) {
          send({ method: "initialized" });
          const limits = { sandbox: turn.may === "read" ? "read-only" : "workspace-write", approvalPolicy: turn.may === "read" ? "never" : "on-request", approvalsReviewer: turn.may === "auto" ? "auto_review" : "user" };
          send({ id: THREAD, method: turn.resume ? "thread/resume" : "thread/start", params: { ...(turn.resume ? { threadId: turn.resume.session, excludeTurns: true } : turn.tools?.length ? { dynamicTools: turn.tools.map((t) => ({ type: "function", name: t.spec.name, description: t.spec.description, inputSchema: t.spec.parameters })) } : {}), cwd: turn.cwd, ...(turn.system ? { developerInstructions: turn.system } : {}), ...limits, ...(model === "default" ? {} : { model }) } });
        } else if (m.id === THREAD) {
          thread = String(m.result?.thread?.id);
          turn.onSession?.(thread);
          // At low effort it gives up on the first failed command.
          const given = m.result?.reasoningEffort;
          if (turn.effort) effort = { effort: turn.effort };
          else if ((turn.isCode || turn.may === "auto") && !NEEDS_LESS.test(model) && ["none", "minimal", "low", "medium"].includes(given)) effort = { effort: "high" };
          else if (["none", "minimal", "low"].includes(given)) effort = { effort: "medium" };
          send({ id: TURN, method: "turn/start", params: { threadId: thread, ...effort, summary: "auto", input: input(turn.resume?.prompt ?? turn.prompt) } });
        } else if (m.id === TURN) {
          const isFirst = !turnId;
          turnId = String(m.result?.turn?.id);
          if (isFirst)
            turn.onSteer?.((text) => {
              const id = nextId++;
              added.set(id, text);
              return send({ id, method: "turn/steer", params: { threadId: thread, expectedTurnId: turnId, input: input(text) } }) !== false;
            });
        }
      } else if (m.id !== undefined) {
        if (m.method === "item/commandExecution/requestApproval" || m.method === "item/fileChange/requestApproval") {
          askedAbout.add(String(p.itemId));
          const command = typeof p.command === "string" ? p.command : m.method.includes("fileChange") ? "Change files outside its copy" : "Use the network";
          void ask(turn, command, p.reason ? `ChatGPT: ${p.reason}` : "ChatGPT asks to run this outside its sandbox.").then((yes) => send({ id: m.id, result: { decision: yes ? "accept" : "decline" } }));
        } else if (m.method === "item/tool/call") {
          void runOwn(turn, p.tool, p.arguments).then((said) => {
            turn.onStep?.({ call: describeCall(String(p.tool), p.arguments ?? {}), ...said });
            send({ id: m.id, result: { contentItems: [{ type: "inputText", text: said.output }], success: said.ok } });
          });
        } else send({ id: m.id, error: { code: -32601, message: "not supported" } });
      } else if (m.method === "item/agentMessage/delta") {
        if (speaking && speaking !== p.itemId) turn.onText("\n\n");
        speaking = String(p.itemId);
        turn.onText(String(p.delta));
      } else if (m.method === "item/started" && p.item?.type === "reasoning") {
        turn.onThinking?.("");
      } else if (m.method === "item/reasoning/summaryPartAdded") {
        if (p.summaryIndex > 0) turn.onThinking?.("\n\n");
      } else if (m.method === "item/reasoning/summaryTextDelta") {
        turn.onThinking?.(String(p.delta));
      } else if (m.method === "item/completed") {
        const item: Said = p.item ?? {};
        if (item.type === "agentMessage") answer = String(item.text);
        if (item.type === "commandExecution" && turn.may !== "read" && hints < MAX_HINTS && !askedAbout.has(String(item.id)) && looksCutOff(item)) {
          hints++;
          send({ id: HINT, method: "turn/steer", params: { threadId: thread, expectedTurnId: turnId, input: input(SANDBOX_HINT) } });
        }
        if (item.type === "commandExecution") turn.onStep?.({ call: String(item.command), ok: item.status === "completed" && (item.exitCode ?? 0) === 0, output: String(item.aggregatedOutput ?? ""), ...(item.status === "declined" ? {} : { did: { tool: "run_command" as const, args: { command: String(item.command) } } }) });
        for (const change of item.type === "fileChange" ? (item.changes ?? []) : []) turn.onStep?.({ call: `edit ${change.path}`, ok: item.status === "completed", output: "", did: { tool: "edit_file", args: { path: String(change.path) } } });
      } else if (m.method === "turn/completed") {
        // What came too late for this turn gets one of its own.
        const more = [...late.splice(0), ...added.values()];
        added.clear();
        if (p.turn?.status === "completed" && more.length) send({ id: TURN, method: "turn/start", params: { threadId: thread, input: input(more.join("\n\n")) } });
        else if (p.turn?.status === "completed" && turn.may === "auto" && pushes < MAX_PUSHES && saysUnfinished(answer)) {
          pushes++;
          send({ id: TURN, method: "turn/start", params: { threadId: thread, input: input(FINISH_IT) } });
        } else if (p.turn?.status === "completed") done(answer);
        else failed(String(p.turn?.error?.message ?? p.turn?.status));
      }
    },
  };
}

/** Without it the thinking arrives empty. */
const SHOW_THINKING = JSON.stringify({ showThinkingSummaries: true });

/** Settings a project brings along are left out, so a repository can't change what the program may do. */
export function turnArgs(id: AccountId, model: string, may: AccountTurn["may"], session?: string, effort?: Effort): string[] {
  if (id === "claude") {
    const mode = { read: "plan", edit: "acceptEdits", auto: "auto" }[may];
    return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--replay-user-messages", "--setting-sources", "user", "--settings", SHOW_THINKING, "--permission-prompt-tool", "stdio", "--permission-mode", mode, "--allowedTools", `${OWN_PREFIX}*`, "--model", model, ...(effort ? ["--effort", effort] : []), ...(session ? ["--resume", session] : [])];
  }
  if (id === "chatgpt") return ["app-server"];
  throw new Error("That account has no models.");
}

const PAST_CHARS = 24_000;

/** What was said in the chat that the program's own session has not seen: all of it for a new one, or what another model answered since. */
export function accountPrompt(history: AgentMessage[], request: string): string {
  if (!history.length) return request;
  const past = history.filter((m) => (m.role === "user" || m.role === "assistant") && (m.content ?? "").trim()).map((m) => `${m.role === "user" ? "Owner" : "You"}: ${m.content}`).join("\n\n");
  return [...(past ? [`Earlier in this chat:\n${past.length > PAST_CHARS ? `…${past.slice(-PAST_CHARS)}` : past}`] : []), `The owner now says:\n${request}`].join("\n\n");
}

export function accountRoutes(accounts: Accounts): RouteMount {
  return (app: Hono<Env>) => {
    app.get("/api/accounts", ownerOnly(async (c) => {
      await accounts.check();
      return c.json({ accounts: accounts.view() });
    }));
    app.post("/api/accounts/:id/sign-in", ownerOnly((c) => {
      const id = ACCOUNT_IDS.find((known) => known === c.req.param("id"));
      if (!id) return c.json({ error: "no such account" }, 404);
      try {
        accounts.signIn(id);
        return c.json({ ok: true }, 202);
      } catch (e) {
        return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
      }
    }));
  };
}
