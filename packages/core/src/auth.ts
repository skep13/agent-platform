import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./replace-file.js";

export const OWNER_TOKEN_BYTES = 32;
export const OWNER_TOKEN_FILE = "owner-token";
export const TOKENS_FILE = "tokens.json";
export const SESSION_COOKIE = "annex_session";
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
export const DEVICE_COOKIE = "annex_device";
export const DEVICE_SECONDS = 365 * 24 * 60 * 60;

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const GROUP_AND_OTHER_BITS = 0o077;
const TOKEN_TEXT = /^[A-Za-z0-9_-]{43,}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const TOKEN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED_NAME = "owner";
export const MAX_SESSIONS = 1000;
export const MAX_SESSIONS_PER_TOKEN = 20;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const SESSION_ENDED = "session-ended";

/** `device` is set when the owner is on a phone they paired: the same rights, except over tokens and other phones. */
export type Principal = { kind: "owner"; device?: string } | { kind: "named"; name: string };

/** The name that ends this one's access when it is removed. */
export const removableName = (p: Principal): string | undefined => (p.kind === "named" ? p.name : p.device);

export interface TokenInfo {
  name: string;
  createdAt: string;
}

export interface CreatedToken extends TokenInfo {
  token: string;
}

interface StoredToken extends TokenInfo {
  hash: string;
  /** A paired browser of the owner's. Its secret works only as that browser's cookie, never as a token. */
  device?: true;
}

interface Session {
  principal: Principal;
  expiresAt: number;
}

export class TokenNameError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "taken",
  ) {
    super(message);
    this.name = "TokenNameError";
  }
}

export class TokenSaveError extends Error {
  constructor(path: string, reason: string) {
    super(`Could not save ${path} (${reason.replace(/\s+/g, " ")}); nothing was changed`);
    this.name = "TokenSaveError";
  }
}

const isPosix = () => process.platform !== "win32";

const principalKey = (p: Principal): string => (p.kind === "owner" ? "owner" : `named:${p.name}`);

const modeText = (stat: Stats): string => (stat.mode & 0o777).toString(8).padStart(3, "0");

function tightenDataDir(dataDir: string): void {
  if (!isPosix()) return;
  const stat = statSync(dataDir);
  if ((stat.mode & GROUP_AND_OTHER_BITS) === 0) return;
  const warn = (reason: string) =>
    console.warn(`warning: data directory ${dataDir} has mode ${modeText(stat)} and ${reason}; other users may be able to read it`);
  if (stat.uid !== process.getuid?.()) return warn("is owned by another user, so it was left as it is");
  try {
    chmodSync(dataDir, PRIVATE_DIR_MODE);
  } catch (e) {
    if (errorCode(e) !== "EPERM") throw e;
    warn("could not be tightened (permission denied)");
  }
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

const sameDigest = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

/** Never starts with a dash: on a command line, `--token -abc` reads as another option. */
export function newSecret(random: (size: number) => Buffer = randomBytes, bytes = OWNER_TOKEN_BYTES): string {
  for (;;) {
    const secret = random(bytes).toString("base64url");
    if (!secret.startsWith("-")) return secret;
  }
}

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

function refuseLink(path: string): void {
  let stat: Stats;
  try {
    stat = lstatSync(path);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return;
    throw e;
  }
  if (stat.isSymbolicLink()) throw new Error(`${path} is a symbolic link; remove it and restart`);
  if (!stat.isFile()) throw new Error(`${path} is not a regular file; move it away and restart`);
}

function openRegular(path: string, flags: number, mode?: number): number {
  refuseLink(path);
  try {
    return openSync(path, flags | NO_FOLLOW, mode);
  } catch (e) {
    if (errorCode(e) === "ELOOP") throw new Error(`${path} is a symbolic link; remove it and restart`);
    throw e;
  }
}

function withFile<T>(fd: number, use: (fd: number) => T): T {
  try {
    return use(fd);
  } finally {
    closeSync(fd);
  }
}

export function readTextIfPresent(path: string): string | undefined {
  let fd: number;
  try {
    fd = openRegular(path, constants.O_RDONLY);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return undefined;
    throw e;
  }
  return withFile(fd, (open) => readFileSync(open, "utf8"));
}

export function writePrivateFile(path: string, content: string): void {
  const tmp = `${path}.tmp`;
  refuseLink(path);
  const fd = openRegular(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, PRIVATE_FILE_MODE);
  withFile(fd, (open) => {
    writeFileSync(open, content);
    if (isPosix()) fchmodSync(open, PRIVATE_FILE_MODE);
  });
  replaceFile(tmp, path);
}

function createOwnerToken(path: string): string {
  const token = newSecret();
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, PRIVATE_FILE_MODE);
  withFile(fd, (open) => {
    writeFileSync(open, `${token}\n`);
    if (isPosix()) fchmodSync(open, PRIVATE_FILE_MODE);
  });
  return token;
}

