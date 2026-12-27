import type { ConnectorRegistry } from "./connectors.js";
import { EvalStorageError, MAX_EVAL_TIMEOUT_MS, type EvalOptions, type EvalRunner } from "./evals.js";
import { mkdirSync } from "node:fs";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, deleteCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { parseJobBrowser } from "./job-browser-policy.js";
import { previewPolicy } from "./previews.js";
import { mountPairing } from "./pairing-routes.js";
import type { PairingCodes } from "./pairing.js";
import { DEVICE_COOKIE, removableName, SESSION_COOKIE, SESSION_SECONDS, TokenNameError, TokenSaveError, type Auth, type Principal } from "./auth.js";
import { addAllowedHost, AllowedHostError, HOST_NAME, SKILLS, type Config, type Skill } from "./config.js";
import { EFFORTS, type Model, type Registry } from "./registry.js";
import { dropDir, listDrop, MAX_FILE_BYTES, saveDrop } from "./dropbox.js";
import type { Assistant } from "./assistant.js";
import { DiscordError } from "./discord.js";
import { ABOUT_OWNER_MAX, decideSkill, KnowledgeError, listPending, listSkills, MEMORY_MAX, readMemory, readSkill, removeSkill, writeMemory, writeSkill } from "./knowledge.js";
import { VERSION } from "./updates.js";
import { readYou, writeYou, YOU_LIMITS } from "./you.js";
import { LOGO_PATH, Look, pageWithLook } from "./look.js";
import { lookInFolder } from "./folders.js";
import { mountLook } from "./look-routes.js";
import { profileOf } from "./profiles.js";
import type { ThinkingSeen } from "./thinking.js";
import { defaultStoreDir, decideStoreEntry, installStoreEntry, listStore, readStoreEntry, runStoreCheck } from "./skill-store.js";
import { ScheduleError } from "./schedules.js";
import { BROWSER_VIEW, BrowserError, type Browser, type OwnerInput } from "./browser.js";
import { jailAvailable, jailName } from "./jail.js";
import { TelegramError } from "./telegram.js";
import { ChatStateError, type ChatEvent, type ChatService, type Mode } from "./chat-service.js";
import { APPLY_MODES, type ApplyMode } from "./sandbox.js";
import { COMMENT_HASH, REVIEW_COMMENT_ID, type ChosenComment } from "./github.js";
import { TIER_LEVELS, type TierLevel } from "./safety.js";
import { WebPolicyError } from "./web-policy.js";
import { PRIORITIES, type Priority } from "./queue.js";
import { TaskStateError, UNSETTLED, uploadsOf, type Task, type TaskEvent, type TaskOptions, type TaskStore } from "./tasks.js";
import { withPdfText } from "./pdf-text.js";
import { base64Length, checkUploads, hasImages, MAX_TASK_UPLOAD_BYTES, readUploadFiles, UploadError, wellFormed, type CheckedUpload, type Upload } from "./uploads.js";
import { MAX_ENDPOINT_CHARS, PushInputError } from "./push-crypto.js";
import { PushService, pushNotice } from "./push.js";
import { namesSubscription, subscriptionId } from "./subscriptions.js";
import { readTaskBudget } from "./budgets.js";
import { secondLookOn, setSecondLook } from "./second-look.js";
import { DATA_LEVELS, isDataLevel, readProviderRule, type ProviderRule } from "./data-policy.js";
import { OWNER_NAME } from "./guard.js";
import { DEFAULT_APPROVALS, ownsItem, ProjectError, projectView, type ApprovalAction, type ItemOwner, type ProjectStore } from "./projects.js";
import type { DoctorCheck } from "./ops-doctor.js";
import type { WebhookReceiver } from "./webhook.js";

const DATA_LEVEL_PROBLEM = `data must be ${DATA_LEVELS.map((l) => `"${l}"`).join(", ")}`;
const PROJECT_STATUS = { invalid: 400, not_found: 404, conflict: 409 } as const;
const TASK_ACTIONS_WITHOUT_GRANT = ["stop", "cancel", "reject"];
const CHAT_ACTIONS_WITHOUT_GRANT = ["stop"];
const UNATTENDED_ACTIONS_FOR_TOKENS = ["stop"];
const ACTIONS_ON_OTHERS_CHATS = ["stop"];
const ACTION_SEGMENT = 4;
const RULE_WORDS: Record<ApprovalAction, string> = {
  apply: "apply or approve the work of a job in this project",
  pullRequest: "push a branch and open a pull request",
  commands: "answer a question about a command in this project",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

/** The built web UI, if present (apps/web/dist). */
function webDist(): string | null {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const dir = resolve(here, "../../../apps/web/dist");
  return existsSync(join(dir, "index.html")) ? dir : null;
}

const MAX_NOTE_CHARS = 20_000;
const EVAL_OPTION_KEYS = ["models", "all", "max", "skill", "timeoutMs", "dryRun"];
const MANIFEST_COLOUR = "#09090a";
const MANIFEST_PNG_SIZES = [192, 512];
const MAX_BODY_BYTES = 256 * 1024;
const MAX_BODY_WITH_FILES_BYTES = MAX_BODY_BYTES + base64Length(MAX_TASK_UPLOAD_BYTES);
const BODY_TOO_LARGE = "request body is too large";
const DOWNLOAD_POLICY = "default-src 'none'; sandbox";
const NOT_PRINTABLE_ASCII = /[^\x20-\x7e]|["\\]/g;

function attachmentHeader(name: string): string {
  return `attachment; filename="${name.replace(NOT_PRINTABLE_ASCII, "_")}"; filename*=UTF-8''${encodeURIComponent(wellFormed(name))}`;
}

function downloadType(upload: Upload): string {
  return upload.kind === "image" ? upload.type : "text/plain; charset=utf-8";
}

type JsonBody = { ok: true; body: Record<string, unknown> } | { ok: false; tooLarge: boolean };

async function readBodyWithFiles(c: Context): Promise<JsonBody> {
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: true, body: {} };
  }
  const parsed = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  if (Buffer.byteLength(raw) - fileDataLength(parsed.files) > MAX_BODY_BYTES) return { ok: false, tooLarge: true };
  return { ok: true, body: parsed };
}

function fileDataLength(files: unknown): number {
  if (!Array.isArray(files)) return 0;
  return files.reduce((sum: number, file: unknown) => {
    const data = (file as { data?: unknown } | null)?.data;
    return sum + (typeof data === "string" ? Buffer.byteLength(data) : 0);
  }, 0);
}

async function uploadsFrom(raw: unknown, task?: Task): Promise<CheckedUpload[]> {
  const files = await withPdfText(readUploadFiles(raw));
  return checkUploads(files, task ? uploadsOf(task) : []);
}

const STATUS_OF_UPLOAD_REFUSAL = { invalid: 400, too_large: 413, no_room: 507 } as const;

const uploadRefusal = (c: Context, e: UploadError) => c.json({ error: e.message }, STATUS_OF_UPLOAD_REFUSAL[e.kind]);
const STATUS_OF_KIND = { not_found: 404, conflict: 409, unavailable: 503, upstream: 502 } as const;
const PR_TITLE_MAX = 256;
const PR_BODY_MAX = 60_000;
const BRANCH_MAX = 200;
const REVIEW_COMMENTS_MAX = 300;

function pullRequestProblem(body: Record<string, unknown>): string | null {
  if (body.title !== undefined && (typeof body.title !== "string" || !body.title.trim() || body.title.length > PR_TITLE_MAX)) return `title must be text of up to ${PR_TITLE_MAX} characters`;
  if (body.body !== undefined && (typeof body.body !== "string" || body.body.length > PR_BODY_MAX)) return `body must be text of up to ${PR_BODY_MAX} characters`;
  if (body.base !== undefined && (typeof body.base !== "string" || !body.base.trim() || body.base.length > BRANCH_MAX)) return "base must be a branch name";
  if (body.draft !== undefined && typeof body.draft !== "boolean") return "draft must be true or false";
  return null;
}

async function taskCall<T>(c: Context, action: () => Promise<T>) {
  try {
    return c.json(await action());
  } catch (e) {
    if (!(e instanceof TaskStateError)) throw e;
    return c.json({ error: e.message, ...e.details }, STATUS_OF_KIND[e.kind]);
  }
}
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];
const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const FORWARDING_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "via", "x-real-ip", "cf-connecting-ip", "true-client-ip"];
const FORWARDED_WITH_AUTH_OFF =
  'refused: this request came through a proxy or tunnel (it carries a forwarding header such as X-Forwarded-For, Forwarded or CF-Connecting-IP), and with server.auth "off" nobody is asked for a token. Set server.auth "token" to reach Annex through a proxy or tunnel';
const PUBLIC_ROUTES = [
  { method: "GET", path: "/api/health" },
  { method: "POST", path: "/api/login" },
  { method: "POST", path: "/api/logout" },
  { method: "GET", path: "/api/core-proof" },
  { method: "POST", path: "/api/pair" },
];
const WEBHOOK_PATH = "/api/connectors/webhook";
const SHARED_PAGE = /^\/api\/shared\/[^/]+$/;
const PROOF_PART = /^[0-9a-f]{64}$/;
const BEARER = /^Bearer\s+(\S+)\s*$/i;
const OWNER_ONLY_MESSAGE = "only the owner token can manage tokens";

export type Env = { Variables: { principal: Principal } };

export type RouteMount = (app: Hono<Env>) => void;

