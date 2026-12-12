import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * A browser the agent drives and the owner can watch and take over, for pages that need a
 * sign-in. It is the owner's Chrome (or Chromium) run without a window, with its own profile
 * under ~/.annex/browser, so sign-ins persist between chats. Each chat gets its own tab.
 * It talks to Chrome over the DevTools protocol on a local port; nothing else is installed.
 */

const VIEW = { width: 1280, height: 800 };
const NAV_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 30_000;

const CANDIDATES =
  process.platform === "darwin"
    ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    : process.platform === "linux"
      ? ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/brave-browser", "/snap/bin/chromium"]
      : ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"];

export function findChrome(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ANNEX_BROWSER) return existsSync(env.ANNEX_BROWSER) ? env.ANNEX_BROWSER : undefined;
  return CANDIDATES.find((p) => existsSync(p));
}

export class BrowserError extends Error {}

/** One element the agent can point at, numbered on the page it last read. */
export interface PageElement {
  n: number;
  role: string;
  label: string;
}

export interface PageView {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
}

/** What the owner does in the live view. Coordinates are in page pixels (1280 × 800). */
export type OwnerInput =
  | { type: "click"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; dy: number }
  | { type: "text"; text: string }
  | { type: "key"; key: "Enter" | "Backspace" | "Tab" | "Escape" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Delete" }
  | { type: "navigate"; url: string }
  | { type: "back" };

const KEYS: Record<string, number> = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };

export interface FieldFacts {
  tag: string;
  type: string;
  wasPassword: boolean;
  inputMode: string;
  maxLength: number;
  names: string;
}

export function looksSecret(field: FieldFacts): boolean {
  const longestShortCode = 8;
  if (field.tag !== "input" && field.tag !== "textarea") return false;
  if (field.wasPassword || field.type === "password") return true;
  if (/password|passcode|passphrase|passwd|(^|[^a-z])pin(code|number)?([^a-z]|$)|(^|[^a-z])otp|one[^a-z]?time|cvc|cvv|csc|card[^a-z]?(number|num|no)([^a-z]|$)|cc-|security[^a-z]?code/.test(field.names)) return true;
  return field.inputMode === "numeric" && field.maxLength > 0 && field.maxLength <= longestShortCode;
}

const PASSWORD_FIELDS_SEEN = "__annexPasswordFields";

const NOTE_PASSWORD_FIELDS = `(() => {
  const seen = new WeakSet();
  Object.defineProperty(window, "${PASSWORD_FIELDS_SEEN}", { value: seen });
  new MutationObserver((records) => {
    for (const r of records) if ((r.oldValue || "").toLowerCase() === "password") seen.add(r.target);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["type"], attributeOldValue: true });
})()`;

const SECRET_FIELD = `((el) => {
  const type = (el.getAttribute("type") || "").toLowerCase();
  const seen = window["${PASSWORD_FIELDS_SEEN}"];
  if (seen && type === "password") seen.add(el);
  const names = [el.getAttribute("name"), el.id, el.getAttribute("autocomplete"), el.getAttribute("aria-label"), el.getAttribute("placeholder"), ...Array.from(el.labels || [], (l) => l.innerText)];
  return (${looksSecret})({
    tag: el.tagName.toLowerCase(),
    type,
    wasPassword: Boolean(seen && seen.has(el)),
    inputMode: (el.getAttribute("inputmode") || "").toLowerCase(),
    maxLength: Number(el.getAttribute("maxlength")) || 0,
    names: names.filter(Boolean).join(" ").toLowerCase(),
  });
})`;

