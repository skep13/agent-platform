import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";
import { BROWSER_VIEW, BrowserError, NOTE_PASSWORD_FIELDS } from "./browser.js";
import { helperFolders, HELPER_LANGUAGE } from "./helpers.js";
import { commandsNeedShield, shield, type Shielded } from "./jail.js";
import { JobBrowserGate, type SendingRequest } from "./job-browser-gate.js";
import { memoryOfTree, workOfTree } from "./job-browser-memory.js";
import { clickOn, factsOf, HELD_PASSWORDS, READ_PAGE, scrollBy, typeInto, wholePage, wholeText, type ActOutcome, type Control, type FormSend, type RawLook, type ReadPage } from "./job-browser-page.js";
import { SeenPasswords } from "./job-browser-passwords.js";
import { holdsStored, notChecked, PICTURE_OF_A_SECRET, PictureRefused, type HideStored, type PageSnapshot } from "./job-browser-picture.js";
import { PipeReader } from "./job-browser-pipe.js";
import { placeOf, type AddressRules, type JobBrowserAccess, type JobBrowserSettings, type Place } from "./job-browser-policy.js";
import { oneLineEnd, opensAsShown, passwordDigest, sendsAsShown, withoutSecrets } from "./job-browser-sends.js";
import { addressWords, fromPage, pageView } from "./job-browser-words.js";
import { descendantsOf, processTable } from "./process-tree.js";
import { noteUnshielded } from "./running.js";
import type { Lookup } from "./web-policy.js";

const BYTES_PER_MB = 1024 * 1024;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;
const DEVTOOLS_IN = 3;
const DEVTOOLS_OUT = 4;
const TIMES = { callMs: 20_000, loadMs: 20_000, pictureCheckMs: 10_000 };
const LOAD_CHECK_MS = 150;
const SETTLE_MS = 400;
const SETTLE_AFTER_STEP_MS = 800;
const MAX_QUESTIONS_PER_STEP = 5;
const PASSWORDS_WAIT_MS = 1_500;
const MAX_FRAMES_READ = 50;
const MAX_NOTES = 10;
const MAX_NEWS_ADDRESS_CHARS = 1_000;
const MAX_TITLE_CHARS = 200;
const MAX_TEXT_CHARS = 12_000;
const MAX_ERROR_CHARS = 300;
const EXIT_WAIT_MS = 5_000;
const EXIT_CHECK_MS = 25;
const MEMORY_CHECK_MS = 1_000;
const MAX_TABS = 5;
const PICTURE_QUALITY = 75;
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
const SHORT_FOLDER = "ab-";
const SHORT_LINK = "tmp";
const WORLD = "job-browser";
const BLANK = "about:blank";
const PAGE = "page";
const NO_CHROME = "No Chrome or Chromium was found on the machine the core runs on. Install one, or set ANNEX_BROWSER to its path.";

const QUIET_FEATURES = "PreconnectToSearch,NetworkTimeServiceQuerying,OptimizationHints,MediaRouter,DialMediaRouteProvider,Translate,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,AimEnabled";
const OWN_SETTINGS = {
  policy: { url_blocklist: ["*"], url_allowlist: ["http://*", "https://*", "about:*", "data:*", "blob:*"] },
  safebrowsing: { enabled: false, enhanced: false },
  alternate_error_pages: { enabled: false },
};
const NOT_BEHIND_THE_SHIELD = "Chrome can't start behind the shield on this computer, and while a secret is stored it may not run without it. Macs, and Ubuntu with its AppArmor rules, don't allow Chrome's own sandbox there. Remove the stored secret to use the browser";
const CLOSED_FOR_A_SECRET = "a secret was stored after it started, and only a browser behind the shield may go on";
const NOWHERE = "http://127.0.0.1:9";

const chromeArgs = (profile: string, gatePort: number, gatePin: string): string[] => [
  "--headless=new",
  "--remote-debugging-pipe",
  `--user-data-dir=${profile}`,
  `--window-size=${BROWSER_VIEW.width},${BROWSER_VIEW.height}`,
  `--proxy-server=http://127.0.0.1:${gatePort}`,
  "--proxy-bypass-list=<-loopback>",
  `--ignore-certificate-errors-spki-list=${gatePin}`,
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-pings",
  "--deny-permission-prompts",
  "--disable-background-networking",
  "--disable-breakpad",
  "--disable-client-side-phishing-detection",
  "--disable-component-extensions-with-background-pages",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-domain-reliability",
  "--disable-extensions",
  "--disable-field-trial-config",
  "--disable-search-engine-choice-screen",
  "--disable-sync",
  `--disable-features=${QUIET_FEATURES}`,
  `--gaia-url=${NOWHERE}`,
  `--google-url=${NOWHERE}`,
  `--google-apis-url=${NOWHERE}`,
  "--metrics-recording-only",
  "--password-store=basic",
  "--use-mock-keychain",
  BLANK,
];