export interface AppExtras {
  mounts?: RouteMount[];
  push?: PushService;
  webhook?: WebhookReceiver;
  pairing?: PairingCodes;
  /** The agent's own name, picture and logo. */
  look?: Look;
  thinking?: ThinkingSeen;
  doctorChecks?: () => Promise<DoctorCheck[]>;
}

function bearerToken(header: string | undefined): string | null {
  return header === undefined ? null : (BEARER.exec(header)?.[1] ?? null);
}

function isHttps(c: Context): boolean {
  return new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
}

function isForwarded(c: Context): boolean {
  return FORWARDING_HEADERS.some((name) => c.req.header(name) !== undefined);
}

function isDirectFromThisMachine(c: Context): boolean {
  const from = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return from !== undefined && LOOPBACK_ADDRESSES.includes(from) && !isForwarded(c);
}

/** Where the connection itself arrived. The Host header will not do: whoever asks writes it. */
function arrivedAt(c: Context): { address: string; port: number } | null {
  const socket = (c.env as { incoming?: { socket?: { localAddress?: string; localPort?: number } } } | undefined)?.incoming?.socket;
  if (!socket?.localAddress || !socket.localPort) return null;
  return { address: socket.localAddress.replace(/^::ffff:(?=\d+\.)/i, ""), port: socket.localPort };
}