/** Runs in the page: numbers what can be clicked or typed into, and gathers the visible text. */
const READ_SCRIPT = `(() => {
  const seen = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none" && r.bottom > 0 && r.top < innerHeight * 3; };
  document.querySelectorAll("[data-annex-n]").forEach((el) => el.removeAttribute("data-annex-n"));
  const pick = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem], [contenteditable=true], summary';
  let n = 0;
  for (const el of document.querySelectorAll(pick)) {
    if (!visible(el) || el.disabled) continue;
    if (++n > 150) break;
    el.setAttribute("data-annex-n", String(n));
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "input" ? (type || "text") + " field" : tag === "textarea" ? "text box" : tag === "select" ? "choice" : tag);
    let label = el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || el.getAttribute("alt") || "";
    if (!label && el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) label = l.innerText; }
    const secret = (${SECRET_FIELD})(el);
    if (secret) label += " (for the owner to fill in)";
    else if (tag === "input" && el.value && !/^(checkbox|radio|submit|button)$/.test(type)) label += ' (has "' + String(el.value).slice(0, 40) + '")';
    if (tag === "a") { try { label += " -> " + new URL(el.href).host; } catch {} }
    seen.push({ n, role, label: label.replace(/\\s+/g, " ").trim().slice(0, 100) });
  }
  return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : "").replace(/\\n{3,}/g, "\\n\\n").slice(0, 12000), elements: seen };
})()`;

type Waiter = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
type Tab = { target: string; session: string };

export class Browser {
  private proc: ChildProcess | undefined;
  private ws: WebSocket | undefined;
  private starting: Promise<void> | undefined;
  private next = 1;
  private waiting = new Map<number, Waiter>();
  private tabs = new Map<string, Tab>();
  private viewers = new Map<string, Set<(frame: string) => void>>();
  private handoffs = new Map<string, () => void>();

  constructor(
    private profile: string,
    private chrome: string | undefined = findChrome(),
  ) {}

  get available(): boolean {
    return Boolean(this.chrome);
  }

