import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const OWNER_TOKEN_BYTES = 32;
export const OWNER_TOKEN_FILE = "owner-token";
export const TOKENS_FILE = "tokens.json";
export const SESSION_COOKIE = "annex_session";
export const SESSION_SECONDS = 7 * 24 * 60 * 60;

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const GROUP_AND_OTHER_BITS = 0o077;
const TOKEN_TEXT = /^[A-Za-z0-9_-]{43,}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const TOKEN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED_NAME = "owner";

export type Principal = { kind: "owner" } | { kind: "named"; name: string };

export interface TokenInfo {
  name: string;
  createdAt: string;
}

export interface CreatedToken extends TokenInfo {
  token: string;
}

interface StoredToken extends TokenInfo {
  hash: string;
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

const isPosix = () => process.platform !== "win32";

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

const sameDigest = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

const newSecret = (): string => randomBytes(OWNER_TOKEN_BYTES).toString("base64url");

function writePrivateFile(path: string, content: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content, { mode: PRIVATE_FILE_MODE });
  if (isPosix()) chmodSync(tmp, PRIVATE_FILE_MODE);
  renameSync(tmp, path);
}

function loadOrCreateOwnerToken(path: string): string {
  if (!existsSync(path)) {
    const token = newSecret();
    try {
      writeFileSync(path, `${token}\n`, { mode: PRIVATE_FILE_MODE, flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return loadOrCreateOwnerToken(path);
    }
    if (isPosix()) chmodSync(path, PRIVATE_FILE_MODE);
    return token;
  }
  const token = readFileSync(path, "utf8").trim();
  if (!TOKEN_TEXT.test(token)) {
    throw new Error(`${path} does not hold a valid owner token. Move it away and restart to make a new one.`);
  }
  if (isPosix() && (statSync(path).mode & GROUP_AND_OTHER_BITS) !== 0) chmodSync(path, PRIVATE_FILE_MODE);
  return token;
}

function parseStoredTokens(path: string): StoredToken[] {
  if (!existsSync(path)) return [];
  const bad = (why: string) => new Error(`${path} is not a valid token list (${why})`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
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
    return { name: entry.name!, createdAt: entry.createdAt!, hash: entry.hash! };
  });
}

export class Auth {
  readonly ownerTokenPath: string;
  private readonly tokensPath: string;
  private readonly ownerDigest: Buffer;
  private tokens: StoredToken[];
  private sessions = new Map<string, Session>();
  private revocations = new EventEmitter();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    this.ownerTokenPath = join(dataDir, OWNER_TOKEN_FILE);
    this.tokensPath = join(dataDir, TOKENS_FILE);
    this.ownerDigest = sha256(loadOrCreateOwnerToken(this.ownerTokenPath));
    this.tokens = parseStoredTokens(this.tokensPath);
  }

  authenticate(secret: string): Principal | null {
    const digest = sha256(secret);
    let found: Principal | null = sameDigest(digest, this.ownerDigest) ? { kind: "owner" } : null;
    for (const stored of this.tokens) {
      const matches = sameDigest(digest, Buffer.from(stored.hash, "hex"));
      if (matches && found === null) found = { kind: "named", name: stored.name };
    }
    return found;
  }

  listTokens(): TokenInfo[] {
    return this.tokens.map(({ name, createdAt }) => ({ name, createdAt }));
  }

  createToken(name: string): CreatedToken {
    if (!TOKEN_NAME.test(name)) {
      throw new TokenNameError("A token name is 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit", "invalid");
    }
    const lower = name.toLowerCase();
    if (lower === RESERVED_NAME) throw new TokenNameError(`"${RESERVED_NAME}" is reserved for the owner token`, "invalid");
    if (this.tokens.some((t) => t.name.toLowerCase() === lower)) {
      throw new TokenNameError(`A token named "${name}" already exists`, "taken");
    }
    const token = newSecret();
    const createdAt = new Date().toISOString();
    this.tokens = [...this.tokens, { name, createdAt, hash: sha256(token).toString("hex") }];
    this.saveTokens();
    return { name, createdAt, token };
  }

  revokeToken(name: string): boolean {
    const before = this.tokens.length;
    this.tokens = this.tokens.filter((t) => t.name !== name);
    if (this.tokens.length === before) return false;
    this.saveTokens();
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
    const id = newSecret();
    this.sessions.set(sha256(id).toString("hex"), { principal, expiresAt: Date.now() + SESSION_SECONDS * 1000 });
    return id;
  }

  sessionPrincipal(id: string | undefined): Principal | null {
    if (!id) return null;
    const key = sha256(id).toString("hex");
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(key);
      return null;
    }
    return session.principal;
  }

  endSession(id: string | undefined): void {
    if (id) this.sessions.delete(sha256(id).toString("hex"));
  }

  private saveTokens(): void {
    writePrivateFile(this.tokensPath, JSON.stringify(this.tokens, null, 2));
  }
}
