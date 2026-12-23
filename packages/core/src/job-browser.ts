import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { BROWSER_VIEW, BrowserError, NOTE_PASSWORD_FIELDS } from "./browser.js";
import { JobBrowserGate } from "./job-browser-gate.js";
import { memoryOfTree } from "./job-browser-memory.js";
import { clickOn, factsOf, READ_PAGE, scrollBy, typeInto, wholePage, wholeText, type ActOutcome, type Control, type ReadPage } from "./job-browser-page.js";
import { placeOf, type AddressRules, type JobBrowserAccess, type JobBrowserSettings, type Place } from "./job-browser-policy.js";
import type { Lookup } from "./web-policy.js";

const BYTES_PER_MB = 1024 * 1024;
const MS_PER_MINUTE = 60_000;
const DEVTOOLS_IN = 3;
const DEVTOOLS_OUT = 4;
const CALL_TIMEOUT_MS = 20_000;
const LOAD_TIMEOUT_MS = 20_000;
const LOAD_CHECK_MS = 150;
const SETTLE_MS = 400;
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
const NO_CHROME = "No Chrome or Chromium was found on the machine the core runs on. Install one, or set ANNEX_BROWSER to its path.";

const QUIET_FEATURES = "PreconnectToSearch,NetworkTimeServiceQuerying,OptimizationHints,MediaRouter,DialMediaRouteProvider,Translate,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication";
const NOWHERE = "http://127.0.0.1:9";

const chromeArgs = (profile: string, gatePort: number): string[] => [
  "--headless=new",
  "--remote-debugging-pipe",
  `--user-data-dir=${profile}`,
  `--window-size=${BROWSER_VIEW.width},${BROWSER_VIEW.height}`,
  `--proxy-server=http://127.0.0.1:${gatePort}`,
  "--proxy-bypass-list=<-loopback>",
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
}

interface Tab {
  target: string;
  session: string;
  place: Place | null;
  world?: number;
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
  redirectedRequestId?: string;
  request: { url: string };
}

export function addressKey(address: string): string {
  const url = new URL(address);
  url.hash = "";
  return url.href;
}