const PASSED_ENV = ["PATH", "LANG", "SystemRoot", "SystemDrive", "ProgramFiles", "ProgramData", "windir"];

function chromeEnv(profile: string): NodeJS.ProcessEnv {
  const passed = PASSED_ENV.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]]));
  return { ...Object.fromEntries(passed), HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, TMPDIR: shortFolderOf(profile) ?? profile, TEMP: profile, TMP: profile };
}

function shieldedEnv(profile: string, { env }: Shielded): NodeJS.ProcessEnv {
  return { ...chromeEnv(profile), PATH: helperFolders().join(delimiter), LANG: HELPER_LANGUAGE, ...env, HOME: profile };
}

export type JobBrowserNews = { phase: "page"; address: string; title: string } | { phase: "closed"; reason: string; pages: number; bytes: number };

export interface JobBrowserOptions {
  chrome: string | undefined;
  profiles: string;
  access: JobBrowserAccess;
  limits: Omit<JobBrowserSettings, "enabled">;
  corePort?: number;
  onNews?: (news: JobBrowserNews) => void;
  lookup?: Lookup;
  rules?: AddressRules;
  trusted?: string;
  asksEveryAddress?: () => boolean;
  hidesStored?: () => HideStored | undefined;
}

export type AskToSend = (request: SendingRequest, isRead: (value: string) => boolean) => Promise<boolean>;

export interface Note {
  say: string;
  pageWords?: string;
}

export interface Look {
  address: string;
  control: Control;
  passwords: Set<string>;
}

interface HeldPasswords {
  digests: Set<string>;
  isWhole: boolean;
}

interface FrameTree {
  frame: { id: string };
  childFrames?: FrameTree[];
}

interface Zone {
  context: string;
  home?: string;
}

interface Step {
  ask: AskToSend;
  shown?: FormSend;
  questions: number;
  isLeaving: boolean;
  valuesRead: Set<string>;
  lastAnswer: Promise<unknown>;
}

interface Tab {
  target: string;
  session: string;
  home?: string;
  passed: Set<string>;
  world?: number;
}

interface TargetInfo {
  targetId: string;
  type: string;
  browserContextId?: string;
}

interface Attached {
  sessionId: string;
  targetInfo: TargetInfo;
}

interface Waiter {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Message {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
}

interface PausedRequest {
  requestId: string;
  frameId: string;
  resourceType: string;
  redirectedRequestId?: string;
  request: { url: string; method: string; headers: Record<string, string> };
}

export function addressKey(address: string): string {
  const url = new URL(address);
  url.hash = "";
  return url.href;
}

const WINDOWS_OWN_FOLDER = join("AppData", "Local");
const fontListOf = (profiles: string): string => join(profiles, "fonts");

function newProfile(profiles: string): string {
  mkdirSync(profiles, { recursive: true, mode: 0o700 });
  const profile = mkdtempSync(join(profiles, "profile-"));
  if (process.platform === "win32") mkdirSync(join(profile, WINDOWS_OWN_FOLDER), { recursive: true });
  else symlinkSync(mkdtempSync(join(tmpdir(), SHORT_FOLDER)), join(profile, SHORT_LINK));
  mkdirSync(join(profile, "Default"), { mode: 0o700 });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(OWN_SETTINGS), { mode: 0o600 });
  if (process.platform === "linux") shareFontList(profile, fontListOf(profiles));
  return profile;
}

function shortFolderOf(profile: string): string | undefined {
  try {
    const folder = readlinkSync(join(profile, SHORT_LINK));
    return dirname(folder) === tmpdir() && basename(folder).startsWith(SHORT_FOLDER) ? folder : undefined;
  } catch {
    return undefined;
  }
}

function removeProfile(profile: string): void {
  const short = shortFolderOf(profile);
  if (short) rmSync(short, REMOVE);
  rmSync(profile, REMOVE);
}

export function clearProfiles(profiles: string): void {
  if (!existsSync(profiles)) return;
  for (const name of readdirSync(profiles)) removeProfile(join(profiles, name));
  rmSync(profiles, REMOVE);
}

function shareFontList(profile: string, fonts: string): void {
  mkdirSync(fonts, { recursive: true, mode: 0o700 });
  mkdirSync(join(profile, ".cache"), { mode: 0o700 });
  symlinkSync(fonts, join(profile, ".cache", "fontconfig"));
}

