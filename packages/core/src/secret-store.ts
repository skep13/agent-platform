import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readTextIfPresent, writePrivateFile } from "./auth.js";
import { jailAvailable } from "./jail.js";
import { keepSecretsFromCommands, type RepairedList, type StoreList } from "./known-stores.js";
import { listProgram, ownNames, ProgramRefused, type ListedProgram } from "./listed-program.js";
import { PROJECT_ID } from "./projects.js";
import { SecretMask } from "./secret-mask.js";
import { KEY_FILE, secretsFolder, STORE_FILE, storesInUsualPlaces } from "./store-places.js";
import { isLocalName } from "./web-policy.js";

export interface SecretSettings {
  hosts: string[];
  header: string;
  programs: string[];
  env: string | null;
  projects: string[];
  jobs: string[];
  tokens: boolean;
}

export interface SecretView extends SecretSettings {
  files: ListedProgram[];
  name: string;
  createdAt: string;
}

interface StoredSecret extends SecretView {
  nonce: string;
  sealed: string;
  tag: string;
}

export interface OpenSecret extends SecretView {
  value: string;
}

export class SecretError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "unavailable" | "not_found",
  ) {
    super(message);
    this.name = "SecretError";
  }
}

export const DEFAULT_HEADER = "Authorization: Bearer {secret}";
export const NO_SANDBOX_NO_SECRETS = "This machine has no sandbox (the one macOS has, or bubblewrap on Linux), so a command could read what is stored. No secret was stored.";
export const VALUE_PLACE = "{secret}";
export const SOCKET_FOLDER_PREFIX = "socket-";
const CIPHER = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = 2;
const PRIVATE_DIR_MODE = 0o700;
const MAX_SECRETS = 50;
const MIN_VALUE_CHARS = 8;
const MAX_VALUE_CHARS = 4096;
const MAX_LISTED = 20;
const HTTPS_PORT = 443;
const MAX_PORT = 65535;
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9])(?::(\d{1,5}))?$/;
const HEADER_LINE = /^([A-Za-z][A-Za-z0-9-]{0,63}): ?([\x21-\x7e](?:[\x20-\x7e]{0,200}[\x21-\x7e])?)$/;
const HEADER_VALUE = /^[\x21-\x7e]+$/;
const PROGRAM = /^[A-Za-z0-9][\w.+-]{0,63}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const JOB_ID = /^[A-Za-z0-9-]{4,64}$/;
const SETTINGS = new Set(["value", "hosts", "header", "programs", "env", "projects", "jobs", "tokens", "trustPrograms"]);
const CONNECTION_HEADERS = new Set(["host", "connection", "content-length", "content-type", "content-encoding", "transfer-encoding", "accept", "accept-encoding", "te", "trailer", "upgrade", "expect", "range", "keep-alive", "user-agent"]);
const STEERS_A_PROGRAM = /^(PATH|HOME|SHELL|IFS|CI|LANG|TMPDIR|PWD|ENV|BASH_ENV|LD_.*|DYLD_.*|NODE_.*|PYTHON.*|PERL.*|RUBY.*|GIT_.*|ANNEX_.*)$/;
const RUNS_ANY_CODE = /^(sh|bash|dash|zsh|fish|ksh|csh|tcsh|busybox|env|xargs|sudo|doas|su|nohup|nice|timeout|time|watch|find|awk|gawk|mawk|sed|vim?|nvim|emacs|node|nodejs|deno|bun|bunx|python[\d.]*|pypy[\d.]*|perl|ruby|irb|php|lua|tclsh|osascript|pwsh|powershell|npm|npx|pnpm|pnpx|yarn|make|gmake|just|cargo|go|gradle|mvn|ant|pip[\d.]*|uv|uvx|poetry|pytest|vitest|jest|tsc|tsx|docker|podman|ssh|git|curl|wget|nc|ncat|socat|cat|tee|printenv|echo|printf|base64|xxd|od|rev|tr|rbash|jq|gojq|yq|openssl)$/i;
const runsAnyCode = (name: string): boolean => RUNS_ANY_CODE.test(name);

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const invalid = (message: string): SecretError => new SecretError(message, "invalid");

