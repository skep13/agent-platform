import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Hono } from "hono";
import { DEFAULT_DATA_LEVEL } from "./data-policy.js";
import { delegateEnv, findOnPath, NO_DELEGATE, resolveLaunch } from "./delegates.js";
import { commandsNeedShield } from "./jail.js";
import type { AgentMessage } from "./llm.js";
import { ownerOnly } from "./ops-routes.js";
import type { Model } from "./registry.js";
import type { Env, RouteMount } from "./server.js";
import { clip } from "./tools.js";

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
const CLAUDE_MODELS = ["opus", "sonnet", "haiku"];

/** The models ChatGPT's own program listed for this account, newest first. Only names are read. */
export function chatgptModels(home = process.env.CODEX_HOME || join(homedir(), ".codex")): string[] {
  try {
    const { models } = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")) as { models?: { slug?: unknown; visibility?: unknown }[] };
    return (models ?? []).filter((m) => m.visibility === "list" && typeof m.slug === "string" && SAFE_MODEL.test(m.slug)).map((m) => m.slug as string);
  } catch {
    return [];
  }
}

export interface AccountTurn {
  prompt: string;
  cwd: string;
  /** read: look only. edit: change files here. auto: also run what the work needs. */
  may: "read" | "edit" | "auto";
  signal: AbortSignal;
  onText: (text: string) => void;
  onStep?: (step: { call: string; ok: boolean; output: string }) => void;
  /** Asks the owner. Without it the answer is no. */
  approve?: (request: { command: string; reason: string }) => Promise<boolean>;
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
  private chatgpt: string[] = [];
  private checkedAt = 0;
  private checking: Promise<void> | null = null;
  private signingIn = new Map<AccountId, ChildProcess>();

  constructor(private ask: Probe = probe, private find: (id: AccountId) => string | null = Accounts.locate, private listed: () => string[] = chatgptModels) {}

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
    ).then(() => {
      this.chatgpt = this.now.get("chatgpt")?.signedIn ? this.listed() : [];
      this.checkedAt = Date.now();
    }).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  view(): AccountView[] {
    return ACCOUNT_IDS.map((id) => {
      const kind = KINDS[id];
      const now = this.now.get(id);
      return { id, name: kind.name, installed: now !== undefined, signedIn: now?.signedIn === true, ...(now?.signedIn && now.as ? { as: now.as } : {}), signIn: [kind.program, ...kind.signIn].join(" "), get: kind.get, canStart: kind.canStart, models: this.names(id).length };
    });
  }

  private names(id: AccountId): string[] {
    if (!this.now.get(id)?.signedIn) return [];
    if (id === "claude") return CLAUDE_MODELS;
    if (id === "chatgpt") return this.chatgpt.length ? this.chatgpt : ["default"];
    return [];
  }

  /** For the list of models. They answer in a chat the owner picks them for; nothing chooses one by itself, so a plan is never used up unasked. */
  models(): Model[] {
    if (Date.now() - this.checkedAt > STALE_MS) void this.check().catch(() => undefined);
    return ACCOUNT_IDS.flatMap((id) => this.names(id).map((name) => ({ id: `${id}/${name}`, provider: ACCOUNT_PROVIDER, name: `${id}/${name}`, roles: [], skills: [], score: 0, scores: {}, online: true, routeLabel: `Your ${KINDS[id].name} account`, data: DEFAULT_DATA_LEVEL })));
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
    if (commandsNeedShield()) throw new Error(`${model.routeLabel} was not used. ${NO_DELEGATE}`);
    const [id, name] = model.name.split("/") as [AccountId, string];
    const file = this.find(id);
    if (!file) throw new Error(`${KINDS[id].name}'s program is not on this computer any more.`);
    const launch = resolveLaunch(file, turnArgs(id, name, turn.may));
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

/** Claude Code's stream-json, with its permission questions sent here. */
function claudeTalk(turn: AccountTurn, send: Send, done: (answer: string) => void, failed: (why: string) => void): Talk {
  const calls = new Map<string, string>();
  const nameOf = (tool: string, input: Said = {}): string => String(input.command ?? [tool, input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? ""].join(" ").trim());
  let hasText = false;
  return {
    start: () => send({ type: "user", message: { role: "user", content: turn.prompt } }),
    hear: (m) => {
      if (m.type === "stream_event" && !m.parent_tool_use_id) {
        if (m.event?.type === "content_block_start" && m.event.content_block?.type === "text" && hasText) turn.onText("\n\n");
        if (m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta") {
          hasText = true;
          turn.onText(String(m.event.delta.text));
        }
      } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) if (c?.type === "tool_use") calls.set(c.id, nameOf(c.name, c.input));
      } else if (m.type === "user" && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) {
          const call = c?.type === "tool_result" ? calls.get(c.tool_use_id) : undefined;
          if (call !== undefined) turn.onStep?.({ call, ok: c.is_error !== true, output: textOf(c.content) });
        }
      } else if (m.type === "control_request") {
        const { tool_name: tool, input, description } = m.request ?? {};
        const answer = (response: object) => send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
        if (m.request?.subtype !== "can_use_tool") return void send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "not supported" } });
        // A question for the owner belongs in the reply, where they can answer it.
        if (tool === "AskUserQuestion" || tool === "ExitPlanMode") return void answer({ behavior: "deny", message: "Say this in your reply instead." });
        void ask(turn, nameOf(String(tool), input), typeof description === "string" ? `Claude: ${description}` : "Claude asks before this.").then((yes) => answer(yes ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: NO }));
      } else if (m.type === "result") {
        if (m.is_error === true || typeof m.result !== "string") failed(String(m.result ?? m.subtype ?? "no answer"));
        else done(m.result);
      }
    },
  };
}