function newProfile(profiles: string): string {
  mkdirSync(profiles, { recursive: true, mode: 0o700 });
  const profile = mkdtempSync(join(profiles, "profile-"));
  if (process.platform !== "win32") symlinkSync(mkdtempSync(join(tmpdir(), SHORT_FOLDER)), join(profile, SHORT_LINK));
  if (process.platform === "linux") shareFontList(profile, join(profiles, "fonts"));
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

const withoutQuery = (address: string): string => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class JobBrowser {
  readonly visited = new Map<string, string>();
  private gate: JobBrowserGate;
  private proc: ChildProcess | undefined;
  private profile: string | undefined;
  private toChrome: Writable | undefined;
  private starting: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private ended: string | undefined;
  private next = 1;
  private waiting = new Map<number, Waiter>();
  private tabs: Tab[] = [];
  private notes: string[] = [];
  private attaching = 0;
  private going: string | undefined;
  private sendingTo: string | undefined;
  private pages = 0;
  private msLeft: number;
  private clock: { timer: NodeJS.Timeout; since: number } | undefined;
  private memoryTimer: NodeJS.Timeout | undefined;
  private lastNews = "";

  constructor(private options: JobBrowserOptions) {
    this.msLeft = options.limits.minutes * MS_PER_MINUTE;
    this.gate = new JobBrowserGate({
      access: options.access,
      maxBytes: options.limits.megabytes * BYTES_PER_MB,
      mayReachLocal: () => this.tabs.every((tab) => tab.place !== "site"),
      onOverLimit: () => this.end(`it moved more than ${options.limits.megabytes} MB, the limit for one job`),
      ...(options.corePort === undefined ? {} : { corePort: options.corePort }),
      ...(options.lookup ? { lookup: options.lookup } : {}),
      ...(options.rules ? { rules: options.rules } : {}),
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

  takeNotes(): string[] {
    const refused = [...new Set(this.gate.takeRefusals())];
    return [...this.notes.splice(0), ...(refused.length ? [`The gate refused: ${refused.join(", ")}.`] : [])];
  }

  async open(address: string): Promise<ReadPage> {
    await this.start();
    const tab = this.tab;
    if (tab.place === "site" && this.placeOf(address) === "local") await this.clear(tab);
    this.going = addressKey(address);
    try {
      const answer = await this.send<{ errorText?: string }>("Page.navigate", { url: address }, tab.session);
      if (answer.errorText) throw new BrowserError(`Could not open that page: ${answer.errorText}.${this.explain()}`);
      const page = await this.read();
      this.visited.set(this.going, page.title);
      return page;
    } finally {
      this.going = undefined;
    }
  }

  private async clear(tab: Tab): Promise<void> {
    await this.send("Page.navigate", { url: BLANK }, tab.session);
    await this.settle();
    tab.place = null;
  }

  async read(): Promise<ReadPage> {
    this.mustRun();
    await this.settle();
    const page = await this.readAgain<ReadPage>(READ_PAGE);
    if (!/^https?:/.test(page.address)) throw new BrowserError(`No page is open.${this.explain()} Open one with browser_open.`);
    this.visited.set(addressKey(page.address), page.title);
    this.tell({ phase: "page", address: page.address, title: page.title });
    return page;
  }

  async look(n: number): Promise<{ address: string; control: Control }> {
    this.mustRun();
    const found = await this.evaluate<{ address: string; control: Control } | null>(this.tab, factsOf(n));
    if (!found) throw new BrowserError(`There is no control ${n} on the page now. Read the page again.`);
    return found;
  }

  async click(n: number, address: string, control: Control): Promise<ReadPage> {
    return this.act(control, clickOn(n, address, control));
  }

  async type(n: number, address: string, control: Control, text: string, submit: boolean): Promise<ReadPage> {
    return this.act(control, typeInto(n, address, control, text, submit));
  }

  private async act(control: Control, script: string): Promise<ReadPage> {
    this.mustRun();
    const tab = this.tab;
    this.sendingTo = control.sendsTo && URL.canParse(control.sendsTo) ? withoutQuery(control.sendsTo) : undefined;
    try {
      const outcome = await this.evaluate<ActOutcome>(tab, script).catch((e: unknown): ActOutcome => {
        if (leftThePage(e)) return { ok: true };
        throw e;
      });
      if (!outcome.ok) throw new BrowserError(OUTCOME_WORDS[outcome.why]);
      if (outcome.needsEnter) await this.pressEnter(tab);
      return await this.read();
    } finally {
      this.sendingTo = undefined;
    }
  }

  async scroll(screens: number): Promise<ReadPage> {
    this.mustRun();
    await this.evaluate(this.tab, scrollBy(screens));
    return this.read();
  }

  async picture(format: "jpeg" | "png" = "jpeg"): Promise<Buffer> {
    this.mustRun();
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format, ...(format === "jpeg" ? { quality: PICTURE_QUALITY } : {}) }, this.tab.session);
    return Buffer.from(data, "base64");
  }

  async source(as: "text" | "html", maxChars: number): Promise<string> {
    this.mustRun();
    return this.readAgain<string>(as === "html" ? wholePage(maxChars) : wholeText(maxChars));
  }

  async whileOwnerDecides<T>(decide: () => Promise<T>): Promise<T> {
    this.stopClock();
    try {
      return await decide();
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
    if (this.ended !== undefined) throw new BrowserError(`The browser was closed: ${this.ended}.`);
  }

  private mustRun(): void {
    this.mustNotHaveEnded();
    if (!this.toChrome) throw new BrowserError("No page is open. Open one with browser_open.");
  }

  private explain(): string {
    const notes = this.takeNotes();
    return notes.length ? ` ${notes.join(" ")}` : "";
  }

  private tell(news: JobBrowserNews): void {
    const said = JSON.stringify(news);
    if (said === this.lastNews) return;
    this.lastNews = said;
    this.options.onNews?.(news);
  }

  private async start(): Promise<void> {
    this.mustNotHaveEnded();
    if (!this.toChrome) await (this.starting ??= this.launch());
    if (!this.tabs.length) {
      await this.send("Target.createTarget", { url: BLANK });
      await this.firstTab();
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
    this.proc = spawn(this.options.chrome, chromeArgs(this.profile, port), {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: chromeEnv(this.profile),
      cwd: this.profile,
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const { proc } = this;
    proc.once("error", (e) => this.end(`Chrome did not start (${e.message})`));
    proc.once("exit", () => this.end("Chrome stopped by itself"));
    this.toChrome = proc.stdio[DEVTOOLS_IN] as Writable;
    this.toChrome.on("error", () => this.end("Chrome stopped by itself"));
    this.listen(proc.stdio[DEVTOOLS_OUT] as Readable);
    this.startClock();
    this.memoryTimer = setInterval(() => void this.checkMemory(), MEMORY_CHECK_MS);
    try {
      await this.send("Browser.setDownloadBehavior", { behavior: "deny" });
      await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { exclude: true }] });
      await this.firstTab();
    } catch (e) {
      this.end(`Chrome did not start (${e instanceof Error ? e.message : String(e)})`);
      this.mustRun();
    }
    this.gate.open();
  }

  private async firstTab(): Promise<void> {
    const deadline = Date.now() + CALL_TIMEOUT_MS;
    while (!this.tabs.length) {
      this.mustRun();
      if (Date.now() > deadline) throw new BrowserError("Chrome opened no page.");
      await pause(LOAD_CHECK_MS);
    }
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
    this.stopClock();
    clearInterval(this.memoryTimer);
    this.gate.close();
    for (const waiter of this.waiting.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new BrowserError(`The browser was closed: ${this.ended}.`));
    }
    this.waiting.clear();
    this.tabs = [];
    const { proc } = this;
    if (proc && proc.pid !== undefined) {
      this.toChrome?.destroy();
      (proc.stdio[DEVTOOLS_OUT] as Readable).destroy();
      killTree(proc);
      const deadline = Date.now() + EXIT_WAIT_MS;
      while (isTreeAlive(proc) && Date.now() < deadline) await pause(EXIT_CHECK_MS);
    }
    this.toChrome = undefined;
    if (this.profile) removeProfile(this.profile);
  }

  private listen(fromChrome: Readable): void {
    let unread = "";
    fromChrome.setEncoding("utf8");
    fromChrome.on("error", () => this.end("Chrome stopped by itself"));
    fromChrome.on("data", (chunk: string) => {
      const messages = (unread + chunk).split("\0");
      unread = messages.pop()!;
      for (const message of messages) this.receive(JSON.parse(message) as Message);
    });
  }

  private receive(message: Message): void {
    if (message.id !== undefined) return this.answer(message);
    const params = message.params ?? {};
    const tab = this.tabs.find(({ session }) => session === message.sessionId);
    switch (message.method) {
      case "Target.attachedToTarget":
        return void this.attach(params as { sessionId: string; targetInfo: { targetId: string; openerId?: string } });
      case "Target.detachedFromTarget":
        this.tabs = this.tabs.filter(({ session }) => session !== params.sessionId);
        return;
      case "Fetch.requestPaused":
        return void this.decide(message.sessionId!, params as unknown as PausedRequest);
      case "Page.javascriptDialogOpening":
        this.notes.push(`The page showed a ${String(params.type)} box, which was closed without agreeing to it.`);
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
    if (message.error) waiter.reject(new BrowserError(message.error.message));
    else waiter.resolve(message.result);
  }

  private send<T = unknown>(method: string, params: Record<string, unknown> = {}, session?: string): Promise<T> {
    const { toChrome } = this;
    if (!toChrome || this.ended !== undefined) return Promise.reject(new BrowserError(`The browser was closed: ${this.ended ?? "it is not running"}.`));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new BrowserError(`Chrome did not answer ${method}.`));
      }, CALL_TIMEOUT_MS);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      toChrome.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    });
  }

  private async attach({ sessionId, targetInfo }: { sessionId: string; targetInfo: { targetId: string; openerId?: string } }): Promise<void> {
    const isPopup = targetInfo.openerId !== undefined;
    const tab: Tab = { target: targetInfo.targetId, session: sessionId, place: isPopup ? "site" : null };
    this.attaching++;
    try {
      if (this.tabs.length >= MAX_TABS) throw new BrowserError(`A page tried to open more than ${MAX_TABS} windows.`);
      await this.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] }, sessionId);
      await this.send("Page.enable", {}, sessionId);
      await this.send("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId);
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTE_PASSWORD_FIELDS, worldName: WORLD, runImmediately: true }, sessionId);
      await this.send("Emulation.setDeviceMetricsOverride", { ...BROWSER_VIEW, deviceScaleFactor: 1, mobile: false }, sessionId);
      this.tabs.push(tab);
      if (isPopup) this.notes.push("A new window opened. It is the page you see now.");
      await this.send("Runtime.runIfWaitingForDebugger", {}, sessionId);
    } catch (e) {
      if (this.ended !== undefined) return;
      this.tabs = this.tabs.filter((other) => other !== tab);
      this.notes.push(e instanceof Error ? e.message : String(e));
      await this.send("Target.closeTarget", { targetId: tab.target }).catch(() => undefined);
    } finally {
      this.attaching--;
    }
  }

  private async decide(session: string, { requestId, frameId, redirectedRequestId, request }: PausedRequest): Promise<void> {
    const tab = this.tabs.find((one) => one.session === session);
    const isTopPage = tab?.target === frameId;
    const refusal = isTopPage || !tab ? this.refusalOf(tab, request.url, redirectedRequestId !== undefined) : null;
    if (refusal) this.notes.push(refusal);
    const verdict = refusal ? this.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, session) : this.send("Fetch.continueRequest", { requestId }, session);
    await verdict.catch(() => undefined);
  }

  private refusalOf(tab: Tab | undefined, address: string, isRedirect: boolean): string | null {
    if (!tab) return "A window was not ready, so it opened nothing.";
    const key = addressKey(address);
    const place = this.placeOf(address);
    const isSentTo = this.sendingTo !== undefined && this.sendingTo === withoutQuery(address);
    const isAsked = this.going !== undefined && (this.going === key || (isRedirect && new URL(this.going).hostname === new URL(address).hostname));
    const mayOpen = isAsked || isSentTo || place === "site" || (place === "local" && tab.place === "local");
    if (!mayOpen) return `The page tried to go to ${JSON.stringify(address)}, which this job may not open by itself. If it is needed, call browser_open with that address.`;
    if (!isRedirect && ++this.pages > this.options.limits.pages) {
      this.end(`it opened more than ${this.options.limits.pages} pages, the limit for one job`);
      return "The job has opened all the pages it may.";
    }
    const wasLocal = tab.place === "local";
    tab.place = place === "local" ? "local" : "site";
    if (wasLocal && tab.place === "site") this.gate.dropLocal();
    return null;
  }

  private async worldOf(tab: Tab): Promise<number> {
    if (tab.world !== undefined) return tab.world;
    const { executionContextId } = await this.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: tab.target, worldName: WORLD }, tab.session);
    tab.world = executionContextId;
    return executionContextId;
  }

  private async evaluate<T>(tab: Tab, expression: string): Promise<T> {
    const contextId = await this.worldOf(tab);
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

  private async settle(): Promise<void> {
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    await pause(SETTLE_MS);
    while (Date.now() < deadline && this.isRunning) {
      const state = this.attaching ? "loading" : await this.evaluate<string>(this.tab, "document.readyState").catch(() => "loading");
      if (state === "complete") return;
      await pause(LOAD_CHECK_MS);
    }
  }

  private async pressEnter(tab: Tab): Promise<void> {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, tab.session);
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, tab.session);
  }
}

const leftThePage = (e: unknown): boolean => e instanceof BrowserError && /destroyed|navigated or closed/i.test(e.message);

const OUTCOME_WORDS = {
  changed: "The page or that control changed after the owner was asked, so nothing was done. Read the page again.",
  gone: "That control is no longer on the page, so nothing was done. Read the page again.",
  "no choice": "That is not one of its choices. Give the words of one of them exactly.",
};

function killTree(proc: ChildProcess): void {
  if (process.platform === "win32") proc.kill();
  else signalGroup(proc, "SIGKILL");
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