  private async start(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    this.starting ??= (async () => {
      if (!this.chrome) throw new BrowserError("No Chrome or Chromium was found. Install one, or set ANNEX_BROWSER to its path.");
      mkdirSync(this.profile, { recursive: true, mode: 0o700 });
      const portFile = join(this.profile, "DevToolsActivePort");
      rmSync(portFile, { force: true });
      this.proc = spawn(
        this.chrome,
        [
          "--headless=new",
          "--remote-debugging-port=0",
          "--remote-debugging-address=127.0.0.1",
          `--user-data-dir=${this.profile}`,
          `--window-size=${VIEW.width},${VIEW.height}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--use-mock-keychain",
          "--password-store=basic",
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      this.proc.on("exit", () => this.reset());
      try {
        const deadline = Date.now() + 30_000;
        while (!existsSync(portFile)) {
          if (Date.now() > deadline || this.proc.exitCode !== null) throw new BrowserError("Chrome did not start.");
          await new Promise((r) => setTimeout(r, 100));
        }
        const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
        await new Promise<void>((resolve, reject) => {
          ws.onopen = () => resolve();
          ws.onerror = () => reject(new BrowserError("Could not connect to Chrome."));
        });
        this.ws = ws;
      } catch (e) {
        // Do not leave a Chrome behind: it would hold the profile and every later start would fail.
        this.proc.kill();
        this.proc = undefined;
        throw e;
      }
      const ws = this.ws!;
      ws.onmessage = (m) => this.receive(JSON.parse(String(m.data)));
      ws.onclose = () => this.reset();
    })().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private reset(): void {
    for (const w of this.waiting.values()) (clearTimeout(w.timer), w.reject(new BrowserError("The browser closed.")));
    this.waiting.clear();
    this.tabs.clear();
    this.ws = undefined;
  }

  private receive(msg: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string }): void {
    if (msg.id !== undefined) {
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.error) w.reject(new BrowserError(msg.error.message));
      else w.resolve(msg.result);
      return;
    }
    if (msg.method === "Page.screencastFrame" && msg.sessionId) {
      const chat = [...this.tabs].find(([, t]) => t.session === msg.sessionId)?.[0];
      void this.send("Page.screencastFrameAck", { sessionId: msg.params!.sessionId }, msg.sessionId).catch(() => undefined);
      if (chat) for (const v of this.viewers.get(chat) ?? []) v(String(msg.params!.data));
    }
  }

  private send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, session?: string): Promise<T> {
    const ws = this.ws;
    if (!ws) return Promise.reject(new BrowserError("The browser is not running."));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(id), reject(new BrowserError(`Chrome did not answer ${method}.`))), CALL_TIMEOUT_MS);
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  }

  private async tab(chat: string): Promise<Tab> {
    await this.start();
    const have = this.tabs.get(chat);
    if (have) return have;
    const { targetId } = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await this.send("Page.enable", {}, sessionId);
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTE_PASSWORD_FIELDS }, sessionId);
    await this.send("Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 1, mobile: false }, sessionId);
    const tab = { target: targetId, session: sessionId };
    this.tabs.set(chat, tab);
    if (this.viewers.get(chat)?.size) await this.cast(tab, true);
    return tab;
  }

  private async evaluate<T>(tab: Tab, expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, tab.session);
    if (r.exceptionDetails) throw new BrowserError(`The page refused: ${r.exceptionDetails.text}`);
    return r.result.value as T;
  }

  private async settle(tab: Tab): Promise<void> {
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    await new Promise((r) => setTimeout(r, 300));
    while (Date.now() < deadline) {
      const state = await this.evaluate<string>(tab, "document.readyState").catch(() => "loading");
      if (state === "complete" || state === "interactive") return void (await new Promise((r) => setTimeout(r, 400)));
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async open(chat: string, url: string): Promise<PageView> {
    const tab = await this.tab(chat);
    const r = await this.send<{ errorText?: string }>("Page.navigate", { url }, tab.session);
    if (r.errorText) throw new BrowserError(`Could not open ${url}: ${r.errorText}`);
    await this.settle(tab);
    return this.read(chat);
  }

  async read(chat: string): Promise<PageView> {
    return this.evaluate<PageView>(await this.tab(chat), READ_SCRIPT);
  }

  async where(chat: string): Promise<{ url: string; title: string } | undefined> {
    const tab = this.tabs.get(chat);
    if (!tab) return undefined;
    return this.evaluate<{ url: string; title: string }>(tab, "({ url: location.href, title: document.title })").catch(() => undefined);
  }

  private async centre(tab: Tab, n: number): Promise<{ x: number; y: number; kind: string }> {
    const found = await this.evaluate<{ x: number; y: number; kind: string } | null>(
      tab,
      `(() => { const el = document.querySelector('[data-annex-n="${n}"]'); if (!el) return null; el.scrollIntoView({ block: "center", inline: "center" }); const r = el.getBoundingClientRect();
        const kind = (${SECRET_FIELD})(el) ? "secret" : "plain";
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, kind }; })()`,
    );
    if (!found) throw new BrowserError(`There is no element ${n} on the page now. Read the page again.`);
    return found;
  }

  private async clickAt(tab: Tab, x: number, y: number): Promise<void> {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 }, tab.session);
    }
  }

  private async key(tab: Tab, key: string): Promise<void> {
    const code = KEYS[key] ?? 0;
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, tab.session);
    if (key === "Enter") await this.send("Input.dispatchKeyEvent", { type: "char", text: "\r", key }, tab.session);
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, tab.session);
  }

  async click(chat: string, n: number): Promise<PageView> {
    const tab = await this.tab(chat);
    const { x, y } = await this.centre(tab, n);
    await this.clickAt(tab, x, y);
    await this.settle(tab);
    return this.read(chat);
  }

  /** Types into element n. Passwords, one-time codes and card numbers are the owner's to type. */
  async type(chat: string, n: number, text: string, submit: boolean): Promise<PageView> {
    const tab = await this.tab(chat);
    const { x, y, kind } = await this.centre(tab, n);
    if (kind === "secret") throw new BrowserError("That field is for a password, code or card number. Only the owner types those: use browser_ask_owner.");
    await this.clickAt(tab, x, y);
    await this.evaluate(tab, `(() => { const el = document.activeElement; if (el && "select" in el) el.select(); })()`);
    await this.send("Input.insertText", { text }, tab.session);
    if (submit) {
      await this.key(tab, "Enter");
      await this.settle(tab);
    }
    return this.read(chat);
  }

  async scroll(chat: string, down: boolean): Promise<PageView> {
    const tab = await this.tab(chat);
    await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: VIEW.width / 2, y: VIEW.height / 2, deltaX: 0, deltaY: down ? 600 : -600 }, tab.session);
    await new Promise((r) => setTimeout(r, 400));
    return this.read(chat);
  }

  /** The owner's own clicks and typing in the live view. */
  async input(chat: string, e: OwnerInput): Promise<void> {
    const tab = await this.tab(chat);
    switch (e.type) {
      case "click":
        return this.clickAt(tab, clampX(e.x), clampY(e.y));
      case "scroll":
        return void (await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: clampX(e.x), y: clampY(e.y), deltaX: 0, deltaY: Math.max(-2000, Math.min(2000, e.dy)) }, tab.session));
      case "text":
        return void (await this.send("Input.insertText", { text: e.text.slice(0, 2000) }, tab.session));
      case "key":
        if (!(e.key in KEYS)) throw new BrowserError("Unknown key.");
        return this.key(tab, e.key);
      case "navigate": {
        const url = /^https?:\/\//i.test(e.url) ? e.url : `https://${e.url}`;
        await this.send("Page.navigate", { url }, tab.session);
        return;
      }
      case "back":
        return void (await this.evaluate(tab, "history.back()"));
    }
  }

  private async cast(tab: Tab, on: boolean): Promise<void> {
    if (on) {
      await this.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 }, tab.session);
    } else await this.send("Page.stopScreencast", {}, tab.session).catch(() => undefined);
  }

  /** Live pictures of a chat's tab. Returns a function that stops them. */
  async watch(chat: string, onFrame: (jpegBase64: string) => void): Promise<() => void> {
    const set = this.viewers.get(chat) ?? new Set();
    this.viewers.set(chat, set);
    set.add(onFrame);
    const tab = this.tabs.get(chat);
    if (tab) {
      const shot = await this.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 70 }, tab.session).catch(() => undefined);
      if (shot) onFrame(shot.data);
      if (set.size === 1) await this.cast(tab, true).catch(() => undefined);
    }
    return () => {
      set.delete(onFrame);
      const t = this.tabs.get(chat);
      if (!set.size && t) void this.cast(t, false);
    };
  }

  /** Waits until the owner says they are done in the browser (or the turn is stopped). */
  waitForOwner(chat: string, signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (done: boolean) => {
        this.handoffs.delete(chat);
        resolve(done);
      };
      this.handoffs.set(chat, () => finish(true));
      signal?.addEventListener("abort", () => finish(false), { once: true });
    });
  }

  handBack(chat: string): boolean {
    const f = this.handoffs.get(chat);
    f?.();
    return Boolean(f);
  }

  isWaiting(chat: string): boolean {
    return this.handoffs.has(chat);
  }

  async close(chat: string): Promise<void> {
    const tab = this.tabs.get(chat);
    this.tabs.delete(chat);
    if (tab) await this.send("Target.closeTarget", { targetId: tab.target }).catch(() => undefined);
  }

  stop(): void {
    this.ws?.close();
    this.proc?.kill();
  }
}

const clampX = (x: number) => Math.max(0, Math.min(VIEW.width - 1, Number(x) || 0));
const clampY = (y: number) => Math.max(0, Math.min(VIEW.height - 1, Number(y) || 0));

export const BROWSER_VIEW = VIEW;