const LEAST_WORK_OF_A_START = 0.01;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class JobBrowser {
  readonly visited = new Map<string, string>();
  readonly passwords = new SeenPasswords();
  private gate: JobBrowserGate;
  private times = TIMES;
  private proc: ChildProcess | undefined;
  private profile: string | undefined;
  private shielded: Shielded | undefined;
  private toChrome: Writable | undefined;
  private starting: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private over = new AbortController();
  private ended: string | undefined;
  private next = 1;
  private waiting = new Map<number, Waiter>();
  private tabs: Tab[] = [];
  private zone: Zone | undefined;
  private notes: Note[] = [];
  private attaching = 0;
  private going: string | undefined;
  private step: Step | undefined;
  private asking = 0;
  private isLaunching = false;
  private workMs = 0;
  private pages = 0;
  private msLeft: number;
  private clock: { timer: NodeJS.Timeout; since: number } | undefined;
  private memoryTimer: NodeJS.Timeout | undefined;
  private lastNews = "";
  private watched: Promise<Buffer> | undefined;

  constructor(private options: JobBrowserOptions) {
    this.msLeft = options.limits.minutes * MS_PER_MINUTE;
    this.gate = new JobBrowserGate({
      access: options.access,
      maxBytes: options.limits.megabytes * BYTES_PER_MB,
      digestAllowed: (request) => this.digestAllowed(request),
      onOverLimit: () => this.end(`it moved more than ${options.limits.megabytes} MB, the limit for one job`),
      ...(options.corePort === undefined ? {} : { corePort: options.corePort }),
      ...(options.lookup ? { lookup: options.lookup } : {}),
      ...(options.rules ? { rules: options.rules } : {}),
      ...(options.trusted ? { trusted: options.trusted } : {}),
    });
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  get isRunning(): boolean {
    return this.toChrome !== undefined && this.ended === undefined;
  }

  get bytes(): number {
    return this.gate.bytes;
  }

  placeOf(address: string): Place | null {
    return placeOf(this.options.access, new URL(address));
  }

  asksEveryAddress(): boolean {
    return this.options.asksEveryAddress?.() ?? false;
  }

  takeNotes(): Note[] {
    const refused = [...new Set(this.gate.takeRefusals())];
    const notes: Note[] = [...this.notes.splice(0), ...(refused.length ? [{ say: "The gate refused some of what the page asked for.", pageWords: refused.join(", ") }] : [])];
    return notes.map(({ say, pageWords }) => ({ say, ...(pageWords === undefined ? {} : { pageWords: this.passwords.hide(pageWords) }) }));
  }

  wordsOfAddress(address: string): string {
    return addressWords(address, pageView(this.passwords));
  }

  private note(say: string, pageWords?: string): void {
    const isKnown = this.notes.some((one) => one.say === say && one.pageWords === pageWords);
    if (!isKnown && this.notes.length < MAX_NOTES) this.notes.push({ say, ...(pageWords === undefined ? {} : { pageWords }) });
  }

  async open(address: string): Promise<ReadPage> {
    await this.start(address);
    this.going = addressKey(address);
    try {
      const answer = await this.send<{ errorText?: string }>("Page.navigate", { url: address }, this.tab.session);
      if (answer.errorText) throw new BrowserError(`Could not open that page: ${answer.errorText}.`);
      const page = await this.read();
      this.visited.set(this.going, page.title);
      return page;
    } finally {
      this.going = undefined;
    }
  }

  async read(): Promise<ReadPage> {
    this.mustRun();
    await this.settle();
    return this.readNow();
  }

  private async readNow(): Promise<ReadPage> {
    const raw = await this.readAgain<ReadPage>(READ_PAGE);
    if (!/^https?:/.test(raw.address)) throw new BrowserError("No page is open. Open one with browser_open.");
    await this.passwordsNow();
    const page = { ...raw, title: fromPage(this.passwords.hide(raw.title, MAX_TITLE_CHARS), MAX_TITLE_CHARS), text: fromPage(this.passwords.hide(raw.text, MAX_TEXT_CHARS), MAX_TEXT_CHARS, "lines") };
    this.visited.set(addressKey(page.address), page.title);
    this.tell({ phase: "page", address: fromPage(this.wordsOfAddress(page.address), MAX_NEWS_ADDRESS_CHARS), title: page.title });
    return page;
  }

  async look(n: number, isSending: boolean): Promise<Look> {
    this.mustRun();
    const { tab } = this;
    const found = await this.evaluate<RawLook | null>(tab, factsOf(n, isSending));
    if (!found) throw new BrowserError(`There is no control ${n} on the page now. Read the page again.`);
    const control = withoutSecrets(found.control);
    if (control.sends) control.sends.hasCookies = await this.hasCookiesFor(control.sends.address, tab);
    return { address: found.address, control, passwords: (await this.passwordsNow()).digests };
  }

  private async hasCookiesFor(address: string, tab: Tab): Promise<boolean> {
    if (!/^https?:/.test(address)) return false;
    const { cookies } = await this.send<{ cookies: unknown[] }>("Network.getCookies", { urls: [address] }, tab.session);
    return cookies.length > 0;
  }

  private async passwordsNow(): Promise<HeldPasswords> {
    const held: HeldPasswords = { digests: new Set(), isWhole: true };
    const isRead = await Promise.race([Promise.all(this.tabs.map((tab) => this.notePasswordsOf(tab, held))).then(() => true, () => false), pause(PASSWORDS_WAIT_MS).then(() => false)]);
    return { ...held, isWhole: isRead && held.isWhole };
  }

  private async notePasswordsOf(tab: Tab, held: HeldPasswords): Promise<void> {
    const { frameTree } = await this.send<{ frameTree: FrameTree }>("Page.getFrameTree", {}, tab.session);
    const frames = framesIn(frameTree);
    if (frames.length > MAX_FRAMES_READ) held.isWhole = false;
    for (const frameId of frames.slice(0, MAX_FRAMES_READ)) {
      const passwords = await this.passwordsIn(tab, frameId).catch(() => undefined);
      if (!passwords) held.isWhole = false;
      this.passwords.add(passwords ?? []);
      for (const password of passwords ?? []) held.digests.add(passwordDigest(password));
    }
  }

  private async passwordsIn(tab: Tab, frameId: string): Promise<string[]> {
    const { executionContextId } = await this.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId, worldName: WORLD }, tab.session);
    return this.evaluateIn<string[]>(tab, executionContextId, HELD_PASSWORDS);
  }

  async click(n: number, ask: AskToSend, shown?: FormSend): Promise<ReadPage> {
    return this.act(clickOn(n), ask, shown);
  }

  async type(n: number, text: string, submit: boolean, ask: AskToSend, shown?: FormSend): Promise<ReadPage> {
    return this.act(typeInto(n, text, submit), ask, shown);
  }

  private async act(script: string, ask: AskToSend, shown?: FormSend): Promise<ReadPage> {
    this.mustRun();
    const tab = this.tab;
    const step: Step = { ask, questions: 0, isLeaving: false, valuesRead: new Set(), lastAnswer: Promise.resolve(), ...(shown ? { shown } : {}) };
    this.step = step;
    try {
      const outcome = await this.evaluate<ActOutcome>(tab, script).then((done) => {
        if (done.ok && done.read) this.passwords.add(done.read.passwords);
        if (done.ok && done.read) step.valuesRead = new Set(done.read.values.map(oneLineEnd));
        return done;
      }).catch((e: unknown): ActOutcome => {
        if (leftThePage(e)) return { ok: true };
        throw e;
      });
      if (!outcome.ok) throw new BrowserError(OUTCOME_WORDS[outcome.why]);
      if (outcome.needsEnter) await this.pressEnter(tab);
      await this.settle(SETTLE_AFTER_STEP_MS);
    } finally {
      this.step = undefined;
    }
    this.mustRun();
    return this.readNow();
  }

  private async digestAllowed(request: SendingRequest): Promise<string | null> {
    const { step } = this;
    if (step?.shown && sendsAsShown(step.shown, request)) {
      delete step.shown;
      return request.digest;
    }
    const [method, address] = [this.passwords.hide(request.method), this.wordsOfAddress(request.address)];
    if (!step || ++step.questions > MAX_QUESTIONS_PER_STEP) {
      this.note(`Something in the browser tried to send with ${method} ${step ? "too many times in one step" : "without a step the owner allowed"}, which was refused.`, address);
      return null;
    }
    this.asking++;
    const answer = step.lastAnswer.then(async () => step.ask(request, await this.whatIsRead(step)));
    step.lastAnswer = answer.catch(() => undefined);
    try {
      const isAllowed = await answer;
      if (!isAllowed) this.note(`The owner did not allow the page to send with ${method}, so it was not sent.`, address);
      return isAllowed ? request.digest : null;
    } catch (e) {
      this.note(`The page tried to send with ${method}, which was refused: ${e instanceof BrowserError ? e.message : "the owner could not be asked."}`, address);
      return null;
    } finally {
      this.asking--;
      for (const { timer } of this.waiting.values()) timer.refresh();
    }
  }

  private async whatIsRead({ isLeaving, valuesRead }: Step): Promise<(value: string) => boolean> {
    if (isLeaving) return (value) => valuesRead.has(oneLineEnd(value));
    const { isWhole } = await this.passwordsNow();
    return () => isWhole;
  }

  async scroll(screens: number): Promise<ReadPage> {
    this.mustRun();
    await this.evaluate(this.tab, scrollBy(screens));
    return this.read();
  }

  async picture(format: "jpeg" | "png" = "jpeg"): Promise<Buffer> {
    this.mustRun();
    const { tab } = this;
    const hide = this.options.hidesStored?.();
    if (!hide) return this.capture(tab, format);
    const deadline = Date.now() + this.times.pictureCheckMs;
    await this.mustHoldNothingStored(tab, hide, deadline);
    const picture = await this.capture(tab, format);
    await this.mustHoldNothingStored(tab, hide, deadline);
    return picture;
  }

  livePicture(): Promise<Buffer> {
    return (this.watched ??= this.picture().finally(() => (this.watched = undefined)));
  }

  private async capture({ session }: Tab, format: "jpeg" | "png"): Promise<Buffer> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format, ...(format === "jpeg" ? { quality: PICTURE_QUALITY } : {}) }, session);
    return Buffer.from(data, "base64");
  }

  private async mustHoldNothingStored(tab: Tab, hide: HideStored, deadline: number): Promise<void> {
    const tooSlow = new PictureRefused(notChecked(`it took longer than ${this.times.pictureCheckMs / MS_PER_SECOND} seconds`));
    const mustGoOn = (): void => {
      if (Date.now() >= deadline) throw tooSlow;
    };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(tooSlow), Math.max(0, deadline - Date.now()))));
    try {
      if (await Promise.race([this.holdsStoredNow(tab, hide, mustGoOn), late])) throw new PictureRefused(PICTURE_OF_A_SECRET);
    } catch (e) {
      this.mustRun();
      throw e instanceof PictureRefused || !(e instanceof BrowserError) ? e : new PictureRefused(notChecked(`a part of it could not be read (${e.message})`));
    } finally {
      clearTimeout(timer);
    }
  }

  private async holdsStoredNow({ session }: Tab, hide: HideStored, mustGoOn: () => void): Promise<boolean> {
    if (await holdsStored(await this.snapshotOf(session), hide, mustGoOn)) return true;
    for (const targetId of await this.framesFromElsewhere()) {
      const snapshot = await this.snapshotOfFrame(targetId);
      if (snapshot && (await holdsStored(snapshot, hide, mustGoOn))) return true;
    }
    return false;
  }

  private snapshotOf(session: string): Promise<PageSnapshot> {
    return this.send<PageSnapshot>("DOMSnapshot.captureSnapshot", { computedStyles: [] }, session);
  }

  private async framesFromElsewhere(): Promise<string[]> {
    const { targetInfos } = await this.send<{ targetInfos: TargetInfo[] }>("Target.getTargets", { filter: [{ type: "iframe" }] });
    return targetInfos.filter(({ browserContextId }) => browserContextId === this.zone?.context).map(({ targetId }) => targetId);
  }

  private async snapshotOfFrame(targetId: string): Promise<PageSnapshot | undefined> {
    try {
      const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      try {
        return await this.snapshotOf(sessionId);
      } finally {
        void this.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      }
    } catch (e) {
      if ((await this.framesFromElsewhere()).includes(targetId)) throw e;
      return undefined;
    }
  }

  async source(as: "text" | "html", maxChars: number): Promise<string> {
    this.mustRun();
    return this.readAgain<string>(as === "html" ? wholePage(maxChars) : wholeText(maxChars));
  }

  async whileOwnerDecides<T>(decide: (until: AbortSignal) => Promise<T>): Promise<T> {
    this.mustNotHaveEnded();
    this.stopClock();
    try {
      return await decide(this.over.signal);
    } finally {
      if (this.isRunning) this.startClock();
    }
  }

  close(): Promise<void> {
    this.ended ??= "the job's work is over";
    return this.shutDown();
  }

  private end(reason: string): void {
    if (this.ended !== undefined) return;
    this.ended = reason;
    this.tell({ phase: "closed", reason, pages: this.pages, bytes: this.gate.bytes });
    void this.shutDown();
  }

  private get tab(): Tab {
    const tab = this.tabs.at(-1);
    if (!tab) throw new BrowserError("The page closed itself. Open another with browser_open.");
    return tab;
  }

  private mustNotHaveEnded(): void {
    if (this.proc && !this.shielded && this.ended === undefined && commandsNeedShield()) this.end(CLOSED_FOR_A_SECRET);
    if (this.ended !== undefined) throw new BrowserError(`The browser was closed: ${this.ended}.`);
  }

  private mustRun(): void {
    this.mustNotHaveEnded();
    if (!this.toChrome) throw new BrowserError("No page is open. Open one with browser_open.");
  }

  private tell(news: JobBrowserNews): void {
    // A page being read when it closed would come after the news that it closed.
    if (news.phase === "page" && this.ended !== undefined) return;
    const said = JSON.stringify(news);
    if (said === this.lastNews) return;
    this.lastNews = said;
    this.options.onNews?.(news);
  }

  private async start(address: string): Promise<void> {
    this.mustNotHaveEnded();
    if (!this.toChrome) await (this.starting ??= this.launchOrEnd());
    await this.enter(this.placeOf(address) === "local" ? new URL(address).origin : undefined);
    if (this.tabs.length) return;
    await this.send("Target.createTarget", { url: BLANK, browserContextId: this.zone!.context });
    await this.firstTab();
  }

  private async enter(home: string | undefined): Promise<void> {
    if (this.zone && this.zone.home === home) return;
    await this.leave();
    const { browserContextId: context } = await this.send<{ browserContextId: string }>("Target.createBrowserContext");
    this.zone = { context, ...(home === undefined ? {} : { home }) };
    await this.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: context });
  }

  private async leave(): Promise<void> {
    if (!this.zone) return;
    const { context } = this.zone;
    this.zone = undefined;
    this.tabs = [];
    this.gate.dropTickets();
    await this.send("Target.disposeBrowserContext", { browserContextId: context });
  }

  private async launchOrEnd(): Promise<void> {
    try {
      await this.launch();
    } catch (e) {
      this.end(`Chrome did not start (${e instanceof Error ? e.message : String(e)})`);
      throw e;
    }
  }

  private async launch(): Promise<void> {
    if (!this.options.chrome) throw new BrowserError(NO_CHROME);
    const port = await this.gate.listen().catch((e: unknown) => {
      this.mustNotHaveEnded();
      throw e;
    });
    this.mustNotHaveEnded();
    this.profile = newProfile(this.options.profiles);
    const args = chromeArgs(this.profile, port, this.gate.certificatePin);
    this.shielded = commandsNeedShield() ? shield(this.options.chrome, args, null, { writes: [this.profile, fontListOf(this.options.profiles)] }) : undefined;
    this.proc = spawn(this.shielded?.file ?? this.options.chrome, this.shielded?.args ?? args, {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: this.shielded ? shieldedEnv(this.profile, this.shielded) : chromeEnv(this.profile),
      cwd: this.profile,
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const { proc } = this;
    if (!this.shielded) noteUnshielded("a job's browser", proc, () => this.end(CLOSED_FOR_A_SECRET));
    proc.once("error", (e) => this.end(`Chrome did not start (${e.message})`));
    proc.once("exit", () => this.endedByItself());
    this.toChrome = proc.stdio[DEVTOOLS_IN] as Writable;
    this.toChrome.on("error", () => this.endedByItself());
    this.listen(proc.stdio[DEVTOOLS_OUT] as Readable);
    this.startClock();
    this.memoryTimer = setInterval(() => void this.checkMemory(), MEMORY_CHECK_MS);
    this.isLaunching = true;
    await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: PAGE }, { exclude: true }] });
    this.isLaunching = false;
    this.gate.open();
  }

  private async firstTab(): Promise<void> {
    let deadline = Date.now() + this.times.callMs;
    while (!this.tabs.length) {
      this.mustRun();
      if (this.attaching) deadline = Date.now() + this.times.callMs;
      if (Date.now() > deadline) throw new BrowserError("Chrome opened no page.");
      await pause(LOAD_CHECK_MS);
    }
  }

  private endedByItself(): void {
    this.end(this.isLaunching && this.shielded ? NOT_BEHIND_THE_SHIELD : "Chrome stopped by itself");
  }

  private startClock(): void {
    this.stopClock();
    const timer = setTimeout(() => this.end(`it was open for ${this.options.limits.minutes} minutes, the limit for one job`), this.msLeft);
    this.clock = { timer, since: Date.now() };
  }

  private stopClock(): void {
    if (!this.clock) return;
    clearTimeout(this.clock.timer);
    this.msLeft = Math.max(0, this.msLeft - (Date.now() - this.clock.since));
    this.clock = undefined;
  }

  private async checkMemory(): Promise<void> {
    const pid = this.proc?.pid;
    if (pid === undefined) return;
    const used = await memoryOfTree(pid);
    if (used > this.options.limits.memoryMB * BYTES_PER_MB) this.end(`it used more than ${this.options.limits.memoryMB} MB of memory, the limit for one job`);
  }

  private shutDown(): Promise<void> {
    return (this.closing ??= this.stopEverything());
  }

  private async stopEverything(): Promise<void> {
    this.gate.close();
    this.stopClock();
    clearInterval(this.memoryTimer);
    for (const waiter of this.waiting.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new BrowserError(`The browser was closed: ${this.ended}.`));
    }
    this.waiting.clear();
    this.tabs = [];
    const { proc } = this;
    const behindShield = this.shielded && proc?.pid !== undefined ? processesBelow(proc.pid) : [];
    if (proc && proc.pid !== undefined) {
      // Before its pipes close: Chrome ends by itself then, and Windows can no longer find the helpers it started.
      if (process.platform === "win32") await killWindowsTree(proc);
      this.toChrome?.destroy();
      (proc.stdio[DEVTOOLS_OUT] as Readable).destroy();
      if (process.platform !== "win32") signalGroup(proc, "SIGKILL");
    }
    this.over.abort();
    if (proc && proc.pid !== undefined) {
      const deadline = Date.now() + EXIT_WAIT_MS;
      while ((isTreeAlive(proc) || behindShield.some(isThere)) && Date.now() < deadline) await pause(EXIT_CHECK_MS);
    }
    this.toChrome = undefined;
    this.shielded?.done();
    if (this.profile) removeProfile(this.profile);
  }

  private listen(fromChrome: Readable): void {
    const reader = new PipeReader(
      (message) => this.receive(JSON.parse(message) as Message),
      (id) => this.answer({ id, error: { message: "Chrome's answer was too long to read" } }),
    );
    fromChrome.setEncoding("utf8");
    fromChrome.on("error", () => this.endedByItself());
    fromChrome.on("data", (chunk: string) => reader.read(chunk));
  }

  private receive(message: Message): void {
    if (message.id !== undefined) return this.answer(message);
    const params = message.params ?? {};
    const tab = this.tabs.find(({ session }) => session === message.sessionId);
    switch (message.method) {
      case "Target.attachedToTarget":
        return void this.attach(params as unknown as Attached);
      case "Target.detachedFromTarget":
        this.tabs = this.tabs.filter(({ session }) => session !== params.sessionId);
        return;
      case "Fetch.requestPaused":
        return void this.decide(message.sessionId!, params as unknown as PausedRequest);
      case "Page.javascriptDialogOpening":
        this.note(`The page showed a ${fromPage(params.type, 20)} box, which was closed without agreeing to it.`);
        return void this.send("Page.handleJavaScriptDialog", { accept: params.type === "beforeunload" }, message.sessionId).catch(() => undefined);
      case "Page.frameNavigated":
        if (tab && !(params.frame as { parentId?: string }).parentId) delete tab.world;
        return;
    }
  }

  private answer(message: Message): void {
    const waiter = this.waiting.get(message.id!);
    if (!waiter) return;
    this.waiting.delete(message.id!);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new BrowserError(fromPage(message.error.message, MAX_ERROR_CHARS)));
    else waiter.resolve(message.result);
  }

  private send<T = unknown>(method: string, params: Record<string, unknown> = {}, session?: string): Promise<T> {
    const { toChrome } = this;
    if (!toChrome || this.ended !== undefined) return Promise.reject(new BrowserError(`The browser was closed: ${this.ended ?? "it is not running"}.`));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = { resolve: resolve as (value: unknown) => void, reject, timer: setTimeout(() => void giveUp(), this.times.callMs) };
      const giveUp = async () => {
        const mayGoOn = this.asking > 0 || (this.isLaunching && (await this.hasWorked()));
        if (!this.waiting.has(id)) return;
        if (mayGoOn) return void waiter.timer.refresh();
        this.waiting.delete(id);
        reject(new BrowserError(`Chrome did not answer ${method}.`));
      };
      this.waiting.set(id, waiter);
      toChrome.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    });
  }

  private async hasWorked(): Promise<boolean> {
    const before = this.workMs;
    this.workMs = this.proc?.pid === undefined ? 0 : await workOfTree(this.proc.pid);
    return this.workMs - before >= this.times.callMs * LEAST_WORK_OF_A_START;
  }

  private async attach({ sessionId, targetInfo }: Attached): Promise<void> {
    const { zone } = this;
    if (targetInfo.type !== PAGE) return;
    if (!zone || targetInfo.browserContextId !== zone.context) return;
    const isOpenedByPage = this.tabs.length > 0;
    const tab: Tab = { target: targetInfo.targetId, session: sessionId, passed: new Set(), ...(zone.home === undefined ? {} : { home: zone.home }) };
    this.attaching++;
    try {
      if (this.tabs.length >= MAX_TABS) throw new BrowserError(`A page tried to open more than ${MAX_TABS} windows.`);
      await this.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request", ...(tab.home === undefined ? { resourceType: "Document" } : {}) }] }, sessionId);
      await this.send("Page.enable", {}, sessionId);
      await this.send("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId);
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTE_PASSWORD_FIELDS, worldName: WORLD, runImmediately: true }, sessionId);
      await this.send("Emulation.setDeviceMetricsOverride", { ...BROWSER_VIEW, deviceScaleFactor: 1, mobile: false }, sessionId);
      this.tabs.push(tab);
      if (isOpenedByPage) this.note("A new window opened. It is the page you see now.");
      await this.send("Runtime.runIfWaitingForDebugger", {}, sessionId);
    } catch (e) {
      if (this.ended !== undefined || this.zone !== zone) return;
      this.tabs = this.tabs.filter((other) => other !== tab);
      this.note(e instanceof Error ? e.message : String(e));
      const isGoingOn = this.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
      await this.send("Target.closeTarget", { targetId: tab.target }).catch(() => undefined);
      await isGoingOn;
    } finally {
      this.attaching--;
    }
  }

  private async decide(session: string, paused: PausedRequest): Promise<void> {
    const { requestId, request } = paused;
    const tab = this.tabs.find((one) => one.session === session);
    const refusal = this.refusalOf(tab, paused);
    if (refusal) this.note(refusal, this.wordsOfAddress(request.url));
    if (!refusal && this.step && paused.resourceType === "Document" && tab!.target === paused.frameId) this.step.isLeaving = true;
    const verdict = refusal ? this.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, session) : this.send("Fetch.continueRequest", { requestId, ...this.ticketFor(tab!, paused) }, session);
    await verdict.catch(() => undefined);
  }

  private ticketFor(tab: Tab, { requestId, redirectedRequestId, request }: PausedRequest): { headers?: { name: string; value: string }[] } {
    const isSentOnFromElsewhere = redirectedRequestId !== undefined && !tab.passed.has(redirectedRequestId);
    if (tab.home === undefined || originOf(request.url) !== tab.home || isSentOnFromElsewhere) return {};
    tab.passed.add(requestId);
    const headers = Object.entries(request.headers).map(([name, value]) => ({ name, value }));
    return { headers: [...headers, this.gate.ticketFor(request.method, request.url)] };
  }

  private refusalOf(tab: Tab | undefined, { frameId, resourceType, redirectedRequestId, request }: PausedRequest): string | null {
    if (!tab) return "A window was not ready, so it opened nothing.";
    if (resourceType !== "Document") return null;
    const isTopPage = tab.target === frameId;
    if (tab.home !== undefined && originOf(request.url) !== tab.home) return isTopPage ? MAY_NOT_OPEN : "A frame from elsewhere is not shown on a page of a host on the owner's network.";
    if (!isTopPage) return null;
    const isRedirect = redirectedRequestId !== undefined;
    if (!this.mayOpen(request.url, request.method, isRedirect, tab)) return MAY_NOT_OPEN;
    if (!isRedirect && ++this.pages > this.options.limits.pages) {
      this.end(`it opened more than ${this.options.limits.pages} pages, the limit for one job`);
      return "The job has opened all the pages it may.";
    }
    return null;
  }

  private mayOpen(address: string, method: string, isRedirect: boolean, tab: Tab): boolean {
    const isAsked = this.going !== undefined && (this.going === addressKey(address) || (isRedirect && new URL(this.going).hostname === new URL(address).hostname));
    const isShown = this.step?.shown !== undefined && opensAsShown(this.step.shown, method, address);
    const isListed = tab.home !== undefined || this.placeOf(address) === "site";
    const isAnotherZone = tab.home === undefined && this.placeOf(address) === "local";
    return !isAnotherZone && (isAsked || isShown || (isListed && !this.asksEveryAddress()));
  }

  private async worldOf(tab: Tab): Promise<number> {
    if (tab.world !== undefined) return tab.world;
    const { executionContextId } = await this.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: tab.target, worldName: WORLD }, tab.session);
    tab.world = executionContextId;
    return executionContextId;
  }

  private async evaluate<T>(tab: Tab, expression: string): Promise<T> {
    return this.evaluateIn<T>(tab, await this.worldOf(tab), expression);
  }

  private async evaluateIn<T>(tab: Tab, contextId: number, expression: string): Promise<T> {
    const answer = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression, contextId, returnByValue: true, userGesture: true }, tab.session);
    if (answer.exceptionDetails) throw new BrowserError("The page could not be read.");
    return answer.result.value as T;
  }

  private async readAgain<T>(expression: string): Promise<T> {
    try {
      return await this.evaluate<T>(this.tab, expression);
    } catch (e) {
      if (!this.isRunning) throw e;
      await this.settle();
      return this.evaluate<T>(this.tab, expression);
    }
  }

  private async settle(quietMs = SETTLE_MS): Promise<void> {
    let deadline = Date.now() + this.times.loadMs;
    await pause(quietMs);
    while (Date.now() < deadline && this.isRunning) {
      if (this.asking) {
        while (this.asking && this.isRunning) await pause(LOAD_CHECK_MS);
        await pause(quietMs);
        deadline = Date.now() + this.times.loadMs;
        continue;
      }
      const state = this.attaching ? "loading" : await this.evaluate<string>(this.tab, "document.readyState").catch(() => "loading");
      if (state === "complete" && !this.asking) return;
      await pause(LOAD_CHECK_MS);
    }
  }

  private async pressEnter(tab: Tab): Promise<void> {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, tab.session);
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, tab.session);
  }
}