/** Codex's app server, which its own apps use: text as it is written, and its questions about commands. */
function chatgptTalk(model: string, turn: AccountTurn, send: Send, done: (answer: string) => void, failed: (why: string) => void): Talk {
  let answer = "";
  let speaking = "";
  const START = 1;
  const THREAD = 2;
  const TURN = 3;
  return {
    start: () => send({ id: START, method: "initialize", params: { clientInfo: { name: "oriel", title: "Oriel", version: "0" }, capabilities: null } }),
    hear: (m) => {
      const p: Said = m.params ?? {};
      if (m.method === undefined) {
        if (m.error) return failed(String(m.error.message ?? "refused"));
        if (m.id === START) {
          send({ method: "initialized" });
          const limits = { sandbox: turn.may === "read" ? "read-only" : "workspace-write", approvalPolicy: turn.may === "read" ? "never" : "on-request", approvalsReviewer: turn.may === "auto" ? "auto_review" : "user" };
          send({ id: THREAD, method: "thread/start", params: { cwd: turn.cwd, ephemeral: true, ...limits, ...(model === "default" ? {} : { model }) } });
        } else if (m.id === THREAD) send({ id: TURN, method: "turn/start", params: { threadId: m.result?.thread?.id, input: [{ type: "text", text: turn.prompt, text_elements: [] }] } });
      } else if (m.id !== undefined) {
        if (m.method === "item/commandExecution/requestApproval" || m.method === "item/fileChange/requestApproval") {
          const command = typeof p.command === "string" ? p.command : m.method.includes("fileChange") ? "Change files outside its copy" : "Use the network";
          void ask(turn, command, p.reason ? `ChatGPT: ${p.reason}` : "ChatGPT asks to run this outside its sandbox.").then((yes) => send({ id: m.id, result: { decision: yes ? "accept" : "decline" } }));
        } else send({ id: m.id, error: { code: -32601, message: "not supported" } });
      } else if (m.method === "item/agentMessage/delta") {
        if (speaking && speaking !== p.itemId) turn.onText("\n\n");
        speaking = String(p.itemId);
        turn.onText(String(p.delta));
      } else if (m.method === "item/completed") {
        const item: Said = p.item ?? {};
        if (item.type === "agentMessage") answer = String(item.text);
        if (item.type === "commandExecution") turn.onStep?.({ call: String(item.command), ok: item.status === "completed" && (item.exitCode ?? 0) === 0, output: String(item.aggregatedOutput ?? "") });
        if (item.type === "fileChange") turn.onStep?.({ call: `edit ${(item.changes ?? []).map((c: Said) => c.path).join(", ")}`, ok: item.status === "completed", output: "" });
      } else if (m.method === "turn/completed") {
        if (p.turn?.status === "completed") done(answer);
        else failed(String(p.turn?.error?.message ?? p.turn?.status));
      }
    },
  };
}

/** Settings a project brings along are left out, so a repository can't change what the program may do. */
export function turnArgs(id: AccountId, model: string, may: AccountTurn["may"]): string[] {
  if (id === "claude") {
    const mode = { read: "plan", edit: "acceptEdits", auto: "auto" }[may];
    return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--setting-sources", "user", "--strict-mcp-config", "--permission-prompt-tool", "stdio", "--permission-mode", mode, "--model", model];
  }
  if (id === "chatgpt") return ["app-server"];
  throw new Error("That account has no models.");
}

const PAST_CHARS = 24_000;

/** These programs start fresh each time, so what was said before goes along. */
export function accountPrompt(system: string, history: AgentMessage[], request: string): string {
  const past = history.filter((m) => (m.role === "user" || m.role === "assistant") && (m.content ?? "").trim()).map((m) => `${m.role === "user" ? "Owner" : "You"}: ${m.content}`).join("\n\n");
  return [system, ...(past ? [`Earlier in this chat:\n${past.length > PAST_CHARS ? `…${past.slice(-PAST_CHARS)}` : past}`] : []), `The owner now says:\n${request}`].join("\n\n");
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
