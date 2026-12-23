import { realpathSync } from "node:fs";
import { relative, sep, isAbsolute } from "node:path";
import { findOnPath } from "./delegates.js";
import { OWNER_ONLY_TIER, type NamedSecret } from "./owner-tools.js";
import { escapeNonAscii } from "./run-files.js";
import { checkOutgoing, openSecretSocket, RequestRefused, sendWithSecret, type Outgoing, type Reach, type Reply } from "./secret-proxy.js";
import { headerParts, type OpenSecret, type SecretStore, type SecretView } from "./secret-store.js";
import { classifyCommand, clip, fail, ok, runProgram, str, type Tool, type ToolContext, type ToolResult } from "./tools.js";

export interface SecretUser {
  ids: string[];
  project?: string;
  hasProject: boolean;
  byToken: boolean;
  unattended?: { job: string; secrets: string[] };
}

export type SecretUse = (name: string, use: string) => void;

export const PROXY_ENV = "ANNEX_SECRET_PROXY";
const ANSWER_CHARS = 20_000;
const BODY_SHOWN_CHARS = 600;
const ADDRESS_SHOWN_CHARS = 1_000;
const PROXIED_COMMAND_TIMEOUT_MS = 10 * 60_000;
const HTTP_ERROR = 400;
const NOT_YOURS = "No secret by that name may be used here.";
const NOT_APPROVED = "The owner did not approve this use of the secret. Nothing was sent.";
const CHANGED = "The secret was changed or removed while the question was open, so it was not used.";

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const shown = (text: string, limit: number): string => {
  const escaped = escapeNonAscii(text.replace(/\\/g, "\\\\"));
  return escaped.length > limit ? `${escaped.slice(0, limit)} [${escaped.length - limit} more characters]` : escaped;
};

function mayUse(secret: SecretView, user: SecretUser): boolean {
  if (user.byToken && !secret.tokens) return false;
  const byProject = user.hasProject && user.project !== undefined && secret.projects.includes(user.project);
  return byProject || user.ids.some((id) => secret.jobs.includes(id));
}

const isNamedForJob = (secret: SecretView, { unattended }: SecretUser): boolean =>
  unattended !== undefined && (unattended.secrets.includes(secret.name) || secret.jobs.includes(unattended.job));