const MAY_NOT_OPEN = "The page tried to go to an address this job may not open by itself. If it is needed, call browser_open with that address.";

const framesIn = ({ frame, childFrames = [] }: FrameTree): string[] => [frame.id, ...childFrames.flatMap(framesIn)];

const originOf = (address: string): string => new URL(address).origin;

const leftThePage = (e: unknown): boolean => e instanceof BrowserError && /destroyed|navigated or closed/i.test(e.message);

const OUTCOME_WORDS = {
  changed: "The page or that control changed after the owner was asked, so nothing was done. Read the page again.",
  gone: "That control is no longer on the page, so nothing was done. Read the page again.",
  "no choice": "That is not one of its choices. Give the words of one of them exactly.",
};

const processesBelow = (pid: number): number[] => (process.platform === "linux" ? descendantsOf([pid], processTable().parents()) : []);

const isThere = (pid: number): boolean => existsSync(`/proc/${pid}`);

/** Chrome's helpers hold files of its profile open, so ending only Chrome leaves a folder that can't be removed. */
function killWindowsTree(proc: ChildProcess): Promise<void> {
  const taskkill = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((resolve) => {
    execFile(taskkill, ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true, timeout: EXIT_WAIT_MS }, () => {
      proc.kill();
      resolve();
    });
  });
}

function isTreeAlive(proc: ChildProcess): boolean {
  const isExited = proc.exitCode !== null || proc.signalCode !== null;
  return !isExited || (process.platform !== "win32" && signalGroup(proc, 0));
}

function signalGroup(proc: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-proc.pid!, signal);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === "ESRCH" || (code === "EPERM" && process.platform === "darwin")) return false;
    throw e;
  }
}