function parsedHost(value: string): { host: string; hostname: string } | null {
  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    return { host: url.host.toLowerCase(), hostname: url.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function isListed(entry: { host: string; hostname: string }, allowedHosts: string[]): boolean {
  return allowedHosts.includes(entry.host) || allowedHosts.includes(entry.hostname);
}

function isKnownHost(host: string, allowedHosts: string[]): boolean {
  const parsed = parsedHost(host);
  return parsed !== null && (LOOPBACK_HOSTNAMES.includes(parsed.hostname) || isListed(parsed, allowedHosts));
}

function isOwnOrigin(origin: string | undefined, requestHost: string, allowedHosts: string[]): boolean {
  if (origin === undefined) return true;
  const parsed = parsedHost(origin);
  if (parsed === null || !origin.includes("://")) return false;
  return parsed.host === requestHost.toLowerCase() || isListed(parsed, allowedHosts);
}

const BROWSER_TIERS: (TierLevel | undefined)[] = [undefined, "commands", "ask"];

function browserMisfit(options: TaskOptions, wanted: Model | undefined): string | null {
  if (options.skill !== "code") return 'only a coding job can have a browser: give skill "code" with it';
  if (!BROWSER_TIERS.includes(options.tier)) return `a ${options.tier} job cannot have a browser: use the tier "commands" or "ask"`;
  return wanted && subscriptionId(wanted.id) ? `${wanted.id} runs its own tools, so it cannot use the browser: choose another model` : null;
}

function assistantChecks({ home, scheduler, telegram, discord }: Assistant & { home: string }): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const add = (name: string, ok: boolean | null, detail: string) => checks.push({ name, ok, detail });
  const mem = readMemory(home).length;
  add("Memory", mem < MEMORY_MAX * 0.9, `${mem} of ${MEMORY_MAX} characters used`);
  const pending = listPending(home);
  add("Skills", true, `${listSkills(home).length} in use${pending.length ? `, ${pending.length} waiting for your approval` : ""}`);
  const jobs = scheduler.list();
  const failing = jobs.filter((j) => j.lastError);
  add("Jobs", failing.length === 0, `${jobs.length} set up${failing.length ? `; last run failed: ${failing.map((j) => j.name).join(", ")}` : ""}`);
  const tg = telegram.status();
  add("Telegram", tg.error ? false : null, tg.configured ? (tg.error ?? `@${tg.bot ?? "bot"}, ${tg.allowed.length} paired`) : "Not set up (optional).");
  const dc = discord.status();
  add("Discord", dc.error ? false : null, dc.configured ? (dc.error ?? "Set up") : "Not set up (optional).");
  return checks;
}

export function createApp(config: Config, registry: Registry, tasks: TaskStore, auth?: Auth, chats?: ChatService, assistant?: Assistant & { home: string }, storeDir?: string, home?: string, configPath: string | null = null, connectors?: ConnectorRegistry, evals?: EvalRunner, projects?: ProjectStore, extras: AppExtras = {}): Hono<Env> {
  if (config.server.auth === "token" && !auth) throw new Error("createApp needs an Auth when server.auth is \"token\"");
  const app = new Hono<Env>();
  const tokenAuth = config.server.auth === "token" ? auth : undefined;

  const allowedHosts = tokenAuth ? config.server.allowedHosts : [];
  const unknownHostHelp = tokenAuth
    ? "add it to server.allowedHosts in config.yaml"
    : 'with server.auth "off" only localhost, 127.0.0.1 and [::1] are accepted; a tunnel or reverse proxy needs server.auth "token"';

  app.use("/api/*", async (c, next) => {
    const requestHost = c.req.header("host") ?? new URL(c.req.url).host;
    if (!isKnownHost(requestHost, allowedHosts)) {
      return c.json({ error: `unknown host ${requestHost}: ${unknownHostHelp}` }, 403);
    }
    if (!tokenAuth && isForwarded(c)) return c.json({ error: FORWARDED_WITH_AUTH_OFF }, 403);
    if (SAFE_METHODS.includes(c.req.method)) return next();
    if (!isOwnOrigin(c.req.header("origin"), requestHost, allowedHosts)) {
      return c.json({ error: "cross-origin request refused" }, 403);
    }
    return next();
  });

  const unauthorized = (c: Context, message: string) => {
    c.header("www-authenticate", "Bearer");
    return c.json({ error: message }, 401);
  };

  app.use("/api/*", async (c, next) => {
    if (!tokenAuth) {
      c.set("principal", { kind: "owner" });
      return next();
    }
    if (PUBLIC_ROUTES.some((r) => r.method === c.req.method && r.path === c.req.path)) return next();
    // A webhook proves itself with the secret in its address, which the route checks.
    if (c.req.method === "POST" && c.req.path.startsWith("/api/hooks/")) return next();
    // So does a preview: its id is unguessable, and its pages run sandboxed with no cookies.
    if (c.req.method === "GET" && c.req.path.startsWith("/api/previews/")) return next();
    if (extras.webhook && c.req.method === "POST" && c.req.path === WEBHOOK_PATH) return next();
    if (c.req.method === "GET" && SHARED_PAGE.test(c.req.path)) return next();
    const header = c.req.header("authorization");
    const presented = bearerToken(header);
    if (header !== undefined && presented === null) return unauthorized(c, "authorization must be: Bearer <token>");
    const principal =
      presented !== null ? tokenAuth.authenticate(presented) : (tokenAuth.sessionPrincipal(getCookie(c, SESSION_COOKIE)) ?? tokenAuth.devicePrincipal(getCookie(c, DEVICE_COOKIE)));
    if (!principal) {
      return unauthorized(c, presented === null && header === undefined ? "missing token: send Authorization: Bearer <token>" : "invalid token");
    }
    c.set("principal", principal);
    return next();
  });

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: BODY_TOO_LARGE }, 413),
  });

  const limitBodyWithFiles = bodyLimit({
    maxSize: MAX_BODY_WITH_FILES_BYTES,
    onError: (c) => c.json({ error: BODY_TOO_LARGE }, 413),
  });

  const whoOf = (c: Context<Env>) => {
    const principal = c.get("principal");
    return principal.kind === "named" ? `token ${principal.name}` : "owner";
  };

  const heldByOwner = (c: Context<Env>) => c.get("principal").kind === "owner";
  const nameOf = (c: Context<Env>) => {
    const principal = c.get("principal");
    return principal.kind === "named" ? principal.name : OWNER_NAME;
  };
  const ownerTokenOnly = (c: Context<Env>, what: string) => c.json({ error: `only the owner token can ${what}; a named token cannot` }, 403);

  const tokenStampOf = (principal: Principal): string | undefined => tokenAuth?.itemStamp(principal);
  const seesItem = (principal: Principal, project: string | undefined, owner: ItemOwner): boolean =>
    projects ? projects.visible(principal, project, owner, tokenStampOf(principal)) : project === undefined || principal.kind === "owner";
  const creatorOf = (task: Task): ItemOwner =>
    task.createdBy?.kind === "named" ? { by: task.createdBy.name, ...(task.createdByToken === undefined ? {} : { byToken: task.createdByToken }) } : { by: OWNER_NAME };
  const seesTask = (principal: Principal, task: Task): boolean => seesItem(principal, task.options?.project, creatorOf(task));
  const actsWithoutGrant = (c: Context<Env>, project: string | undefined, allowed: string[]): boolean => {
    if (SAFE_METHODS.includes(c.req.method) || project === undefined) return false;
    const action = c.req.path.split("/")[ACTION_SEGMENT];
    if (action === undefined || allowed.includes(action)) return false;
    const principal = c.get("principal");
    return projects ? !projects.mayAct(principal, project) : principal.kind !== "owner";
  };
  const drivesUnattended = (c: Context<Env>): boolean => {
    if (SAFE_METHODS.includes(c.req.method) || c.get("principal").kind === "owner") return false;
    return !UNATTENDED_ACTIONS_FOR_TOKENS.includes(c.req.path.split("/")[ACTION_SEGMENT] ?? "");
  };
  const noLongerGranted = (c: Context<Env>, project: string) => c.json({ error: `this token no longer has project "${project}": it can still read what it made there, but not act on it` }, 403);
  const mayDo = (c: Context<Env>, project: string | undefined, action: ApprovalAction): boolean => {
    const principal = c.get("principal");
    if (projects) return projects.mayDo(principal, project, action);
    return principal.kind === "owner" || (project === undefined && DEFAULT_APPROVALS[action] === "granted");
  };
  const taskProject = (c: Context<Env>): string | undefined => tasks.get(c.req.param("id")!)?.options?.project;
  const chatScope = (c: Context<Env>) => chats?.scope(c.req.param("id")!) ?? null;
  const usableProject = (c: Context<Env>, raw: unknown): { id: string } | { error: string } => {
    if (!projects) return { error: "projects are not available on this server" };
    if (typeof raw !== "string" || !raw) return { error: "project must be a project id" };
    if (!projects.granted(c.get("principal"), raw)) return { error: `no project called "${raw}" that this token may use` };
    return { id: raw };
  };
  const projectCall = async (c: Context<Env>, action: () => unknown | Promise<unknown>, status = 200) => {
    try {
      return c.json((await action()) as object, status as 200);
    } catch (e) {
      if (e instanceof ProjectError) return c.json({ error: e.message }, PROJECT_STATUS[e.kind]);
      if (e instanceof KnowledgeError) return c.json({ error: e.message }, 400);
      throw e;
    }
  };

  const push = extras.push ?? new PushService(join(config.dataDir, "push"));
  const pushSubject = `https://${config.server.allowedHosts[0] ?? "localhost"}`;
  tasks.on("event", (taskId: string, event: TaskEvent) => {
    if (!pushNotice(event)) return;
    push.notify(taskId, event, pushSubject).then(
      ({ sent, failed }) => {
        if (failed) console.warn(`Web Push: ${failed} of ${sent + failed} notifications were not delivered`);
      },
      (e) => console.warn(`Web Push unavailable: ${e instanceof Error ? e.message : String(e)}`),
    );
  });
  const pushRoute = (handler: (c: Context<Env>) => object | Promise<object>) => async (c: Context<Env>) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "manage push notifications");
    c.header("cache-control", "no-store");
    try {
      return c.json(await handler(c));
    } catch (e) {
      if (!(e instanceof PushInputError)) throw e;
      return c.json({ error: e.message }, 400);
    }
  };

  const transition = (action: (id: string, by: string) => unknown) => (c: Context<Env>) => {
    try {
      return c.json(action(c.req.param("id")!, whoOf(c)));
    } catch (e) {
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message }, STATUS_OF_KIND[e.kind]);
    }
  };

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/core-proof", (c) => {
    if (!tokenAuth) return c.json({ error: 'token auth is off (server.auth is "off"), there is nothing to prove' }, 409);
    const nonce = c.req.query("nonce") ?? "";
    const claim = c.req.query("claim") ?? "";
    if (!PROOF_PART.test(nonce) || !PROOF_PART.test(claim)) return c.json({ error: "nonce and claim must be 64 hex digits each" }, 400);
    const at = arrivedAt(c);
    const proof = at && tokenAuth.prove(nonce, claim, at.address, at.port);
    return proof ? c.json({ proof }) : c.json({ error: "not found" }, 404);
  });

  app.post("/api/login", limitBody, async (c) => {
    if (!tokenAuth) return c.json({ error: 'token auth is off (server.auth is "off"), there is nothing to log in to' }, 409);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const presented = typeof body?.token === "string" ? body.token.trim() : "";
    const principal = presented ? tokenAuth.authenticate(presented) : null;
    if (!principal) return unauthorized(c, "invalid token");
    setCookie(c, SESSION_COOKIE, tokenAuth.createSession(principal), {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: SESSION_SECONDS,
      secure: isHttps(c),
    });
    return c.json({ ok: true });
  });

  app.post("/api/logout", (c) => {
    tokenAuth?.endSession(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    // Signing out a paired phone also unpairs it, so its cookie is worth nothing afterwards.
    const phone = tokenAuth?.devicePrincipal(getCookie(c, DEVICE_COOKIE));
    deleteCookie(c, DEVICE_COOKIE, { path: "/" });
    if (phone) tokenAuth!.revokeToken(removableName(phone)!);
    return c.json({ ok: true });
  });

  const ownerRoutes = (handler: (c: Context<Env>, manager: Auth) => Response | Promise<Response>) => (c: Context<Env>) => {
    if (!tokenAuth) return c.json({ error: 'token auth is off (server.auth is "off"), there are no tokens' }, 409);
    const principal = c.get("principal");
    if (principal.kind !== "owner") return c.json({ error: OWNER_ONLY_MESSAGE }, 403);
    if (principal.device !== undefined) return c.json({ error: "A paired phone can't change who has access. Use your computer." }, 403);
    return handler(c, tokenAuth);
  };

  app.post("/api/server/allowed-hosts", limitBody, ownerRoutes(async (c) => {
    const requestHost = parsedHost(c.req.header("host") ?? new URL(c.req.url).host);
    const fromThisMachine = isDirectFromThisMachine(c) && requestHost !== null && LOOPBACK_HOSTNAMES.includes(requestHost.hostname);
    if (!fromThisMachine) return c.json({ error: "server.allowedHosts can only be changed from this machine, at a loopback address, not through a proxy or tunnel" }, 403);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { host?: unknown };
    const host = typeof body.host === "string" ? body.host.trim().toLowerCase() : "";
    if (!HOST_NAME.test(host)) return c.json({ error: "host must be a full host name, such as annex.example.com" }, 400);
    if (configPath === null) return c.json({ error: "The core started with no config file, so there is nowhere to write server.allowedHosts. Make a config.yaml with server.allowedHosts listing the name, and restart the core." }, 409);
    try {
      const change = addAllowedHost(configPath, host);
      if (!config.server.allowedHosts.includes(host)) config.server.allowedHosts.push(host);
      return c.json(change);
    } catch (e) {
      if (!(e instanceof AllowedHostError)) throw e;
      return c.json({ error: e.message }, e.kind === "invalid" ? 400 : 409);
    }
  }));

  app.get("/api/tokens", ownerRoutes((c, manager) => c.json({ ownerTokenFile: manager.ownerTokenPath, tokens: manager.listTokens(), devices: manager.listDevices() })));

  app.post("/api/tokens", limitBody, ownerRoutes(async (c, manager) => {
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ error: "name is required" }, 400);
    try {
      return c.json(manager.createToken(name), 201);
    } catch (e) {
      if (e instanceof TokenSaveError) return c.json({ error: e.message }, 500);
      if (!(e instanceof TokenNameError)) throw e;
      return c.json({ error: e.message }, e.kind === "taken" ? 409 : 400);
    }
  }));

  app.delete("/api/tokens/:name", ownerRoutes((c, manager) => {
    const name = c.req.param("name")!;
    try {
      if (!manager.revokeToken(name)) return c.json({ error: "not found" }, 404);
      projects?.dropToken(name);
      return c.json({ revoked: name });
    } catch (e) {
      if (!(e instanceof TokenSaveError)) throw e;
      return c.json({ error: e.message }, 500);
    }
  }));

  const { webhook } = extras;
  if (webhook) {
    app.post(WEBHOOK_PATH, limitBody, async (c) => {
      const body = await c.req.text();
      const reply = webhook.accept({ id: c.req.header("webhook-id"), timestamp: c.req.header("webhook-timestamp"), signature: c.req.header("webhook-signature"), body });
      return c.json(reply.body, reply.status);
    });
  }

  mountPairing(app, { auth: tokenAuth, server: config.server, isHttps, tokenEnded: (name) => projects?.dropToken(name), ...(extras.pairing ? { codes: extras.pairing } : {}) });

  const look = extras.look ?? new Look(join(config.dataDir, "look"), config.brand.name);
  mountLook(app, look);

  app.get("/api/info", (c) =>
    c.json({ ...look.view(), version: VERSION, auth: config.server.auth, chat: chats !== undefined, providers: registry.providers(), slots: registry.slots(), ...(connectors ? { connectors: connectors.status() } : {}) }),
  );

  app.use("/api/evals/*", async (c, next) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "manage evals");
    if (!evals) return c.json({ error: "Evals are unavailable" }, 503);
    return next();
  });

  app.get("/api/evals", (c) => c.json({ runs: evals!.store.runs() }));
  app.get("/api/evals/results", (c) => c.json({ runs: evals!.store.runs().filter((run) => run.status !== "running") }));
  app.post("/api/evals", limitBody, async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Expected an eval options object" }, 400);
    if (Object.keys(body).some((key) => !EVAL_OPTION_KEYS.includes(key))) return c.json({ error: "Unknown eval option" }, 400);
    if (body.models !== undefined && (!Array.isArray(body.models) || !body.models.length || body.models.some((id) => typeof id !== "string" || !id.trim()))) return c.json({ error: "models must be a non-empty list of online model ids" }, 400);
    if (body.all !== undefined && typeof body.all !== "boolean") return c.json({ error: "all must be true or false" }, 400);
    if (body.max !== undefined && (typeof body.max !== "number" || !Number.isInteger(body.max) || body.max < 1)) return c.json({ error: "max must be a whole number of at least 1" }, 400);
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") return c.json({ error: "dryRun must be true or false" }, 400);
    if (body.skill !== undefined && !SKILLS.includes(body.skill as Skill)) return c.json({ error: "Unknown eval skill" }, 400);
    if (body.timeoutMs !== undefined && (typeof body.timeoutMs !== "number" || !Number.isInteger(body.timeoutMs) || body.timeoutMs < 1 || body.timeoutMs > MAX_EVAL_TIMEOUT_MS)) return c.json({ error: `timeoutMs must be 1 to ${MAX_EVAL_TIMEOUT_MS}` }, 400);
    const { dryRun, ...selection } = body;
    const options = { ...selection, createdBy: whoOf(c) } as EvalOptions;
    try {
      if (dryRun === true) return c.json(evals!.plan(options));
      return c.json(evals!.start(options), 202);
    } catch (e) {
      const message = (e as Error).message;
      if (e instanceof EvalStorageError) return c.json({ error: message }, 500);
      return c.json({ error: message }, message.includes("already running") ? 409 : 400);
    }
  });
  app.get("/api/evals/:id", (c) => {
    const run = evals!.get(c.req.param("id"));
    return run ? c.json(run) : c.json({ error: "Eval run not found" }, 404);
  });
  app.post("/api/evals/:id/stop", (c) => {
    const run = evals!.stop(c.req.param("id"));
    return run ? c.json(run) : c.json({ error: "Eval run not found" }, 404);
  });

  app.use("/api/projects", async (c, next) => (projects ? next() : c.json({ error: "projects are not available on this server" }, 503)));
  app.use("/api/projects/*", async (c, next) => (projects ? next() : c.json({ error: "projects are not available on this server" }, 503)));

  app.get("/api/projects", (c) => {
    if (heldByOwner(c)) return c.json({ projects: projects!.list() });
    return c.json({ projects: projects!.visibleProjects(c.get("principal")).map(projectView) });
  });

  app.post("/api/projects", limitBody, async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "make projects");
    const body = await c.req.json().catch(() => null);
    return projectCall(c, () => projects!.create(body, OWNER_NAME), 201);
  });

  app.get("/api/projects/:id", (c) => {
    const id = c.req.param("id");
    if (!projects!.granted(c.get("principal"), id)) return c.json({ error: "not found" }, 404);
    const project = projects!.require(id);
    if (!heldByOwner(c)) return c.json(projectView(project));
    c.header("cache-control", "no-store");
    return c.json({ ...project, memory: projects!.memoryHome(id), usage: tasks.guard.usageOfProject(id) });
  });

  app.patch("/api/projects/:id", limitBody, async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "change projects");
    const body = await c.req.json().catch(() => null);
    return projectCall(c, () => projects!.update(c.req.param("id"), body));
  });

  app.delete("/api/projects/:id", async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "remove projects");
    const id = c.req.param("id");
    return projectCall(c, () => {
      projects!.require(id);
      const unsettled = tasks.list().filter((t) => t.options?.project === id && UNSETTLED.includes(t.status)).length;
      const inChats = chats ? chats.list().filter((chat) => chat.project === id).length : 0;
      const inJobs = assistant ? assistant.scheduler.list().filter((s) => s.project === id).length : 0;
      const holds = [unsettled ? `${unsettled} unfinished task(s)` : "", inChats ? `${inChats} chat(s)` : "", inJobs ? `${inJobs} scheduled job(s)` : ""].filter(Boolean);
      if (holds.length) throw new ProjectError(`Project "${id}" still has ${holds.join(", ")}; finish or delete them first`, "conflict");
      projects!.remove(id);
      return { removed: id, memory: projects!.memoryHome(id) };
    });
  });

  app.post("/api/projects/:id/tokens", limitBody, async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "grant projects to tokens");
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ error: "name is required" }, 400);
    return projectCall(c, () => projects!.grant(c.req.param("id"), name));
  });

  app.delete("/api/projects/:id/tokens/:name", (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "change project grants");
    return projectCall(c, () => projects!.revoke(c.req.param("id"), c.req.param("name")));
  });

  app.get("/api/projects/:id/memory", (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "read project memory");
    return projectCall(c, () => ({ text: readMemory(projects!.memoryHome(projects!.require(c.req.param("id")).id)) }));
  });

  app.put("/api/projects/:id/memory", limitBody, async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "change project memory");
    const body = (await c.req.json().catch(() => null)) as { text?: unknown } | null;
    return projectCall(c, () => {
      writeMemory(projects!.memoryHome(projects!.require(c.req.param("id")).id), typeof body?.text === "string" ? body.text : "");
      return { ok: true };
    });
  });

  /** Each model with how much of a chat it is given at once, and whether it has been seen to think. */
  const modelViews = () =>
    registry.list().map((m) => {
      const thinks = extras.thinking?.of(m.id);
      return { ...m, contextTokens: profileOf(registry.provider(m.provider), m.name).contextTokens, ...(thinks === undefined ? {} : { thinks }) };
    });

  app.get("/api/models", (c) => c.json({ models: modelViews(), slots: registry.slots() }));

  app.get("/api/budgets", (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "see budgets and everyone's spend");
    c.header("cache-control", "no-store");
    return c.json({ settings: config.budgets, status: tasks.guard.status() });
  });

  app.get("/api/usage", (c) => {
    c.header("cache-control", "no-store");
    if (!heldByOwner(c)) return c.json(tasks.guard.usageOf(nameOf(c)));
    const { overall, providers, tokens, ledgerProblem } = tasks.guard.status();
    return c.json({ ...overall, owner: tasks.guard.usageOf(OWNER_NAME), providers, tokens, ledgerProblem });
  });

  app.post("/api/models/refresh", async (c) => {
    await registry.refresh();
    return c.json({ models: modelViews(), slots: registry.slots(), providers: registry.providers() });
  });

  const hiddenTask = (c: Context<Env>): boolean => {
    const task = tasks.get(c.req.param("id")!);
    return task !== undefined && !seesTask(c.get("principal"), task);
  };
  app.use("/api/tasks/:id", async (c, next) => (hiddenTask(c) ? c.json({ error: "not found" }, 404) : next()));
  app.use("/api/tasks/:id/*", async (c, next) => {
    if (hiddenTask(c)) return c.json({ error: "not found" }, 404);
    const project = taskProject(c);
    return actsWithoutGrant(c, project, TASK_ACTIONS_WITHOUT_GRANT) ? noLongerGranted(c, project!) : next();
  });

  app.get("/api/tasks", (c) => {
    const project = c.req.query("project");
    return c.json({
      tasks: tasks
        .list()
        .filter((task) => seesTask(c.get("principal"), task) && (project === undefined || task.options?.project === project))
        .map((task) => {
          const { events: _events, ...t } = tasks.withQueue(task);
          return t;
        }),
    });
  });

  app.get("/api/tasks/:id", (c) => {
    const t = tasks.get(c.req.param("id"));
    return t ? c.json(tasks.withQueue(t)) : c.json({ error: "not found" }, 404);
  });

  app.get("/api/tasks/:id/uploads/:uploadId", (c) => {
    let found;
    try {
      found = tasks.upload(c.req.param("id"), c.req.param("uploadId"));
    } catch (e) {
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message }, STATUS_OF_KIND[e.kind]);
    }
    return c.body(new Uint8Array(found.bytes), 200, {
      "content-type": downloadType(found.upload),
      "content-disposition": attachmentHeader(found.upload.name),
      "x-content-type-options": "nosniff",
      "content-security-policy": DOWNLOAD_POLICY,
      "cache-control": "private, no-store",
    });
  });

  const providerRuleFrom = (raw: unknown): ProviderRule | string | undefined => {
    try {
      return readProviderRule(raw, "providers", (name) => registry.namesProvider(name));
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  app.post("/api/tasks", limitBodyWithFiles, async (c) => {
    const read = await readBodyWithFiles(c);
    if (!read.ok) return c.json({ error: BODY_TOO_LARGE }, 413);
    const body = read.body as { prompt?: unknown; repo?: unknown; model?: unknown; skill?: unknown; interactive?: unknown; review?: unknown; container?: unknown; tier?: unknown; priority?: unknown; data?: unknown; providers?: unknown; budget?: unknown; project?: unknown; browser?: unknown; files?: unknown };
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return c.json({ error: "prompt is required" }, 400);
    if (prompt.length > 20_000) return c.json({ error: "prompt is too long" }, 413);
    let files: CheckedUpload[];
    try {
      files = await uploadsFrom(body.files);
    } catch (e) {
      if (!(e instanceof UploadError)) throw e;
      return uploadRefusal(c, e);
    }
    const options: TaskOptions = {};
    if (body.repo !== undefined) {
      if (typeof body.repo !== "string" || body.repo.length > 500) return c.json({ error: "repo must be a repository name" }, 400);
      const listed = tasks.resolveRepo(body.repo);
      if (listed === null) {
        const names = tasks.repos().map((r) => r.name).join(", ");
        return c.json({ error: names ? `"${body.repo}" is not on this server's list of repositories (${names})` : "this server has no coding repository set (tasks.workspace)" }, 400);
      }
      options.repo = listed;
    }
    if (body.model !== undefined) {
      if (typeof body.model !== "string" || body.model.length > 200) return c.json({ error: "model must be a model name" }, 400);
      const wanted = tasks.findModel(body.model);
      if (!heldByOwner(c) && (namesSubscription(body.model) || (wanted && subscriptionId(wanted.id)))) return ownerTokenOnly(c, "run a job on the owner's subscription CLI");
      if (!wanted) {
        const names = registry.list().filter((m) => m.online).map((m) => m.id).join(", ");
        return c.json({ error: `no online model called "${body.model}" (online: ${names || "none"})` }, 400);
      }
      if (hasImages(files) && !wanted.vision) return c.json({ error: `${wanted.id} cannot be sent images: it is not marked vision: true in config.yaml` }, 400);
      options.model = body.model;
    }
    if (body.skill !== undefined) {
      if (body.skill !== "code") return c.json({ error: 'skill can only be "code"' }, 400);
      options.skill = "code";
    }
    if (body.interactive !== undefined) {
      if (typeof body.interactive !== "boolean") return c.json({ error: "interactive must be true or false" }, 400);
      options.interactive = body.interactive;
    }
    if (body.review !== undefined) {
      if (typeof body.review !== "boolean") return c.json({ error: "review must be true or false" }, 400);
      options.review = body.review;
    }
    if (body.container !== undefined) {
      if (typeof body.container !== "boolean") return c.json({ error: "container must be true or false" }, 400);
      options.container = body.container;
    }
    if (body.tier !== undefined) {
      if (!TIER_LEVELS.includes(body.tier as TierLevel)) return c.json({ error: `tier must be ${TIER_LEVELS.map((t) => `"${t}"`).join(", ")}` }, 400);
      options.tier = body.tier as TierLevel;
    }
    if (body.priority !== undefined) {
      if (!PRIORITIES.includes(body.priority as Priority)) return c.json({ error: `priority must be ${PRIORITIES.map((p) => `"${p}"`).join(", ")}` }, 400);
      options.priority = body.priority as Priority;
    }
    if (body.data !== undefined) {
      if (!isDataLevel(body.data)) return c.json({ error: DATA_LEVEL_PROBLEM }, 400);
      options.data = body.data;
    }
    const rule = providerRuleFrom(body.providers);
    if (typeof rule === "string") return c.json({ error: rule }, 400);
    if (rule) options.providers = rule;
    try {
      const budget = readTaskBudget(body.budget, "budget");
      if (budget) options.budget = budget;
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
    if (body.project !== undefined) {
      const usable = usableProject(c, body.project);
      if ("error" in usable) return c.json({ error: usable.error }, 400);
      const repo = projects!.require(usable.id).repo;
      if (repo !== undefined) {
        if (tasks.resolveRepo(repo) === null) return c.json({ error: `project "${usable.id}" works on "${repo}", which is no longer on this server's list of repositories` }, 400);
        if (options.repo !== undefined && tasks.resolveRepo(options.repo) !== tasks.resolveRepo(repo)) return c.json({ error: `project "${usable.id}" works only on "${repo}"` }, 400);
        options.repo = repo;
      }
      options.project = usable.id;
    }
    if (body.browser !== undefined) {
      if (!heldByOwner(c)) return ownerTokenOnly(c, "give a job a browser");
      const problem = tasks.browserProblem() ?? browserMisfit(options, options.model ? tasks.findModel(options.model) : undefined);
      if (problem) return c.json({ error: problem }, 400);
      try {
        options.browser = parseJobBrowser(body.browser);
      } catch (e) {
        if (!(e instanceof WebPolicyError)) throw e;
        return c.json({ error: e.message }, 400);
      }
    }
    try {
      return c.json(tasks.withQueue(tasks.create(prompt, options, c.get("principal"), files, tokenStampOf(c.get("principal")))), 201);
    } catch (e) {
      if (!(e instanceof UploadError)) throw e;
      return uploadRefusal(c, e);
    }
  });

  app.get("/api/tasks/:id/browser/picture", async (c) => {
    if (!heldByOwner(c)) return ownerTokenOnly(c, "watch a job's browser");
    try {
      const picture = await tasks.browserPicture(c.req.param("id"));
      return c.body(new Uint8Array(picture), 200, { "content-type": "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
    } catch (e) {
      if (e instanceof BrowserError) return c.json({ error: e.message }, 409);
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message }, STATUS_OF_KIND[e.kind]);
    }
  });

  /** Any folder on this machine is for the owner, sitting at it. */
  const opensAnyFolder = (c: Context<Env>): boolean => c.get("principal").kind === "owner" && isDirectFromThisMachine(c);
  app.get("/api/repos", (c) => c.json({ repos: tasks.repos(), folders: opensAnyFolder(c) }));

  app.post("/api/tasks/:id/apply", limitBody, async (c) => {
    if (!mayDo(c, taskProject(c), "apply")) return ownerTokenOnly(c, RULE_WORDS.apply);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { mode?: unknown; target?: unknown };
    if (body.mode !== undefined && !APPLY_MODES.includes(body.mode as ApplyMode)) return c.json({ error: `mode must be ${APPLY_MODES.map((m) => `"${m}"`).join(", ")}` }, 400);
    if (body.target !== undefined && (typeof body.target !== "string" || !body.target.trim() || body.target.length > 200)) return c.json({ error: "target must be a branch name" }, 400);
    if (body.mode === "patch" && body.target !== undefined) return c.json({ error: "a patch has no target branch" }, 400);
    try {
      return c.json(await tasks.apply(c.req.param("id"), { ...(body.mode ? { mode: body.mode as ApplyMode } : {}), ...(typeof body.target === "string" ? { target: body.target.trim() } : {}) }, whoOf(c)));
    } catch (e) {
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message, ...e.details }, STATUS_OF_KIND[e.kind]);
    }
  });

  app.post("/api/tasks/:id/pr", limitBody, async (c) => {
    if (!mayDo(c, taskProject(c), "pullRequest")) return ownerTokenOnly(c, RULE_WORDS.pullRequest);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const problem = pullRequestProblem(body);
    if (problem) return c.json({ error: problem }, 400);
    const options = {
      ...(typeof body.title === "string" ? { title: body.title.trim() } : {}),
      ...(typeof body.body === "string" ? { body: body.body } : {}),
      ...(typeof body.base === "string" ? { base: body.base.trim() } : {}),
      ...(body.draft === true ? { draft: true } : {}),
    };
    return taskCall(c, () => tasks.pullRequest(c.req.param("id"), options, whoOf(c)));
  });

  app.get("/api/tasks/:id/pr", (c) => taskCall(c, () => tasks.pullRequestStatus(c.req.param("id"))));

  app.get("/api/tasks/:id/pr/comments", (c) => taskCall(c, () => tasks.reviewComments(c.req.param("id"))));

  app.post("/api/tasks/:id/pr/comments", limitBody, async (c) => {
    if (!mayDo(c, taskProject(c), "pullRequest")) return ownerTokenOnly(c, "send review comments to a job");
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { comments?: unknown };
    const picked = body.comments;
    const isChosen = (v: unknown): v is ChosenComment => {
      const c = v as Partial<ChosenComment> | null;
      return typeof c?.id === "string" && REVIEW_COMMENT_ID.test(c.id) && typeof c.hash === "string" && COMMENT_HASH.test(c.hash);
    };
    const valid = Array.isArray(picked) && picked.length > 0 && picked.length <= REVIEW_COMMENTS_MAX && picked.every(isChosen);
    if (!valid) return c.json({ error: `comments must list 1 to ${REVIEW_COMMENTS_MAX} { id, hash } pairs as GET .../pr/comments showed them` }, 400);
    return taskCall(c, () => tasks.sendReviewComments(c.req.param("id"), picked as ChosenComment[], whoOf(c), heldByOwner(c), nameOf(c)));
  });

  app.get("/api/tasks/:id/diff", async (c) => {
    try {
      return c.json(await tasks.diff(c.req.param("id")));
    } catch (e) {
      if (!(e instanceof TaskStateError)) throw e;
      return c.json({ error: e.message }, STATUS_OF_KIND[e.kind]);
    }
  });

  app.post("/api/tasks/:id/approvals/:approvalId", limitBody, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { decision?: unknown; note?: unknown } | null;
    const decision = body?.decision;
    if (decision !== "once" && decision !== "always" && decision !== "deny") return c.json({ error: 'decision must be "once", "always" or "deny"' }, 400);
    const note = body?.note;
    if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE_CHARS)) return c.json({ error: `note must be text of up to ${MAX_NOTE_CHARS} characters` }, 400);
    if (!heldByOwner(c) && tasks.approvalTier(c.req.param("id")!, c.req.param("approvalId")!) === "publish") return ownerTokenOnly(c, "answer a question about a command that reaches the network or publishes");
    if (!mayDo(c, taskProject(c), "commands")) return ownerTokenOnly(c, RULE_WORDS.commands);
    return transition((id, by) => tasks.answerApproval(id, c.req.param("approvalId")!, decision, by, typeof note === "string" ? note.trim() : ""))(c);
  });

  app.post("/api/tasks/:id/stop", transition((id, by) => tasks.stop(id, by)));
  app.post("/api/tasks/:id/cancel", transition((id, by) => tasks.cancel(id, by)));
  app.get("/api/queue", (c) => {
    const snapshot = tasks.queueSnapshot();
    if (heldByOwner(c)) return c.json(snapshot);
    const shown = (id: string) => {
      const task = tasks.get(id);
      return task !== undefined && seesTask(c.get("principal"), task);
    };
    return c.json({ slots: snapshot.slots.map((slot) => ({ ...slot, running: slot.running.filter(shown) })), waiting: snapshot.waiting.filter((w) => shown(w.id)) });
  });
  app.post("/api/tasks/:id/approve", (c) => (mayDo(c, taskProject(c), "apply") ? transition((id, by) => tasks.approve(id, by))(c) : ownerTokenOnly(c, RULE_WORDS.apply)));
  app.post("/api/tasks/:id/reject", transition((id, by) => tasks.reject(id, by)));
  app.get("/api/tasks/:id/actions", transition((id) => ({ actions: tasks.actionsOf(id) })));

  app.post("/api/tasks/:id/message", limitBodyWithFiles, async (c) => {
    const read = await readBodyWithFiles(c);
    if (!read.ok) return c.json({ error: BODY_TOO_LARGE }, 413);
    const body = read.body as { note?: unknown; files?: unknown };
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!note) return c.json({ error: "note is required" }, 400);
    if (note.length > MAX_NOTE_CHARS) return c.json({ error: "note is too long" }, 413);
    const task = tasks.get(c.req.param("id"));
    let files: CheckedUpload[];
    try {
      files = await uploadsFrom(body.files, task);
    } catch (e) {
      if (!(e instanceof UploadError)) throw e;
      return uploadRefusal(c, e);
    }
    try {
      return transition((id, by) => tasks.message(id, note, by, heldByOwner(c), nameOf(c), files))(c);
    } catch (e) {
      if (!(e instanceof UploadError)) throw e;
      return uploadRefusal(c, e);
    }
  });

  app.post("/api/stop", (c) => {
    if (heldByOwner(c)) evals?.stopAll();
    return c.json({ stopped: tasks.stopAll(whoOf(c), (task) => seesTask(c.get("principal"), task)) });
  });

  /** Live stream of every task event, for the timeline and the host screen. */
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const principal = c.get("principal");
      const onEvent = (taskId: string, event: TaskEvent) => {
        const task = tasks.get(taskId);
        if (!task || !seesTask(principal, task)) return;
        void stream.writeSSE({ event: "task", data: JSON.stringify({ taskId, event }) });
      };
      const closeStream = () => {
        tasks.off("event", onEvent);
        stopWatching();
        void stream.close();
      };
      const closeWhenRevoked = (name: string) => {
        if (removableName(principal) === name) closeStream();
      };
      const sessionId = c.req.header("authorization") === undefined ? getCookie(c, SESSION_COOKIE) : undefined;
      const detachers = tokenAuth
        ? [tokenAuth.onRevoked(closeWhenRevoked), ...(sessionId ? [tokenAuth.onSessionEnded(sessionId, closeStream)] : [])]
        : [];
      const stopWatching = () => detachers.forEach((detach) => detach());
      tasks.on("event", onEvent);
      stream.onAbort(() => {
        tasks.off("event", onEvent);
        stopWatching();
      });
      while (!stream.aborted && !stream.closed) {
        await stream.writeSSE({ event: "ping", data: "" });
        await stream.sleep(15_000);
      }
      tasks.off("event", onEvent);
      stopWatching();
    }),
  );

  app.get("/api/push/public-key", pushRoute(() => ({ publicKey: push.publicKey() })));
  app.post("/api/push/subscribe", limitBody, pushRoute(async (c) => {
    await push.subscribe(await c.req.json().catch(() => null));
    return { ok: true };
  }));
  app.post("/api/push/unsubscribe", limitBody, pushRoute(async (c) => {
    const body = (await c.req.json().catch(() => null)) as { endpoint?: unknown } | null;
    if (typeof body?.endpoint !== "string" || body.endpoint.length > MAX_ENDPOINT_CHARS) throw new PushInputError(`endpoint must be text of up to ${MAX_ENDPOINT_CHARS} characters`);
    push.unsubscribe(body.endpoint);
    return { ok: true };
  }));

  app.get("/api/push/alerts", pushRoute(() => push.alertSwitches()));
  app.put("/api/push/alerts", limitBody, pushRoute(async (c) => push.setAlertSwitches(await c.req.json().catch(() => null))));

  app.get("/manifest.webmanifest", (c) => {
    const { name } = look;
    const logo = look.image("logo");
    const icons = logo
      ? [{ src: `${LOGO_PATH}?v=${logo.id}`, sizes: `${logo.width}x${logo.height}`, type: logo.type }]
      : [
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
          ...MANIFEST_PNG_SIZES.map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
        ];
    const manifest = { id: "/", name, short_name: name, start_url: "/#phone", scope: "/", display: "standalone", background_color: MANIFEST_COLOUR, theme_color: MANIFEST_COLOUR, icons };
    return c.body(JSON.stringify(manifest), 200, { "content-type": "application/manifest+json", "cache-control": "no-cache" });
  });

  // ---- chats: the same conversations for the terminal and the desktop app
  if (chats) {
    const CHAT_STATUS = { not_found: 404, conflict: 409, unavailable: 503, invalid: 400 } as const;
    const chatCall = async (c: Context, action: () => unknown | Promise<unknown>, status = 200) => {
      try {
        const result = await action();
        return c.json(result === undefined ? { ok: true } : (result as object), status as 200);
      } catch (e) {
        if (!(e instanceof ChatStateError)) throw e;
        return c.json({ error: e.message }, CHAT_STATUS[e.kind]);
      }
    };
    const bodyOf = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const id = (c: Context) => c.req.param("id")!;

    // The shared folder: the web page and the desktop app hand files to the agent through it.
    const ownerOnly = (c: Context<Env>) => c.get("principal").kind === "owner";
    app.get("/api/files", (c) => (ownerOnly(c) ? c.json({ folder: dropDir(), files: listDrop(dropDir()) }) : c.json({ error: "only the owner can see the files" }, 403)));
    app.post("/api/files", bodyLimit({ maxSize: MAX_FILE_BYTES, onError: (c) => c.json({ error: "That file is over 25 MB." }, 413) }), async (c) => {
      if (!ownerOnly(c)) return c.json({ error: "only the owner can add files" }, 403);
      const data = new Uint8Array(await c.req.arrayBuffer());
      try {
        return c.json({ name: saveDrop(dropDir(), c.req.query("name") ?? "", data) }, 201);
      } catch (e) {
        return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    });

    app.get("/api/folders", (c) =>
      opensAnyFolder(c) ? chatCall(c, () => lookInFolder(c.req.query("path"))) : c.json({ error: "Folders can only be opened on the computer this runs on, by its owner." }, 403));

    type ChatScope = NonNullable<ReturnType<typeof chats.scope>>;
    const madeIt = (principal: Principal, scope: ChatScope): boolean => principal.kind === "owner" || ownsItem(principal, scope, tokenStampOf(principal));
    const seesChat = (principal: Principal, scope: ChatScope): boolean =>
      seesItem(principal, scope.project, scope) && (madeIt(principal, scope) || !scope.onSharedFolder);
    const hiddenChat = (c: Context<Env>): boolean => {
      const scope = chatScope(c);
      return scope !== null && !seesChat(c.get("principal"), scope);
    };
    const actsOnOthersChat = (c: Context<Env>, scope: ChatScope): boolean => {
      if (SAFE_METHODS.includes(c.req.method) || scope.project !== undefined) return false;
      if (ACTIONS_ON_OTHERS_CHATS.includes(c.req.path.split("/")[ACTION_SEGMENT] ?? "")) return false;
      return !madeIt(c.get("principal"), scope);
    };
    app.use("/api/chats/:id", async (c, next) => (hiddenChat(c) ? c.json({ error: "No such chat." }, 404) : next()));
    app.use("/api/chats/:id/*", async (c, next) => {
      if (hiddenChat(c)) return c.json({ error: "No such chat." }, 404);
      const scope = chatScope(c);
      if (scope?.unattended && drivesUnattended(c)) return c.json({ error: "this chat is run by a scheduled job or a phone conversation: only the owner can act on it" }, 403);
      if (scope && actsOnOthersChat(c, scope)) return c.json({ error: "a token may act only on chats it made, or on chats in a project it holds" }, 403);
      const project = scope?.project;
      return actsWithoutGrant(c, project, CHAT_ACTIONS_WITHOUT_GRANT) ? noLongerGranted(c, project!) : next();
    });

    app.get("/api/chats", (c) => {
      const project = c.req.query("project");
      const shown = (chat: { id: string }) => {
        const scope = chats.scope(chat.id);
        return scope !== null && seesChat(c.get("principal"), scope);
      };
      return c.json({ chats: chats.list().filter((chat) => shown(chat) && (project === undefined || chat.project === project)) });
    });
    app.post("/api/chats", limitBody, async (c) => {
      const b = await bodyOf(c);
      let inProject: { project?: string } = {};
      if (b.project !== undefined) {
        const usable = usableProject(c, b.project);
        if ("error" in usable) return c.json({ error: usable.error }, 400);
        const repo = projects!.require(usable.id).repo;
        if (repo !== undefined) {
          if (b.repo !== undefined && tasks.resolveRepo(b.repo as string) !== tasks.resolveRepo(repo)) return c.json({ error: `project "${usable.id}" works only on "${repo}"` }, 400);
          b.repo = repo;
        }
        inProject = { project: usable.id };
      }
      if (b.repo !== undefined && (typeof b.repo !== "string" || b.repo.length > 500)) return c.json({ error: "repo must be a repository name" }, 400);
      if (b.model !== undefined && (typeof b.model !== "string" || b.model.length > 200)) return c.json({ error: "model must be a model name" }, 400);
      if (b.mode !== undefined && b.mode !== "plan" && b.mode !== "build") return c.json({ error: 'mode must be "plan" or "build"' }, 400);
      if (b.data !== undefined && !isDataLevel(b.data)) return c.json({ error: DATA_LEVEL_PROBLEM }, 400);
      const rule = providerRuleFrom(b.providers);
      if (typeof rule === "string") return c.json({ error: rule }, 400);
      const stamp = tokenStampOf(c.get("principal"));
      const byToken = stamp === undefined ? {} : { byToken: stamp };
      const policy = { ...(isDataLevel(b.data) ? { data: b.data } : {}), ...(rule ? { providers: rule } : {}), by: nameOf(c), ...byToken, ...inProject };
      // A folder that is not on the list is opened only for the owner, from this machine.
      const anyFolder = opensAnyFolder(c);
      // "shared" is the shared folder, which the owner may open from anywhere they can sign in.
      if (b.repo === "shared" && c.get("principal").kind === "owner") {
        mkdirSync(dropDir(), { recursive: true });
        return chatCall(c, () => chats.create({ repo: dropDir(), model: b.model as string | undefined, mode: b.mode as Mode | undefined, anyFolder: true, ...policy }), 201);
      }
      return chatCall(c, () => chats.create({ repo: b.repo as string | undefined, model: b.model as string | undefined, mode: b.mode as Mode | undefined, anyFolder, ...policy }), 201);
    });
    app.get("/api/chats/:id", (c) => chatCall(c, () => chats.get(id(c))));
    const previews = chats.previewStore;
    if (previews) {
      const servePreview = (c: Context) => {
        const pid = c.req.param("pid") ?? "";
        const rest = c.req.path.slice(`/api/previews/${pid}/`.length);
        const found = previews.file(pid, rest);
        if (!found) return c.json({ error: "No such preview." }, 404);
        return c.body(readFileSync(found.path), 200, {
          "content-type": found.type,
          "content-security-policy": previewPolicy(c.req.header("host") ?? new URL(c.req.url).host, found.offline),
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        });
      };
      // Without a trailing slash a site's relative links would point one folder up.
      app.get("/api/previews/:pid", (c) => (previews.get(c.req.param("pid")) ? c.redirect(`/api/previews/${c.req.param("pid")}/`, 301) : c.json({ error: "No such preview." }, 404)));
      app.get("/api/previews/:pid/*", servePreview);
    }
    app.delete("/api/chats/:id", (c) => chatCall(c, () => chats.remove(id(c))));
    app.post("/api/chats/:id/messages", limitBody, async (c) => {
      const b = await bodyOf(c);
      if (typeof b.text !== "string") return c.json({ error: "text is required" }, 400);
      return chatCall(c, () => chats.send(id(c), b.text as string, nameOf(c), tokenStampOf(c.get("principal")), b.during === true), 202);
    });
    app.post("/api/chats/:id/approvals/:approvalId", limitBody, async (c) => {
      const b = await bodyOf(c);
      if (b.decision !== "once" && b.decision !== "always" && b.decision !== "deny") return c.json({ error: 'decision must be "once", "always" or "deny"' }, 400);
      if (!heldByOwner(c) && chats.approvalTier(id(c), c.req.param("approvalId")!) === "publish") return ownerTokenOnly(c, "answer a question about a command that reaches the network or publishes");
      if (!mayDo(c, chatScope(c)?.project, "commands")) return ownerTokenOnly(c, RULE_WORDS.commands);
      return chatCall(c, () => chats.answerApproval(id(c), c.req.param("approvalId")!, b.decision as "once" | "always" | "deny", nameOf(c)));
    });
    app.post("/api/chats/:id/stop", (c) => chatCall(c, () => chats.stop(id(c))));
    app.post("/api/chats/:id/mode", limitBody, async (c) => {
      const b = await bodyOf(c);
      if (b.mode !== "plan" && b.mode !== "build" && b.mode !== "auto") return c.json({ error: 'mode must be "plan", "build" or "auto"' }, 400);
      if (b.mode === "auto" && !heldByOwner(c)) return ownerTokenOnly(c, "let a chat work without being asked");
      return chatCall(c, () => (b.mode === "auto" ? chats.setMode(id(c), "build", true) : chats.setMode(id(c), b.mode as Mode)));
    });
    app.post("/api/chats/:id/model", limitBody, async (c) => {
      const b = await bodyOf(c);
      if (typeof b.model !== "string" || !b.model) return c.json({ error: "model is required" }, 400);
      return chatCall(c, () => chats.setModel(id(c), b.model as string));
    });
    app.post("/api/chats/:id/effort", limitBody, async (c) => {
      const { effort } = await bodyOf(c);
      const known = EFFORTS.find((e) => e === effort);
      if (effort !== null && !known) return c.json({ error: `effort must be ${EFFORTS.map((e) => `"${e}"`).join(", ")} or null` }, 400);
      return chatCall(c, () => chats.setEffort(id(c), known ?? null));
    });
    app.post("/api/chats/:id/pull", limitBody, async (c) => {
      if (!heldByOwner(c)) return ownerTokenOnly(c, "have a chat follow a pull request");
      const { url, fixes } = await bodyOf(c);
      if (url !== undefined && url !== null && (typeof url !== "string" || url.length > 300)) return c.json({ error: "url must be a pull request's link" }, 400);
      return chatCall(c, () => chats.setPullWatch(id(c), { ...(url === undefined ? {} : { url }), fixes: fixes === true }));
    });
    app.get("/api/chats/:id/diff", (c) => chatCall(c, () => chats.diff(id(c))));
    app.post("/api/chats/:id/undo", (c) => chatCall(c, () => chats.undo(id(c))));
    app.post("/api/chats/:id/apply", (c) => (mayDo(c, chatScope(c)?.project, "apply") ? chatCall(c, () => chats.apply(id(c))) : ownerTokenOnly(c, RULE_WORDS.apply)));
    app.post("/api/chats/:id/discard", (c) => chatCall(c, () => chats.discard(id(c))));
    app.post("/api/chats/:id/compact", (c) => chatCall(c, async () => (await chats.compact(id(c))) ?? { before: 0, after: 0, nothing: true }));
    app.post("/api/chats/:id/clear", (c) => chatCall(c, () => chats.clear(id(c))));
    app.post("/api/chats/:id/handoff", limitBody, async (c) => {
      if (!heldByOwner(c)) return ownerTokenOnly(c, "hand a chat off to a job");
      const b = await bodyOf(c);
      if (b.code !== undefined && typeof b.code !== "boolean") return c.json({ error: "code must be true or false" }, 400);
      return chatCall(c, () => chats.handoff(id(c), { request: b.request, code: b.code }), 201);
    });

    /** Everything that happens in one chat, in order. A client that reconnects sends the last number it saw (Last-Event-ID or ?since=). */
    // ---- the agent's browser: watch it live, and take over for sign-ins (the owner only)
    const browserFor = async (c: Context<Env>) => {
      if (!ownerOnly(c)) throw new ChatStateError("Only the owner can use the browser.", "invalid");
      const browser = chats.browser;
      if (!browser) throw new ChatStateError("No Chrome or Chromium is installed for the agent's browser.", "unavailable");
      await chats.get(id(c));
      return browser;
    };
    app.get("/api/chats/:id/browser", (c) =>
      chatCall(c, async () => {
        const browser = await browserFor(c);
        return { ...((await browser.where(id(c))) ?? { url: "", title: "" }), waiting: browser.isWaiting(id(c)), width: BROWSER_VIEW.width, height: BROWSER_VIEW.height };
      }),
    );
    app.get("/api/chats/:id/browser/live", async (c) => {
      let browser: Browser;
      try {
        browser = await browserFor(c);
      } catch (e) {
        if (!(e instanceof ChatStateError)) throw e;
        return c.json({ error: e.message }, CHAT_STATUS[e.kind]);
      }
      return streamSSE(c, async (stream) => {
        let latest = "";
        let sent = "";
        const stop = await browser.watch(id(c), (frame) => (latest = frame));
        stream.onAbort(stop);
        // Only the newest picture goes out, a few times a second, so a slow link never queues up.
        let quiet = 0;
        while (!stream.aborted) {
          if (latest !== sent) {
            sent = latest;
            await stream.writeSSE({ event: "frame", data: sent });
            quiet = 0;
          } else if (++quiet > 75) {
            await stream.writeSSE({ event: "ping", data: "" });
            quiet = 0;
          }
          await stream.sleep(200);
        }
        stop();
      });
    });
    app.post("/api/chats/:id/browser/input", limitBody, (c) =>
      chatCall(c, async () => {
        const browser = await browserFor(c);
        await browser.input(id(c), (await bodyOf(c)) as OwnerInput).catch((e) => {
          throw new ChatStateError(e instanceof Error ? e.message : String(e), "invalid");
        });
      }),
    );
    app.post("/api/chats/:id/browser/done", (c) =>
      chatCall(c, async () => {
        const browser = await browserFor(c);
        return { handedBack: browser.handBack(id(c)) };
      }),
    );

    app.get("/api/chats/:id/events", async (c) => {
      const since = Number(c.req.header("last-event-id") ?? c.req.query("since") ?? 0) || 0;
      const chatId = id(c);
      const principal = c.get("principal");
      const sessionId = c.req.header("authorization") === undefined ? getCookie(c, SESSION_COOKIE) : undefined;
      let unsubscribe: (() => void) | undefined;
      try {
        // Check the chat exists before the stream starts, so a wrong id is a plain 404.
        await chats.get(chatId);
      } catch (e) {
        if (!(e instanceof ChatStateError)) throw e;
        return c.json({ error: e.message }, CHAT_STATUS[e.kind]);
      }
      return streamSSE(c, async (stream) => {
        const stillSeen = () => {
          const scope = chats.scope(chatId);
          return scope !== null && seesChat(principal, scope);
        };
        const send = (seq: number, event: ChatEvent) => {
          if (!stillSeen()) return closeStream();
          void stream.writeSSE({ id: String(seq), event: "chat", data: JSON.stringify(event) });
        };
        const closeStream = () => {
          unsubscribe?.();
          detachers.forEach((d) => d());
          void stream.close();
        };
        const detachers = tokenAuth
          ? [
              tokenAuth.onRevoked((name) => removableName(principal) === name && closeStream()),
              ...(sessionId ? [tokenAuth.onSessionEnded(sessionId, () => closeStream())] : []),
            ]
          : [];
        unsubscribe = await chats.subscribe(chatId, since, send);
        stream.onAbort(() => {
          unsubscribe?.();
          detachers.forEach((d) => d());
        });
        while (!stream.aborted && !stream.closed) {
          await stream.writeSSE({ event: "ping", data: "" });
          await stream.sleep(15_000);
        }
        unsubscribe();
        detachers.forEach((d) => d());
      });
    });
  }

  const owned = (action: (c: Context<Env>, body: Record<string, unknown>) => unknown) => async (c: Context<Env>) => {
    if (c.get("principal").kind !== "owner") return c.json({ error: "only the owner can use this" }, 403);
    const body = c.req.method === "GET" || c.req.method === "DELETE" ? {} : (((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>);
    try {
      return c.json(((await action(c, body)) ?? { ok: true }) as object);
    } catch (e) {
      if (e instanceof KnowledgeError || e instanceof ScheduleError || e instanceof TelegramError || e instanceof DiscordError) return c.json({ error: e.message }, 400);
      throw e;
    }
  };

  app.get("/api/doctor", owned(async () => {
    const checks: DoctorCheck[] = [];
    const add = (name: string, ok: boolean | null, detail: string) => checks.push({ name, ok, detail });
    const models = registry.list();
    const online = models.filter((m) => m.online);
    const slots = registry.slots();
    add("Models", online.length > 0, online.length ? `${online.length} of ${models.length} online: ${online.map((m) => m.id).join(", ")}` : "No model answers. Check the providers in config.yaml and that the model server is up.");
    add("Worker", Boolean(slots.worker), slots.worker ?? "No model can do the work.");
    add("Sandbox", jailAvailable(), jailAvailable() ? `Unattended commands run in ${jailName()}.` : "No sandbox here: scheduled jobs and Telegram can read and search, but commands are refused.");
    const ledgerProblem = registry.subscriptions.ledgerProblem;
    if (ledgerProblem) add("Subscriptions", false, ledgerProblem);
    for (const problem of registry.subscriptions.problems()) add("Subscriptions", false, problem);
    if (assistant) checks.push(...assistantChecks(assistant));
    else add("Chats", null, "Off, with memory, scheduled jobs, Telegram and Discord: set tasks.workspace in config.yaml to a git repository (optional).");
    checks.push(...((await extras.doctorChecks?.()) ?? []));
    return { checks };
  }));

  // ---- memory, skills, schedules and Telegram: the owner's only
  if (assistant) {
    const { home, scheduler, telegram, discord } = assistant;
    const param = (c: Context<Env>, name: string) => c.req.param(name)!;
    const text = (v: unknown) => (typeof v === "string" ? v : "");

    app.get("/api/you", owned(() => ({ ...readYou(home), limits: YOU_LIMITS })));
    app.put("/api/you", limitBody, owned((_, b) => writeYou(home, b)));
    app.get("/api/second-look", owned(() => ({ on: secondLookOn(home) })));
    app.put("/api/second-look", limitBody, owned((_, b) => {
      if (typeof b.on !== "boolean") throw new KnowledgeError('Give {"on": true} or {"on": false}.');
      setSecondLook(home, b.on);
      return { on: b.on };
    }));
    app.get("/api/memory", owned(() => ({ text: readMemory(home), limit: MEMORY_MAX, owner: { text: readMemory(home, "owner"), limit: ABOUT_OWNER_MAX } })));
    app.put("/api/memory", limitBody, owned((_, b) => {
      // Either list, or both. A list that is not named stays as it is.
      if (b.owner !== undefined) writeMemory(home, text(b.owner), "owner");
      if (b.owner === undefined || b.text !== undefined) writeMemory(home, text(b.text));
    }));
    app.get("/api/skills", owned(() => ({ skills: listSkills(home), pending: listPending(home) })));
    app.post("/api/skills/:name/decision", limitBody, owned((c, b) => decideSkill(home, param(c, "name"), b.approve === true, typeof b.seen === "string" ? b.seen : undefined)));
    app.get("/api/skills/:name", owned((c) => ({ body: readSkill(home, param(c, "name")) })));
    app.put("/api/skills/:name", limitBody, owned((c, b) => writeSkill(home, param(c, "name"), text(b.body))));
    app.delete("/api/skills/:name", owned((c) => removeSkill(home, param(c, "name"))));

    app.get("/api/schedules", owned((c) => {
      const project = c.req.query("project");
      return { schedules: scheduler.list().filter((s) => project === undefined || s.project === project) };
    }));
    app.post("/api/schedules", limitBody, owned((_, b) => {
      if (b.project !== undefined && (typeof b.project !== "string" || !projects?.get(b.project))) throw new ScheduleError(`No project called "${String(b.project)}".`);
      const { by: _by, byToken: _byToken, ...given } = b;
      return scheduler.add(given, (name) => registry.namesProvider(name));
    }));
    app.delete("/api/schedules/:id", owned((c) => scheduler.remove(param(c, "id"))));
    app.post("/api/schedules/:id/hook", owned((c) => scheduler.rotateHook(param(c, "id"))));
    app.post("/api/hooks/:id/:secret", limitBody, async (c) => {
      const s = scheduler.byHook(c.req.param("id"), c.req.param("secret"));
      if (!s) return c.json({ error: "not found" }, 404);
      const input = (await c.req.text().catch(() => "")).trim();
      try {
        void scheduler.fire(s.id, input).catch(() => undefined);
      } catch {
        /* fire reports through the job's lastError */
      }
      return c.json({ ok: true, job: s.name }, 202);
    });
    app.post("/api/schedules/:id/run", owned((c) => {
      if (!scheduler.list().some((s) => s.id === param(c, "id"))) throw new ScheduleError("No such job.");
      void scheduler.fire(param(c, "id")).catch(() => undefined);
    }));

    app.get("/api/discord", owned(() => discord.status()));
    app.put("/api/discord", limitBody, owned(async (_, b) => {
      await discord.connect(text(b.token).trim(), text(b.user).trim());
      return discord.status();
    }));
    app.put("/api/discord/access", limitBody, owned((_, b) => discord.setAccess(b.access)));

    app.get("/api/telegram", owned(() => telegram.status()));
    app.put("/api/telegram", limitBody, owned((_, b) => telegram.setToken(text(b.token).trim())));
    app.put("/api/telegram/access", limitBody, owned((_, b) => telegram.setAccess(b.access)));
    app.post("/api/telegram/pair", limitBody, owned((_, b) => telegram.approve(text(b.code))));
    app.delete("/api/telegram/chats/:id", owned((c) => telegram.unpair(Number(param(c, "id")))));
  }

  // ---- the skills store: repository entries the owner publishes one by one.
  // Only the signed-in owner decides; there is no tool or route by which the agent can accept anything.
  // Deliberately outside the assistant block: the store works even with the coding agent off.
  const storeHome = home ?? (assistant ? assistant.home : undefined);
  if (storeHome) {
    const store = storeDir ?? defaultStoreDir();
    const STORE_STATUS = ["all", "active", "request", "published", "rejected"] as const;
    const storeOwned = (action: (c: Context<Env>, body: Record<string, unknown>) => unknown) => async (c: Context<Env>) => {
      if (c.get("principal").kind !== "owner") return c.json({ error: "only the owner can use this" }, 403);
      const body = c.req.method === "GET" ? {} : (((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>);
      try {
        return c.json(((await action(c, body)) ?? { ok: true }) as object);
      } catch (e) {
        if (e instanceof KnowledgeError) return c.json({ error: e.message }, 400);
        throw e;
      }
    };
    const param = (c: Context<Env>, name: string) => c.req.param(name)!;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    app.get("/api/store", storeOwned((c) => {
      const status = text(c.req.query("status") ?? "") || "active";
      if (!(STORE_STATUS as readonly string[]).includes(status)) throw new KnowledgeError(`status must be one of: ${STORE_STATUS.join(", ")}.`);
      return { entries: listStore(store, storeHome, { q: text(c.req.query("q") ?? ""), category: text(c.req.query("category") ?? "") || undefined, status: status as (typeof STORE_STATUS)[number] }) };
    }));
    app.get("/api/store/:name", storeOwned((c) => readStoreEntry(store, storeHome, param(c, "name"))));
    app.post("/api/store/:name/decision", limitBody, storeOwned((c, b) => {
      if (b.approve !== true && b.approve !== false) throw new KnowledgeError('approve must be true or false.');
      return { entry: decideStoreEntry(store, storeHome, param(c, "name"), b.approve === true, text(b.hash)) };
    }));
    app.post("/api/store/:name/install", limitBody, storeOwned((c, b) => installStoreEntry(store, storeHome, param(c, "name"), b.replace === true)));
    app.post("/api/store/:name/check", storeOwned(async (c) => ({ check: await runStoreCheck(store, storeHome, param(c, "name")) })));
  }

  for (const mount of extras.mounts ?? []) mount(app);

  const dist = webDist();
  if (dist) {
    const index = join(dist, "index.html");
    app.get("*", (c) => {
      if (new URL(c.req.url).pathname.startsWith("/api/")) return c.json({ error: "not found" }, 404);
      const rel = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^[/\\]+/, "");
      const file = resolve(dist, rel);
      // Unknown paths and anything outside dist get the app shell.
      const target = file.startsWith(dist + sep) && existsSync(file) && extname(file) ? file : index;
      return c.body(target === index ? pageWithLook(readFileSync(target, "utf8"), look.view()) : readFileSync(target), 200, {
        "content-type": TYPES[extname(target)] ?? "application/octet-stream",
        ...(target === join(dist, "sw.js") ? { "cache-control": "no-cache" } : {}),
        ...(target === index ? { "cross-origin-opener-policy": "same-origin" } : {}),
      });
    });
  }

  return app;
}
