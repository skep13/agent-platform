import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PreviewKind } from "./previews.js";
import { removeFiles, writeAtomic } from "./run-files.js";

export type SharedItem = { task: string } | { preview: string };
export type SharedBody = { text: string } | { html: string } | { image: string };
export interface SharedSource {
  title: string;
  address?: string;
  read: boolean;
}

export interface SharedCopy {
  kind: "task" | PreviewKind;
  title: string;
  made: string;
  body: SharedBody;
  sources?: SharedSource[];
}

export interface Share {
  id: string;
  of: SharedItem;
  title: string;
  created: string;
  expires: string;
}

type StoredShare = Share & { hash: string };

export const DEFAULT_SHARE_DAYS = 7;
export const MAX_SHARE_DAYS = 30;
export const MAX_SHARES = 100;
const DAY_MS = 86_400_000;
const TOKEN_BYTES = 32;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SHARE_FILE = /^([0-9a-f]{16})\.json$/;
const HASH = /^[0-9a-f]{64}$/;

export class TooManySharesError extends Error {}

const digestOf = (token: string): Buffer => createHash("sha256").update(token).digest();
const publicPart = ({ id, of, title, created, expires }: StoredShare): Share => ({ id, of, title, created, expires });
const fileOf = (id: string): string => `${id}.json`;

function isSharedItem(of: unknown): of is SharedItem {
  if (typeof of !== "object" || of === null) return false;
  const { task, preview } = of as { task?: unknown; preview?: unknown };
  return (typeof task === "string") !== (typeof preview === "string");
}

function hasAllowedDates(share: StoredShare): boolean {
  const lasts = Date.parse(share.expires) - Date.parse(share.created);
  return lasts > 0 && lasts <= MAX_SHARE_DAYS * DAY_MS;
}

const isStoredShare = (raw: unknown, id: string): raw is StoredShare => {
  if (typeof raw !== "object" || raw === null) return false;
  const share = raw as StoredShare;
  return share.id === id && typeof share.hash === "string" && HASH.test(share.hash) && typeof share.title === "string" && isSharedItem(share.of) && hasAllowedDates(share);
};

export class ShareStore {
  private shares = new Map<string, StoredShare>();

  constructor(readonly dir: string, private now: () => number = Date.now) {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const id = SHARE_FILE.exec(name)?.[1];
      if (id) this.load(id);
    }
    this.removeEnded();
  }

  private load(id: string): void {
    const stored = this.read(id);
    if (!isStoredShare(stored, id)) return console.warn(`warning: ${join(this.dir, fileOf(id))} is not a usable share link, so it opens nothing`);
    this.shares.set(id, { ...publicPart(stored), hash: stored.hash });
  }

  private read(id: string): unknown {
    try {
      return JSON.parse(readFileSync(join(this.dir, fileOf(id)), "utf8"));
    } catch {
      return null;
    }
  }

  create(of: SharedItem, copy: SharedCopy, days = DEFAULT_SHARE_DAYS): { share: Share; token: string } {
    this.removeEnded();
    if (this.shares.size >= MAX_SHARES) throw new TooManySharesError(`There are already ${MAX_SHARES} share links. Revoke one first.`);
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const start = this.now();
    const share: StoredShare = {
      id: randomBytes(8).toString("hex"),
      of,
      title: copy.title,
      created: new Date(start).toISOString(),
      expires: new Date(start + days * DAY_MS).toISOString(),
      hash: digestOf(token).toString("hex"),
    };
    writeAtomic(this.dir, fileOf(share.id), JSON.stringify({ ...share, copy }));
    this.shares.set(share.id, share);
    return { share: publicPart(share), token };
  }

  list(): Share[] {
    this.removeEnded();
    return [...this.shares.values()].map(publicPart).sort((a, b) => b.created.localeCompare(a.created));
  }

  find(token: string): Share | null {
    this.removeEnded();
    if (!TOKEN.test(token)) return null;
    const digest = digestOf(token);
    let found: StoredShare | null = null;
    for (const share of this.shares.values()) if (timingSafeEqual(digest, Buffer.from(share.hash, "hex"))) found = share;
    return found && publicPart(found);
  }

  copyOf(id: string): SharedCopy | null {
    if (!this.shares.has(id)) return null;
    return (this.read(id) as { copy?: SharedCopy } | null)?.copy ?? null;
  }

  revoke(id: string): Share | null {
    const share = this.shares.get(id);
    if (!share) return null;
    removeFiles(this.dir, [fileOf(id)]);
    this.shares.delete(id);
    return publicPart(share);
  }

  removeEnded(): void {
    for (const share of this.shares.values()) if (Date.parse(share.expires) <= this.now()) this.revoke(share.id);
  }
}
