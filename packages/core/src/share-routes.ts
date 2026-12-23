import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ChatService } from "./chat-service.js";
import type { Config } from "./config.js";
import { strictestLevel } from "./data-policy.js";
import type { PreviewStore } from "./previews.js";
import type { Env, RouteMount } from "./server.js";
import { copyOfPreview, copyOfTask, NothingToShareError, ShareTooBigError, type PrivateNames } from "./share-copy.js";
import { busyPage, closedPage, sharedPage, type SharePage } from "./share-page.js";
import { DEFAULT_SHARE_DAYS, MAX_SHARE_DAYS, TooManySharesError, type SharedCopy, type SharedItem, type ShareStore } from "./shares.js";
import type { TaskStatus, TaskStore } from "./tasks.js";
import { isPrivateAddress } from "./web-policy.js";

const MINUTE_MS = 60_000;
const TRIES_PER_VISITOR = 30;
const TRIES_IN_ALL = 300;
const MAX_BODY_BYTES = 16 * 1024;
const GIVEN_KEYS = new Set(["task", "preview", "days", "title"]);
const FINISHED: TaskStatus[] = ["awaiting_approval", "done", "approved"];
const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const LOCAL_ONLY = "This is local-only work, so it cannot be shared.";
const UNKNOWN_LEVEL = "It cannot be read who may see this work, so it cannot be shared.";
const OWNER_ONLY = "only the owner token can use share links";
const HERE_ONLY = "This core answers only on this computer, so the link opens only on this computer. Nothing was opened up for it. docs/REMOTE.md says how to give the core a name other devices can reach.";

export interface ShareDeps {
  shares: ShareStore;
  tasks: TaskStore;
  chats?: ChatService;
  previews: PreviewStore;
  server: Pick<Config["server"], "allowedHosts">;
  privateNames: string[];
  now?: () => number;
}

class ShareRefusal extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
  }
}

class TryLimit {
  private windowEnds = 0;
  private inAll = 0;
  private byVisitor = new Map<string, number>();

  constructor(private now: () => number) {}

  allows(visitor: string): boolean {
    const at = this.now();
    if (at >= this.windowEnds) {
      this.windowEnds = at + MINUTE_MS;
      this.inAll = 0;
      this.byVisitor.clear();
    }
    const tries = this.byVisitor.get(visitor) ?? 0;
    if (tries >= TRIES_PER_VISITOR || this.inAll >= TRIES_IN_ALL) return false;
    this.byVisitor.set(visitor, tries + 1);
    this.inAll++;
    return true;
  }
}

function visitorOf(c: Context): string {
  const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  if (socket !== undefined && !LOOPBACK.includes(socket)) return socket;
  return c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() || c.req.header("cf-connecting-ip") || "this machine";
}

async function givenIn(c: Context): Promise<{ of: SharedItem; days: number; title?: string }> {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ShareRefusal("send a JSON object with task or preview", 400);
  const unknown = Object.keys(body).find((key) => !GIVEN_KEYS.has(key));
  if (unknown !== undefined) throw new ShareRefusal(`unknown field ${JSON.stringify(unknown.slice(0, 40))}: a share link takes task or preview, days and title`, 400);
  const { task, preview, days = DEFAULT_SHARE_DAYS, title } = body;
  if ((task === undefined) === (preview === undefined)) throw new ShareRefusal("give one task or one preview", 400);
  const id = task ?? preview;
  if (typeof id !== "string" || !id) throw new ShareRefusal("task and preview are ids", 400);
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_SHARE_DAYS) throw new ShareRefusal(`days must be a whole number from 1 to ${MAX_SHARE_DAYS}`, 400);
  if (title !== undefined && typeof title !== "string") throw new ShareRefusal("title must be text", 400);
  return { of: task === undefined ? { preview: id } : { task: id }, days, ...(title?.trim() ? { title } : {}) };
}