function describe(secret: SecretView): string {
  const uses = [...(secret.hosts.length ? [`requests to ${secret.hosts.join(", ")}`] : []), ...(secret.programs.length ? [`the program ${secret.programs.join(", ")} (reads ${secret.env})`] : [])];
  return `"${secret.name}" for ${uses.join(" and ")}`;
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function headersFrom(given: unknown): Record<string, string> {
  if (given === undefined || given === null) return {};
  if (typeof given !== "object" || Array.isArray(given) || Object.values(given).some((value) => typeof value !== "string")) throw new RequestRefused("headers must be an object of names and texts.");
  return given as Record<string, string>;
}

function replyText(reply: Reply): string {
  const head = Object.entries(reply.headers).map(([name, value]) => `${name}: ${value}`);
  return clip([`Status ${reply.status}`, ...head, "", reply.body.toString("utf8")].join("\n").trim(), ANSWER_CHARS);
}

export class SecretDesk {
  constructor(
    readonly store: SecretStore,
    private readonly reach: Reach = {},
    readonly isOwnerKnown = true,
  ) {}

  get mask(): SecretStore["mask"] {
    return this.store.mask;
  }

  usable(user: SecretUser): SecretView[] {
    return this.store.problem || !this.isOwnerKnown ? [] : this.store.list().filter((secret) => mayUse(secret, user));
  }

  forJobsOf(project: string | undefined, byToken: boolean): NamedSecret[] {
    return project === undefined ? [] : this.usable({ ids: [], project, hasProject: true, byToken }).map((secret) => ({ name: secret.name, use: describe(secret) }));
  }

  private open(name: string, user: SecretUser): OpenSecret | null {
    const secret = this.isOwnerKnown ? this.store.open(name) : null;
    return secret && mayUse(secret, user) ? secret : null;
  }

  private async approved(secret: OpenSecret, who: () => SecretUser, ctx: ToolContext, command: string, reason: string): Promise<string | null> {
    if (!ctx.approve) return "Using a secret needs the owner's approval, and nobody can give it here. Nothing was sent.";
    const mustAsk = !isNamedForJob(secret, who());
    if (mustAsk && !(await ctx.approve({ command: this.mask.hide(command), reason: this.mask.hide(reason), tier: OWNER_ONLY_TIER, secret: secret.name }))) return NOT_APPROVED;
    return this.open(secret.name, who()) === secret && !ctx.signal?.aborted ? null : CHANGED;
  }

  private async send(secret: OpenSecret, outgoing: Outgoing, who: () => SecretUser, onUse: SecretUse, ctx: ToolContext): Promise<Reply> {
    const target = `${outgoing.method} ${shown(outgoing.url.href, ADDRESS_SHOWN_CHARS)}`;
    const headers = Object.entries(outgoing.headers).map(([name, value]) => `${name}: ${shown(value, BODY_SHOWN_CHARS)}`);
    const parts = [
      `Adds the stored secret "${secret.name}" in the header ${headerParts(secret.header).name} and sends it to ${outgoing.url.host}. The agent does not see it.`,
      ...(headers.length ? [`Other headers: ${headers.join("; ")}.`] : []),
      ...(outgoing.body.length ? [`Body: ${shown(outgoing.body.toString("utf8"), BODY_SHOWN_CHARS)}`] : []),
    ];
    const refused = await this.approved(secret, who, ctx, `use secret ${secret.name}: ${target}`, parts.join(" "));
    if (refused) throw new RequestRefused(refused);
    onUse(secret.name, this.mask.hide(target));
    return sendWithSecret(secret, outgoing, this.mask.hide, this.reach, ctx.signal);
  }

  private async runWithEnv(secret: OpenSecret, command: string, words: string[], why: string | null, who: () => SecretUser, onUse: SecretUse, ctx: ToolContext): Promise<ToolResult> {
    const program = ctx.container ? undefined : findOnPath(words[0]!);
    if (program === null) return { ...fail(`"${words[0]}" is not installed on this machine.`), ran: false };
    if (program !== undefined && [program, realpathSync(program)].some((path) => isInside(realpathSync(ctx.root), path))) return { ...fail(`"${words[0]}" lies in the job's own folder, so it does not get the secret.`), ran: false };
    const where = program === undefined ? "in the job's container" : `from ${shown(program, ADDRESS_SHOWN_CHARS)}`;
    const reason = `Hands the stored secret "${secret.name}" to ${words[0]} ${where}, in its environment as ${secret.env}. It can read the job's folder and change nothing${ctx.jail ? ", and has no network" : ", and has the network"}.${why ? ` ${why}` : ""}`;
    const refused = await this.approved(secret, who, ctx, `use secret ${secret.name}: ${shown(command, ADDRESS_SHOWN_CHARS)}`, reason);
    if (refused) return { ...fail(refused), ran: false };
    onUse(secret.name, this.mask.hide(shown(command, ADDRESS_SHOWN_CHARS)));
    return runProgram(words, { ...ctx, hide: this.mask.hide }, { env: { [secret.env!]: secret.value }, ...(program === undefined ? {} : { program }), isReadOnly: true, hasNetwork: !ctx.jail });
  }

  private async runWithProxy(secret: OpenSecret, words: string[], who: () => SecretUser, onUse: SecretUse, ctx: ToolContext): Promise<ToolResult> {
    const socket = await openSecretSocket(this.store.folder, async (given) => {
      const now = this.open(secret.name, who());
      if (now !== secret) throw new RequestRefused(CHANGED);
      return this.send(secret, checkOutgoing(secret, given), who, onUse, ctx);
    });
    try {
      return await runProgram(words, { ...ctx, hide: this.mask.hide }, { env: {}, socket: { folder: socket.folder, name: socket.name, env: PROXY_ENV }, isReadOnly: false, hasNetwork: false, timeoutMs: Math.max(ctx.commandTimeoutMs, PROXIED_COMMAND_TIMEOUT_MS) });
    } finally {
      socket.close();
    }
  }

  private async runCommand(args: Record<string, unknown>, who: () => SecretUser, onUse: SecretUse, ctx: ToolContext): Promise<ToolResult> {
    const secret = this.open(str(args, "secret"), who());
    if (!secret) return { ...fail(NOT_YOURS), ran: false };
    const command = str(args, "command");
    const { words, tier, reason } = classifyCommand(command, ctx.policy);
    if (secret.programs.includes(words[0]!)) return this.runWithEnv(secret, command, words, reason, who, onUse, ctx);
    if (!secret.hosts.length) return { ...fail(`The owner allows this secret for ${secret.programs.join(", ")} only.`), ran: false };
    if (reason !== null && !(await ctx.approve?.({ command, reason, tier }))) return { ...fail(`The owner did not approve "${command}".`), ran: false };
    return this.runWithProxy(secret, words, who, onUse, ctx);
  }

  private async request(args: Record<string, unknown>, who: () => SecretUser, onUse: SecretUse, ctx: ToolContext): Promise<ToolResult> {
    const secret = this.open(str(args, "secret"), who());
    if (!secret) return fail(NOT_YOURS);
    const method = str(args, "method", false);
    const outgoing = checkOutgoing(secret, { url: str(args, "url"), headers: headersFrom(args.headers), body: Buffer.from(str(args, "body", false)), ...(method ? { method } : {}) });
    const reply = await this.send(secret, outgoing, who, onUse, ctx);
    return { ok: reply.status < HTTP_ERROR, output: replyText(reply) };
  }

  tools(who: () => SecretUser, onUse: SecretUse): Tool[] {
    const usable = this.usable(who());
    if (!usable.length) return [];
    const guarded = (act: () => Promise<ToolResult>): Promise<ToolResult> => act().catch((e: unknown) => fail(this.mask.hide(errorText(e))));
    const names = usable.map(describe).join("; ");
    const secretArg = { type: "string", description: "The secret's name." };
    const request: Tool = {
      spec: {
        name: "secret_request",
        description: `Send one https request with a secret the owner stored. You never see its value: it is added for you, in the header the owner chose, so do not write that header. The owner is asked each time. Redirects are not followed. You may use: ${names}.`,
        parameters: {
          type: "object",
          properties: { secret: secretArg, url: { type: "string" }, method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] }, headers: { type: "object", additionalProperties: { type: "string" }, description: "Such as accept or content-type." }, body: { type: "string" } },
          required: ["secret", "url"],
        },
      },
      run: (args, ctx) => guarded(() => this.request(args, who, onUse, ctx)),
    };
    const command: Tool = {
      spec: {
        name: "run_with_secret",
        description: `Run one program, like run_command, that needs a secret the owner stored. A program the owner listed gets it in its environment and can change no file. Any other program gets no value: it can send requests to the secret's hosts through the socket named in ${PROXY_ENV} (plain http over that socket; https and the secret are added outside), and the owner is asked for each one. You may use: ${names}.`,
        parameters: { type: "object", properties: { secret: secretArg, command: { type: "string" } }, required: ["secret", "command"] },
      },
      run: (args, ctx) => guarded(() => this.runCommand(args, who, onUse, ctx)),
    };
    return [...(usable.some((secret) => secret.hosts.length) ? [request] : []), command];
  }
}