function readOwnerToken(path: string): string {
  return withFile(openRegular(path, constants.O_RDONLY), (open) => {
    const token = readFileSync(open, "utf8").trim();
    if (!TOKEN_TEXT.test(token)) {
      throw new Error(`${path} does not hold a valid owner token. Move it away and restart to make a new one.`);
    }
    if (isPosix() && (fstatSync(open).mode & GROUP_AND_OTHER_BITS) !== 0) fchmodSync(open, PRIVATE_FILE_MODE);
    return token;
  });
}

function loadOrCreateOwnerToken(path: string): string {
  try {
    return createOwnerToken(path);
  } catch (e) {
    if (errorCode(e) !== "EEXIST") throw e;
  }
  return readOwnerToken(path);
}

function parseStoredTokens(path: string): StoredToken[] {
  const text = readTextIfPresent(path);
  if (text === undefined) return [];
  const bad = (why: string) => new Error(`${path} is not a valid token list (${why})`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
  if (!Array.isArray(raw)) throw bad("expected a list");
  return raw.map((entry: Partial<StoredToken> | null) => {
    const ok =
      typeof entry?.name === "string" &&
      TOKEN_NAME.test(entry.name) &&
      typeof entry.createdAt === "string" &&
      typeof entry.hash === "string" &&
      SHA256_HEX.test(entry.hash);
    if (!ok) throw bad("an entry has a bad name, hash or time");
    return { name: entry.name!, createdAt: entry.createdAt!, hash: entry.hash!, ...(entry.device === true ? { device: true as const } : {}) };
  });
}

const sessionKey = (id: string): string => sha256(id).toString("hex");
const ITEM_STAMP_LABEL = "item-owner:";
const ITEM_STAMP_HEX = 32;
const itemStampOf = (stored: StoredToken): string => sha256(`${ITEM_STAMP_LABEL}${stored.hash}`).toString("hex").slice(0, ITEM_STAMP_HEX);

export class Auth {
  readonly ownerTokenPath: string;
  private readonly tokensPath: string;
  private readonly ownerDigest: Buffer;
  private tokens: StoredToken[];
  private sessions = new Map<string, Session>();
  private revocations = new EventEmitter().setMaxListeners(0);
  private itemStamps = new WeakMap<Principal, string>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    tightenDataDir(dataDir);
    this.ownerTokenPath = join(dataDir, OWNER_TOKEN_FILE);
    this.tokensPath = join(dataDir, TOKENS_FILE);
    this.ownerDigest = sha256(loadOrCreateOwnerToken(this.ownerTokenPath));
    this.tokens = parseStoredTokens(this.tokensPath);
  }

  authenticate(secret: string): Principal | null {
    const digest = sha256(secret);
    let found: Principal | null = sameDigest(digest, this.ownerDigest) ? { kind: "owner" } : null;
    for (const stored of this.tokens.filter((t) => !t.device)) {
      const matches = sameDigest(digest, Buffer.from(stored.hash, "hex"));
      if (matches && found === null) {
        found = { kind: "named", name: stored.name };
        this.itemStamps.set(found, itemStampOf(stored));
      }
    }
    return found;
  }

  /**
   * Shows a program that holds a token that this core knows it too, without either sending it. The
   * address and port the question came in on are part of both seals, so another program cannot
   * take the question on its own address and pass it on to the real core.
   */
  prove(nonce: string, claim: string, address: string, port: number): string | null {
    const claimed = Buffer.from(claim, "hex");
    const seal = (digest: Buffer, label: string) => createHmac("sha256", digest).update(`${label}\n${nonce}\n${address}\n${port}`).digest();
    const known = [this.ownerDigest, ...this.tokens.filter((t) => !t.device).map((t) => Buffer.from(t.hash, "hex"))].find((digest) => sameDigest(seal(digest, "claim"), claimed));
    return known ? seal(known, "core").toString("hex") : null;
  }

  itemStampOfName(name: string): string | undefined {
    const stored = this.tokens.find((t) => t.name === name);
    return stored ? itemStampOf(stored) : undefined;
  }

  itemStamp(principal: Principal): string | undefined {
    return this.itemStamps.get(principal);
  }

  listTokens(): TokenInfo[] {
    return this.tokens.filter((t) => !t.device).map(({ name, createdAt }) => ({ name, createdAt }));
  }

  /** The owner's paired phones. */
  listDevices(): TokenInfo[] {
    return this.tokens.filter((t) => t.device).map(({ name, createdAt }) => ({ name, createdAt }));
  }

  /** The owner, when the cookie is that of a phone still paired. */
  devicePrincipal(secret: string | undefined): Principal | null {
    if (!secret) return null;
    const digest = sha256(secret);
    const found = this.tokens.find((t) => t.device && sameDigest(digest, Buffer.from(t.hash, "hex")));
    const fresh = found && Date.now() < Date.parse(found.createdAt) + DEVICE_SECONDS * 1000;
    return fresh ? { kind: "owner", device: found.name } : null;
  }

  checkNewName(name: string): void {
    if (!TOKEN_NAME.test(name)) {
      throw new TokenNameError("A token name is 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit", "invalid");
    }
    const lower = name.toLowerCase();
    if (lower === RESERVED_NAME) throw new TokenNameError(`"${RESERVED_NAME}" is reserved for the owner token`, "invalid");
    if (this.tokens.some((t) => t.name.toLowerCase() === lower)) {
      throw new TokenNameError(`A token named "${name}" already exists`, "taken");
    }
  }

  createToken(name: string): CreatedToken {
    return this.keepNew(name, {});
  }

  createDevice(name: string): CreatedToken {
    return this.keepNew(name, { device: true });
  }

  private keepNew(name: string, kind: Pick<StoredToken, "device">): CreatedToken {
    this.checkNewName(name);
    const token = newSecret();
    const createdAt = new Date().toISOString();
    const next = [...this.tokens, { name, createdAt, hash: sha256(token).toString("hex"), ...kind }];
    this.saveTokens(next);
    this.tokens = next;
    return { name, createdAt, token };
  }

  revokeToken(name: string): boolean {
    const next = this.tokens.filter((t) => t.name !== name);
    if (next.length === this.tokens.length) return false;
    this.saveTokens(next);
    this.tokens = next;
    for (const [key, session] of this.sessions) {
      if (session.principal.kind === "named" && session.principal.name === name) this.sessions.delete(key);
    }
    this.revocations.emit("revoked", name);
    return true;
  }

  onRevoked(listener: (name: string) => void): () => void {
    this.revocations.on("revoked", listener);
    return () => this.revocations.off("revoked", listener);
  }

  createSession(principal: Principal): string {
    this.pruneExpiredSessions();
    this.dropOldestOf(principal);
    this.makeRoomForSession();
    const id = newSecret();
    this.sessions.set(sessionKey(id), { principal, expiresAt: Date.now() + SESSION_SECONDS * 1000 });
    return id;
  }

  sessionCount(): number {
    return this.sessions.size;
  }

  onSessionEnded(id: string, listener: () => void): () => void {
    const key = sessionKey(id);
    const handler = (ended: string) => {
      if (ended === key) listener();
    };
    this.revocations.on(SESSION_ENDED, handler);
    return () => this.revocations.off(SESSION_ENDED, handler);
  }

  sessionPrincipal(id: string | undefined): Principal | null {
    if (!id) return null;
    const key = sessionKey(id);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(key);
      return null;
    }
    return session.principal;
  }

  endSession(id: string | undefined): void {
    if (id) this.dropSession(sessionKey(id));
  }

  private dropSession(key: string): void {
    if (this.sessions.delete(key)) this.revocations.emit(SESSION_ENDED, key);
  }

  private dropOldestOf(principal: Principal): void {
    const key = principalKey(principal);
    const own = [...this.sessions].filter(([, s]) => principalKey(s.principal) === key).map(([k]) => k);
    for (const oldest of own.slice(0, Math.max(0, own.length - MAX_SESSIONS_PER_TOKEN + 1))) this.dropSession(oldest);
  }

  private makeRoomForSession(): void {
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldestNamed = [...this.sessions].find(([, s]) => s.principal.kind === "named");
      this.dropSession((oldestNamed ?? [...this.sessions][0]!)[0]);
    }
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= now) this.dropSession(key);
    }
  }

  private saveTokens(tokens: StoredToken[]): void {
    try {
      writePrivateFile(this.tokensPath, JSON.stringify(tokens, null, 2));
    } catch (e) {
      throw new TokenSaveError(this.tokensPath, e instanceof Error ? e.message : String(e));
    }
  }
}