function listOf(given: unknown, what: string, read: (item: string) => string): string[] {
  if (given === undefined || given === null) return [];
  if (!Array.isArray(given) || given.some((item) => typeof item !== "string")) throw invalid(`${what} must be a list of names.`);
  const items = [...new Set((given as string[]).map((item) => item.trim()).filter(Boolean).map(read))];
  if (items.length > MAX_LISTED) throw invalid(`At most ${MAX_LISTED} ${what}.`);
  return items;
}

function hostOf(given: string): string {
  const match = HOST.exec(given.toLowerCase());
  const port = Number(match?.[2] ?? HTTPS_PORT);
  if (!match || isLocalName(match[1]!) || port < 1 || port > MAX_PORT) throw invalid(`"${given}" is not a public host name such as api.example.com, or api.example.com:8443 for another port. Give each host in full: no address, no *.`);
  return port === HTTPS_PORT ? match[1]! : `${match[1]}:${port}`;
}

const tooOpen = (name: string): string => `"${name}" runs or prints whatever it is given, so it could show the secret in a form nothing recognises. Name the one program that needs it, or list hosts instead.`;

export const trustWarning = (programs: string[]): string =>
  `${programs.join(", ")} would hold the value itself, and an agent chooses what it is asked to do. If it can print its environment, change text or start another program, the value can come out in a form nothing recognises. Listing hosts is safer: then no program holds it. If you know it does none of that, say so with trustPrograms (--trust-programs, or the box in the app).`;

function filesOf(programs: string[], isTrusted: unknown): ListedProgram[] {
  if (isTrusted !== undefined && typeof isTrusted !== "boolean") throw invalid("trustPrograms must be true or false.");
  if (!programs.length) return [];
  try {
    const files = programs.map(listProgram);
    const open = files.find((file) => ownNames(file).some(runsAnyCode));
    if (open) throw invalid(tooOpen(open.name));
    if (isTrusted !== true) throw invalid(trustWarning(programs));
    return files;
  } catch (e) {
    if (e instanceof ProgramRefused) throw invalid(e.message);
    throw e;
  }
}

function programOf(given: string): string {
  if (!PROGRAM.test(given)) throw invalid(`"${given}" is not a program name. Give the name alone, without a path.`);
  if (runsAnyCode(given)) throw invalid(tooOpen(given));
  return given;
}

const oneMatching = (pattern: RegExp, what: string) => (given: string): string => {
  if (!pattern.test(given)) throw invalid(`"${given}" is not a ${what} id.`);
  return given;
};

export function headerParts(line: string): { name: string; before: string; after: string } {
  const [, name, value] = HEADER_LINE.exec(line) ?? [];
  const at = value?.indexOf(VALUE_PLACE) ?? -1;
  if (!name || at < 0 || value!.indexOf(VALUE_PLACE, at + 1) !== -1) throw invalid(`The header must look like "${DEFAULT_HEADER}", with ${VALUE_PLACE} once.`);
  if (CONNECTION_HEADERS.has(name.toLowerCase()) || /^(proxy-|sec-)/i.test(name)) throw invalid(`The header ${name} belongs to the connection, so it cannot carry a secret.`);
  return { name, before: value!.slice(0, at), after: value!.slice(at + VALUE_PLACE.length) };
}

function envOf(given: unknown, programs: string[]): string | null {
  if (given === undefined || given === null || given === "") {
    if (programs.length) throw invalid("Say which environment variable the program reads it from, such as GH_TOKEN.");
    return null;
  }
  if (!programs.length) throw invalid("An environment variable is for a program: list the program too.");
  if (typeof given !== "string" || !ENV_NAME.test(given) || STEERS_A_PROGRAM.test(given)) throw invalid("The environment variable must be capital letters, digits and _, and not one that changes how programs run.");
  return given;
}

