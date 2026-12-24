import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, environmentFor, until } from "../trials/trial.mjs";

const FLAGS = ["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"];
const CALL_LIMIT_MS = 10_000;
const SHOWN_LIMIT_MS = 15_000;
const WORDS_IN_A_PROBLEM = 600;
const POINTER = "demo-video-pointer";

class Connection {
  waiting = new Map();
  lastId = 0;

  constructor(socket) {
    this.socket = socket;
    socket.addEventListener("message", ({ data }) => this.answer(JSON.parse(data)));
    socket.addEventListener("close", () => [...this.waiting.values()].forEach(({ failed }) => failed(new Error("Chrome has closed"))));
  }

  answer({ id, result, error }) {
    const call = this.waiting.get(id);
    if (!call) return;
    this.waiting.delete(id);
    if (error) call.failed(new Error(error.message));
    else call.done(result);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.lastId;
    return new Promise((done, failed) => {
      const timer = setTimeout(() => failed(new Error(`Chrome did not answer ${method}`)), CALL_LIMIT_MS);
      this.waiting.set(id, { done: (result) => (clearTimeout(timer), done(result)), failed: (error) => (clearTimeout(timer), failed(error)) });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

const elementWith = (selector, words) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.checkVisibility() && (one.innerText || one.value || one.placeholder || "").includes(${JSON.stringify(words)}))`;

export class Page {
  constructor(send, size) {
    this.send = send;
    this.size = size;
  }

  async evaluate(script) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression: script, awaitPromise: true, returnByValue: true });
    check(!exceptionDetails, `the page said: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text}`);
    return result.value;
  }

  async open(url) {
    await this.send("Page.navigate", { url });
    await until(() => this.evaluate(`location.href !== "about:blank" && document.readyState === "complete"`), `${url} did not load`, SHOWN_LIMIT_MS);
  }

  words() {
    return this.evaluate(`[document.title, document.body.innerText, ...[...document.querySelectorAll("input:not([type=password]), textarea")].map((field) => field.value)].join("\\n")`);
  }

  async waitFor(find, what) {
    try {
      return await until(find, what, SHOWN_LIMIT_MS);
    } catch {
      throw new Error(`the page never showed ${what}, but:\n${(await this.words()).slice(-WORDS_IN_A_PROBLEM)}`);
    }
  }

  shows(words) {
    return this.waitFor(async () => (await this.words()).includes(words), `"${words}"`);
  }

  placeOf(selector, words = "") {
    return this.waitFor(() => this.evaluate(`(() => { const found = ${elementWith(selector, words)}; if (!found) return null; found.scrollIntoView({ block: "nearest" }); const { x, y, width, height } = found.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`), `a ${selector} with "${words}"`);
  }

  async point({ x, y }) {
    await this.evaluate(`(() => { const dot = document.getElementById("${POINTER}") ?? document.documentElement.appendChild(Object.assign(document.createElement("div"), { id: "${POINTER}" })); dot.style.cssText = "position:fixed;z-index:99999;pointer-events:none;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;border:3px solid #fff;background:rgba(255,255,255,.25);box-sizing:border-box;left:${x}px;top:${y}px"; })()`);
  }

  hidePointer() {
    return this.evaluate(`document.getElementById("${POINTER}")?.remove()`);
  }

  async click(place) {
    for (const type of ["mousePressed", "mouseReleased"]) await this.send("Input.dispatchMouseEvent", { type, ...place, button: "left", clickCount: 1 });
  }

  scroll(selector, to) {
    return this.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}); box.scrollTop = ${to === "end" ? "box.scrollHeight" : 0}; })()`);
  }

  type(text) {
    return this.send("Input.insertText", { text });
  }

  async enter() {
    for (const type of ["keyDown", "keyUp"]) await this.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
  }

  async picture() {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  }
}

export async function startChrome(trial, program, home) {
  const profile = join(home, "chrome");
  const temporary = join(home, "tmp");
  mkdirSync(temporary);
  const child = spawn(program, [...FLAGS, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", env: environmentFor(home, { TMPDIR: temporary, TEMP: temporary, TMP: temporary }) });
  const ended = new Promise((done) => child.on("exit", done).on("error", done));
  trial.onEnd(async () => {
    child.kill();
    await ended;
  });
  const portFile = join(profile, "DevToolsActivePort");
  const [port, path] = await until(() => existsSync(portFile) && /^\d+\n\S+/.test(readFileSync(portFile, "utf8")) && readFileSync(portFile, "utf8").split("\n"), "Chrome did not start");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((done, failed) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", () => failed(new Error("Chrome does not take a connection")), { once: true });
  });
  const connection = new Connection(socket);

  return async function newPage(size, { isPhone = false } = {}) {
    const { browserContextId } = await connection.send("Target.createBrowserContext");
    const { targetId } = await connection.send("Target.createTarget", { url: "about:blank", browserContextId, ...size });
    const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page((method, params) => connection.send(method, params, sessionId), size);
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: isPhone });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: isPhone });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    return page;
  };
}