export function shareRoutes({ shares, tasks, chats, previews, server, privateNames, now = Date.now }: ShareDeps): RouteMount {
  const names: PrivateNames = { hosts: server.allowedHosts, paths: privateNames };
  const limit = new TryLimit(now);

  const levelsOf = (of: SharedItem): unknown[] => {
    if ("task" in of) {
      if (!tasks.get(of.task)) throw new ShareRefusal("No such task.", 404);
      return tasks.dataLevelsOf(of.task);
    }
    const preview = previews.get(of.preview);
    if (!preview) throw new ShareRefusal("No such preview.", 404);
    const own = preview.offline ? ["local-only"] : [];
    if (preview.task !== undefined) return [...own, ...levelsOf({ task: preview.task })];
    const ofChat = preview.chat === undefined ? null : (chats?.dataLevelsOf(preview.chat) ?? null);
    if (ofChat === null) throw new ShareRefusal("The chat this preview belongs to is gone.", 404);
    return [...own, ...ofChat];
  };

  const taskOf = (of: SharedItem): string | undefined => ("task" in of ? of.task : previews.get(of.preview)?.task);

  const refuse = (of: SharedItem): void => {
    const level = strictestLevel(levelsOf(of));
    if (level === null) throw new ShareRefusal(UNKNOWN_LEVEL, 403);
    if (level === "local-only") throw new ShareRefusal(LOCAL_ONLY, 403);
    const task = taskOf(of);
    if (task !== undefined && tasks.get(task)?.status === "rejected") throw new ShareRefusal("This task was rejected, so there is nothing to share.", 409);
  };

  const mayStillShow = (of: SharedItem): boolean => {
    try {
      refuse(of);
      return true;
    } catch (e) {
      if (e instanceof ShareRefusal) return false;
      throw e;
    }
  };

  const copyOf = (of: SharedItem, title: string | undefined): SharedCopy => {
    refuse(of);
    if ("preview" in of) return copyOfPreview(previews.get(of.preview)!, previews, title, names);
    const task = tasks.get(of.task)!;
    if (!FINISHED.includes(task.status)) throw new ShareRefusal("Only a finished task can be shared.", 409);
    return copyOfTask(task, title, names);
  };

  const note = (of: SharedItem, action: string, detail: string, result: string): void => {
    const task = taskOf(of);
    if (task !== undefined) tasks.noteShare(task, action, detail, result);
  };

  const reachNow = (): { elsewhere: boolean; note: string } => {
    const publicName = server.allowedHosts[0];
    if (publicName === undefined) return { elsewhere: false, note: HERE_ONLY };
    return { elsewhere: true, note: `The link opens wherever ${publicName} reaches this core. If only your own devices reach that name, only they can open it.` };
  };

  const originOf = (c: Context): string => {
    const publicName = server.allowedHosts[0];
    const asked = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase();
    const { hostname } = new URL(`http://${asked}`);
    const isSecure = new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
    const isPublicName = server.allowedHosts.includes(asked) || server.allowedHosts.includes(hostname);
    if (publicName === undefined || isPublicName) return `${isSecure ? "https" : "http"}://${asked}`;
    const listed = new URL(`http://${publicName}`).hostname;
    const isPlainAddress = /^[\d.]+$|^\[/.test(listed) && isPrivateAddress(listed);
    return `${isPlainAddress ? "http" : "https"}://${publicName}`;
  };

  const owned = (handler: (c: Context<Env>) => Response | Promise<Response>) => async (c: Context<Env>) => {
    c.header("cache-control", "no-store");
    if (c.get("principal").kind !== "owner") return c.json({ error: OWNER_ONLY }, 403);
    try {
      return await handler(c);
    } catch (e) {
      if (e instanceof ShareRefusal) return c.json({ error: e.message }, e.status);
      if (e instanceof ShareTooBigError) return c.json({ error: e.message }, 413);
      if (e instanceof NothingToShareError || e instanceof TooManySharesError) return c.json({ error: e.message }, 409);
      throw e;
    }
  };

  const answer = (c: Context, { html, headers }: SharePage, status: 200 | 404 | 429): Response => c.body(html, status, status === 429 ? { ...headers, "retry-after": "60" } : headers);

  const open = (c: Context<Env>): Response => {
    if (!limit.allows(visitorOf(c))) return answer(c, busyPage, 429);
    const share = shares.find(c.req.param("token") ?? "");
    if (!share) return answer(c, closedPage, 404);
    const copy = mayStillShow(share.of) ? shares.copyOf(share.id) : null;
    if (copy) return answer(c, sharedPage(copy, share.expires), 200);
    shares.revoke(share.id);
    return answer(c, closedPage, 404);
  };

  return (app) => {
    app.get("/api/shares", owned((c) => {
      for (const share of shares.list()) if (!mayStillShow(share.of)) shares.revoke(share.id);
      return c.json({ shares: shares.list(), reach: reachNow() });
    }));
    app.post("/api/shares", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "request body is too large" }, 413) }), owned(async (c) => {
      const { of, days, title } = await givenIn(c);
      const { share, token } = shares.create(of, copyOf(of, title), days);
      note(of, "make share link", share.id, `ends ${share.expires}`);
      const path = `/api/shared/${token}`;
      return c.json({ share, path, url: `${originOf(c)}${path}`, reach: reachNow() }, 201);
    }));
    app.delete("/api/shares/:id", owned((c) => {
      const share = shares.revoke(c.req.param("id") ?? "");
      if (!share) return c.json({ error: "No such share link." }, 404);
      note(share.of, "revoke share link", share.id, "revoked");
      return c.json({ ok: true });
    }));
    app.get("/api/shared/:token", open);
  };
}