export function readSecretSettings(given: unknown): SecretSettings & { value: string; files: ListedProgram[] } {
  if (given === null || typeof given !== "object" || Array.isArray(given)) throw invalid("Send a JSON object with the value and who may use it.");
  const body = given as Record<string, unknown>;
  const unknown = Object.keys(body).find((key) => !SETTINGS.has(key));
  if (unknown !== undefined) throw invalid(`A secret takes ${[...SETTINGS].join(", ")}; one field was none of these.`);
  const { value, tokens = false } = body;
  if (typeof value !== "string" || value.length < MIN_VALUE_CHARS || value.length > MAX_VALUE_CHARS || value.includes("\0")) throw invalid(`The value must be ${MIN_VALUE_CHARS} to ${MAX_VALUE_CHARS} characters. A change to who may use a secret needs the value again.`);
  if (typeof tokens !== "boolean") throw invalid("tokens must be true or false.");
  const hosts = listOf(body.hosts, "hosts", hostOf);
  const programs = listOf(body.programs, "programs", programOf);
  if (!hosts.length && !programs.length) throw invalid("List a host it may be sent to, or a program it may be handed to.");
  if (hosts.length && !HEADER_VALUE.test(value)) throw invalid("A value sent to a host goes in a header, so it cannot hold spaces, line breaks or letters outside ASCII.");
  if (body.header !== undefined && typeof body.header !== "string") throw invalid("header must be text.");
  const header = body.header?.trim() || DEFAULT_HEADER;
  headerParts(header);
  const env = envOf(body.env, programs);
  return { value, hosts, header, programs, files: filesOf(programs, body.trustPrograms), env, projects: listOf(body.projects, "projects", oneMatching(PROJECT_ID, "project")), jobs: listOf(body.jobs, "jobs", oneMatching(JOB_ID, "job")), tokens };
}

const viewOf = ({ name, createdAt, hosts, header, programs, files, env, projects, jobs, tokens }: SecretView): SecretView => ({ name, createdAt, hosts, header, programs, files, env, projects, jobs, tokens });

const sealedWith = (secret: SecretView): Buffer => Buffer.from(JSON.stringify([FORMAT_VERSION, viewOf(secret)]));

function seal(key: Buffer, secret: OpenSecret): StoredSecret {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES }).setAAD(sealedWith(secret));
  const sealed = Buffer.concat([cipher.update(secret.value, "utf8"), cipher.final()]);
  return { ...viewOf(secret), nonce: nonce.toString("base64"), sealed: sealed.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function open(key: Buffer, stored: StoredSecret): OpenSecret {
  const decipher = createDecipheriv(CIPHER, key, Buffer.from(stored.nonce, "base64"), { authTagLength: TAG_BYTES });
  decipher.setAAD(sealedWith(stored)).setAuthTag(Buffer.from(stored.tag, "base64"));
  const value = Buffer.concat([decipher.update(Buffer.from(stored.sealed, "base64")), decipher.final()]).toString("utf8");
  return { ...viewOf(stored), value };
}

export interface Listing {
  list: StoreList;
  config: string | null;
}

export class SecretStore {
  readonly folder: string;
  readonly mask = new SecretMask();
  private readonly storePath: string;
  private readonly keyPath: string;
  private secrets = new Map<string, OpenSecret>();
  private damage: string | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly hasSandbox: () => boolean = jailAvailable,
    private readonly listing?: Listing,
  ) {
    this.folder = secretsFolder(dataDir);
    this.storePath = join(this.folder, STORE_FILE);
    this.keyPath = join(this.folder, KEY_FILE);
    keepSecretsFromCommands(dataDir);
    try {
      this.load();
    } catch (e) {
      this.secrets.clear();
      this.damage = `The stored secrets cannot be opened (${errorText(e)}). None can be used, and nothing was changed. Put back ${this.folder} as it was, or move it away and store them again.`;
    }
    if (this.secrets.size) this.listAgain();
  }

  get problem(): string | null {
    if (this.damage) return this.damage;
    return this.secrets.size && !this.hasSandbox() ? "This machine has no sandbox any more, so no secret can be used and no command runs until it is back or the secrets are removed." : null;
  }

  get canStore(): boolean {
    return this.damage === null && this.hasSandbox();
  }

  get listProblem(): string | null {
    return this.listing?.list.problem ?? null;
  }

  repairList(): RepairedList {
    if (!this.listing) throw new SecretError("This server keeps no list of stores.", "unavailable");
    const own = this.secrets.size || this.damage !== null ? [{ dataDir: this.dataDir, config: this.listing.config }] : [];
    try {
      return this.listing.list.repair([...own, ...storesInUsualPlaces()]);
    } catch (e) {
      throw new SecretError(`The list of stores could not be repaired (${errorText(e)}). Until it is, no command of an agent runs.`, "unavailable");
    }
  }

  private load(): void {
    if (!existsSync(this.folder)) return;
    this.makeFolder();
    for (const entry of readdirSync(this.folder)) if (entry.startsWith(SOCKET_FOLDER_PREFIX)) rmSync(join(this.folder, entry), { recursive: true, force: true });
    const text = readTextIfPresent(this.storePath);
    if (text === undefined) return;
    const stored = JSON.parse(text) as { version?: number; secrets?: StoredSecret[] };
    if (stored.version !== FORMAT_VERSION || !Array.isArray(stored.secrets)) throw new Error("it is not a list this version knows");
    const key = this.readKey();
    if (!key) throw new Error("its key is missing");
    for (const entry of stored.secrets) this.remember(this.opened(key, entry));
  }

  private opened(key: Buffer, entry: StoredSecret): OpenSecret {
    try {
      return open(key, entry);
    } catch {
      throw new Error("an entry or the key was changed outside Annex");
    }
  }

  private readKey(): Buffer | null {
    const text = readTextIfPresent(this.keyPath);
    if (text === undefined) return null;
    const key = Buffer.from(text.trim(), "base64");
    if (key.length !== KEY_BYTES) throw new Error("its key is damaged");
    return key;
  }

  private makeFolder(): void {
    mkdirSync(this.folder, { recursive: true, mode: PRIVATE_DIR_MODE });
    const stat = lstatSync(this.folder);
    if (!stat.isDirectory()) throw new Error(`${this.folder} is not a plain folder`);
    if (process.getuid && stat.uid !== process.getuid()) throw new Error(`${this.folder} belongs to another account`);
    chmodSync(this.folder, PRIVATE_DIR_MODE);
  }

  private makeKey(): Buffer {
    const key = randomBytes(KEY_BYTES);
    writePrivateFile(this.keyPath, `${key.toString("base64")}\n`);
    return key;
  }

  private listAgain(): void {
    try {
      this.tellOtherPrograms();
    } catch (e) {
      console.warn(`The secret store in ${this.folder} is not on the list the terminal programs look in (${errorText(e)}), so annex-chat and annex-code may not keep it from an agent.`);
    }
  }

  private tellOtherPrograms(): void {
    this.listing?.list.add({ dataDir: this.dataDir, config: this.listing.config });
  }

  private remember(secret: OpenSecret): void {
    this.secrets.set(secret.name, secret);
    this.mask.add(secret);
  }

  private save(secrets: OpenSecret[]): void {
    if (!secrets.length) return rmSync(this.storePath, { force: true });
    this.makeFolder();
    const key = this.readKey() ?? this.makeKey();
    writePrivateFile(this.storePath, JSON.stringify({ version: FORMAT_VERSION, secrets: secrets.map((secret) => seal(key, secret)) }, null, 2));
  }

  list(): SecretView[] {
    return [...this.secrets.values()].map(viewOf).sort((a, b) => a.name.localeCompare(b.name));
  }

  open(name: string): OpenSecret | null {
    return this.problem ? null : (this.secrets.get(name) ?? null);
  }

  checked(name: string, given: unknown): OpenSecret {
    if (this.damage) throw new SecretError(this.damage, "unavailable");
    if (!this.hasSandbox()) throw new SecretError(NO_SANDBOX_NO_SECRETS, "unavailable");
    if (!NAME.test(name)) throw invalid("A secret's name is 1 to 40 small letters, digits and dashes, starting with a letter or digit.");
    const secret: OpenSecret = { ...readSecretSettings(given), name, createdAt: new Date().toISOString() };
    if (!this.secrets.has(name) && this.secrets.size >= MAX_SECRETS) throw invalid(`At most ${MAX_SECRETS} secrets.`);
    return secret;
  }

  set(name: string, given: unknown): SecretView {
    const secret = this.checked(name, given);
    const others = [...this.secrets.values()].filter((other) => other.name !== name);
    try {
      this.tellOtherPrograms();
    } catch (e) {
      throw new SecretError(`The store could not be added to the list the terminal programs look in (${errorText(e)}), so they could not keep it from an agent. No secret was stored.`, "unavailable");
    }
    this.save([...others, secret]);
    this.remember(secret);
    return viewOf(secret);
  }

  remove(name: string): void {
    if (this.damage) throw new SecretError(this.damage, "unavailable");
    if (!this.secrets.has(name)) throw new SecretError("No such secret.", "not_found");
    this.save([...this.secrets.values()].filter((other) => other.name !== name));
    this.secrets.delete(name);
  }
}
