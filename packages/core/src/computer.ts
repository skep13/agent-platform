import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { widePath } from "./accounts.js";

/**
 * Another computer for the agent, usually a virtual machine: it sees the screen and uses the mouse and keyboard there.
 * Everything goes through the owner's own ssh, so there is no port to open and no password to keep.
 */
export interface ComputerSettings {
  /** As the owner types it after ssh: a name from ~/.ssh/config, or user@address. */
  host: string;
  /** The agent may use it. */
  isOn: boolean;
}

export interface Look {
  /** JPEG, base64. */
  picture: string;
  /** Size of the picture. Positions are given in it. */
  width: number;
  height: number;
}

export type Act =
  | { type: "click" | "double_click" | "right_click" | "move"; x: number; y: number }
  | { type: "drag"; x: number; y: number; toX: number; toY: number }
  | { type: "type"; text: string }
  | { type: "key"; key: string }
  | { type: "scroll"; x: number; y: number; isUp: boolean; steps: number };

export class ComputerError extends Error {}

export type Ssh = (host: string, script: string, signal?: AbortSignal) => Promise<{ code: number | null; out: Buffer; err: string }>;

const LONGEST_SIDE = 1280;
const MOST_TEXT = 2_000;
const MOST_UNUSUAL = 100;
const MOST_BYTES = 12_000_000;
const LIMIT_MS = 30_000;
const SETTLE_SECONDS = 0.7;
const FRAME_MS = 700;
const MISSING = 90;
const NO_SCREEN = 91;

const HOST = /^(?!-)[A-Za-z0-9_.@:%-]{1,200}$/;
const KEY = /^[A-Za-z0-9_]{1,24}(\+[A-Za-z0-9_]{1,24}){0,3}$/;
/** What people and models call a key, as X calls it. */
const KEY_NAMES: Record<string, string> = { enter: "Return", esc: "Escape", backspace: "BackSpace", del: "Delete", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", up: "Up", down: "Down", left: "Left", right: "Right", tab: "Tab", space: "space", pageup: "Prior", pagedown: "Next", cmd: "super", win: "super", control: "ctrl", option: "alt", escape: "Escape", return: "Return", delete: "Delete", home: "Home", end: "End" };

export const isHost = (host: string): boolean => HOST.test(host);
const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;
export const keyOf = (key: string): string | null => {
  const named = key.trim().split(/\s*\+\s*/).map((part) => KEY_NAMES[part.toLowerCase()] ?? (/^(ctrl|alt|shift|super)$/i.test(part) ? part.toLowerCase() : part)).join("+");
  return KEY.test(named) ? named : null;
};

// The first screen of whoever is signed in there, as an ssh session has none of its own.
// Without a UTF-8 language, xdotool refuses every letter outside English.
const START = `case "\${LC_ALL:-$LANG}" in *[Uu][Tt][Ff]*) ;; *) export LC_ALL=C.UTF-8 ;; esac
export DISPLAY="\${DISPLAY:-:0}"
if [ -z "$XAUTHORITY" ]; then for f in "$HOME/.Xauthority" "/run/user/$(id -u)/gdm/Xauthority"; do if [ -r "$f" ]; then export XAUTHORITY="$f"; break; fi; done; fi
for t in xdotool import; do command -v "$t" >/dev/null 2>&1 || { echo "$t" >&2; exit ${MISSING}; }; done
size=$(xdotool getdisplaygeometry 2>/dev/null) || exit ${NO_SCREEN}
`;
const PICTURE = `echo "$size"
import -silent -window root -resize '${LONGEST_SIDE}x${LONGEST_SIDE}>' -quality 72 jpg:-
`;

/** Line breaks go as the Return key, which xdotool's own typing leaves out. A letter no key has needs a moment to be put on one. */
const typing = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .split(/(\n|[^\x20-\x7e\t\n]+)/)
    .filter(Boolean)
    .map((part) => (part === "\n" ? "xdotool key --clearmodifiers Return" : `xdotool type --clearmodifiers --delay ${/^[\x20-\x7e\t]*$/.test(part) ? 8 : 80} -- ${quote(part)}`))
    .join(" && ");

/** One action as xdotool takes it, with positions on the real screen. */
export function commandFor(act: Act, scale: number): string {
  const at = (x: number, y: number) => {
    if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= LONGEST_SIDE)) throw new ComputerError("Give x and y as a position in the last picture.");
    return `${Math.round(x * scale)} ${Math.round(y * scale)}`;
  };
  switch (act.type) {
    case "move":
      return `xdotool mousemove --sync ${at(act.x, act.y)}`;
    case "click":
      return `xdotool mousemove ${at(act.x, act.y)} click 1`;
    case "double_click":
      return `xdotool mousemove ${at(act.x, act.y)} click --repeat 2 --delay 80 1`;
    case "right_click":
      return `xdotool mousemove ${at(act.x, act.y)} click 3`;
    case "drag":
      return `xdotool mousemove ${at(act.x, act.y)} mousedown 1 sleep 0.15 mousemove ${at(act.toX, act.toY)} sleep 0.15 mouseup 1`;
    case "scroll":
      return `xdotool mousemove ${at(act.x, act.y)} click --repeat ${Math.min(20, Math.max(1, Math.round(act.steps) || 3))} --delay 30 ${act.isUp ? 4 : 5}`;
    case "key": {
      const key = keyOf(act.key);
      if (!key) throw new ComputerError("Give one key or a combination, such as Return, Escape or ctrl+s.");
      return `xdotool key --clearmodifiers ${key}`;
    }
    case "type":
      if (!act.text || act.text.length > MOST_TEXT) throw new ComputerError(`Give the text to type, up to ${MOST_TEXT} characters at once.`);
      if (act.text.replace(/[\x20-\x7e\s]/g, "").length > MOST_UNUSUAL) throw new ComputerError("That is a lot of letters no key has. Write it to a file there over ssh, or type it in parts.");
      return typing(act.text);
  }
}

/** The ssh of this computer, with one connection kept for a minute so each look is quick. */
export const overSsh =
  (sockets: string): Ssh =>
  (host, script, signal) =>
    new Promise((resolve, reject) => {
      const shared = process.platform === "win32" ? [] : ["-o", "ControlMaster=auto", "-o", `ControlPath=${join(sockets, "%C")}`, "-o", "ControlPersist=60"];
      const child = spawn("ssh", ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", ...shared, "--", host, "sh -s"], { env: { ...process.env, PATH: widePath() }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      let size = 0;
      let err = "";
      const end = () => child.kill("SIGKILL");
      const timer = setTimeout(end, LIMIT_MS);
      signal?.addEventListener("abort", end, { once: true });
      child.stdout.on("data", (b: Buffer) => ((size += b.length) > MOST_BYTES ? end() : void out.push(b)));
      child.stderr.on("data", (b: Buffer) => (err = (err + b.toString()).slice(-2_000)));
      child.stdin.on("error", () => undefined);
      child.on("error", (e) => (clearTimeout(timer), reject(new ComputerError(`ssh did not start: ${e.message}`))));
      // The kept connection holds the pipes open, so "close" may never come.
      child.on("exit", (code) => setTimeout(() => (clearTimeout(timer), signal?.removeEventListener("abort", end), child.stdout.destroy(), child.stderr.destroy(), resolve({ code, out: Buffer.concat(out), err })), 30));
      child.stdin.end(script);
    });

function whyNot(host: string, code: number | null, err: string): string {
  if (code === MISSING) return `${host} is missing a program (${err.trim().split("\n").at(-1)}). On Debian or Ubuntu, install both with: sudo apt install xdotool imagemagick`;
  if (code === NO_SCREEN) return `Nobody is signed in on ${host}'s screen, or it uses Wayland. It needs a desktop on Xorg with a user signed in.`;
  if (code === null) return `${host} did not answer in time.`;
  if (code === 255) return `ssh could not reach ${host}: ${err.trim().split("\n").at(-1) || "no reason given"}. It has to work from a terminal without typing a password.`;
  return `${host} said: ${err.trim().slice(-300) || `it stopped with ${code}`}`;
}

export class Computer {
  private file: string;
  private ssh: Ssh;
  private now: ComputerSettings;
  /** The chat that uses it. One at a time: there is one mouse. */
  private holder: string | null = null;
  /** The chat whose owner has the mouse. The agent waits. */
  private takenIn: string | null = null;
  private waiting = new Set<string>();
  private back = new Set<() => void>();
  /** Pixels of the screen for each of the picture. Unknown until it was seen. */
  private scale: number | null = null;
  private viewers = new Set<(look: Look) => void>();
  private hands: Promise<unknown> = Promise.resolve();
  private isLooping = false;

  constructor(home: string, ssh?: Ssh) {
    this.file = join(home, "computer.json");
    const sockets = join(home, "ssh");
    this.ssh = ssh ?? overSsh(sockets);
    if (!ssh) mkdirSync(sockets, { recursive: true, mode: 0o700 });
    this.now = { host: "", isOn: false };
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as Partial<ComputerSettings>;
      if (typeof saved.host === "string" && isHost(saved.host)) this.now = { host: saved.host, isOn: saved.isOn === true };
    } catch {
      /* none set up */
    }
  }

  get settings(): ComputerSettings {
    return { ...this.now };
  }

  get isReady(): boolean {
    return this.now.isOn && this.now.host !== "";
  }

  set(given: Partial<ComputerSettings>): void {
    const host = given.host?.trim() ?? this.now.host;
    if (host && !isHost(host)) throw new ComputerError("Give it as you would after ssh: a name from your ssh settings, or user@address.");
    if (host !== this.now.host) this.scale = null;
    this.now = { host, isOn: host !== "" && (given.isOn ?? this.now.isOn) };
    writeFileSync(this.file, `${JSON.stringify(this.now, null, 2)}\n`, { mode: 0o600 });
  }

  private async run(script: string, signal?: AbortSignal): Promise<Buffer> {
    if (!this.now.host) throw new ComputerError("No computer is set up. The owner can add one in Settings.");
    const { code, out, err } = await this.ssh(this.now.host, START + script, signal);
    if (signal?.aborted) throw new ComputerError("Stopped.");
    if (code !== 0) throw new ComputerError(whyNot(this.now.host, code, err));
    return out;
  }

  private read(out: Buffer): Look {
    const line = out.indexOf(10);
    const [width = 0, height = 0] = out.subarray(0, Math.max(0, line)).toString().split(" ").map(Number);
    const picture = out.subarray(line + 1);
    if (!(width > 0 && height > 0) || picture[0] !== 0xff || picture[1] !== 0xd8) throw new ComputerError(`${this.now.host} sent no picture of its screen.`);
    const scale = Math.max(1, Math.max(width, height) / LONGEST_SIDE);
    this.scale = scale;
    return { picture: picture.toString("base64"), width: Math.round(width / scale), height: Math.round(height / scale) };
  }

  async look(signal?: AbortSignal): Promise<Look> {
    return this.read(await this.run(PICTURE, signal));
  }

  /** Does it, waits for the screen to settle, and looks. */
  async act(act: Act, signal?: AbortSignal): Promise<Look> {
    if (this.scale === null) await this.look(signal);
    return this.read(await this.run(`{ ${commandFor(act, this.scale ?? 1)}; } || exit 1\nsleep ${SETTLE_SECONDS}\n${PICTURE}`, signal));
  }

  /** The owner's own click or key. The live view shows what comes of it. */
  async byOwner(chat: string, act: Act): Promise<void> {
    if (this.takenIn !== chat) throw new ComputerError("Take over first.");
    const script = `${commandFor(act, this.scale ?? 1)}\n`;
    // One after another, as the owner did them.
    const done = this.hands.then(() => this.run(script));
    this.hands = done.catch(() => undefined);
    await done;
  }

  /** Waits while the owner has the mouse. False: another chat uses it. */
  async claim(chat: string, signal?: AbortSignal): Promise<boolean> {
    if (this.holder && this.holder !== chat) return false;
    this.holder = chat;
    while (this.takenIn && !signal?.aborted) await this.untilBack(signal);
    return !signal?.aborted;
  }

  /** The chat's turn is over. */
  release(chat: string): void {
    if (this.holder === chat) this.holder = null;
    this.waiting.delete(chat);
  }

  take(chat: string): void {
    if (this.holder && this.holder !== chat) throw new ComputerError("Another chat is using it.");
    this.takenIn = chat;
  }

  handBack(chat: string): boolean {
    if (this.takenIn !== chat) return false;
    this.takenIn = null;
    this.waiting.delete(chat);
    for (const heard of [...this.back]) heard();
    return true;
  }

  private untilBack(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const heard = () => (this.back.delete(heard), signal?.removeEventListener("abort", heard), resolve());
      this.back.add(heard);
      signal?.addEventListener("abort", heard, { once: true });
      if (signal?.aborted) heard();
    });
  }

  /** The agent asks the owner to do something there. True once they hand it back. */
  async waitForOwner(chat: string, signal?: AbortSignal): Promise<boolean> {
    this.waiting.add(chat);
    this.take(chat);
    await this.untilBack(signal);
    if (signal?.aborted && this.takenIn === chat) this.takenIn = null;
    this.waiting.delete(chat);
    return !signal?.aborted;
  }

  isWaiting = (chat: string): boolean => this.waiting.has(chat);
  isTakenIn = (chat: string): boolean => this.takenIn === chat;

  watch(show: (look: Look) => void): () => void {
    this.viewers.add(show);
    void this.loop();
    return () => void this.viewers.delete(show);
  }

  private async loop(): Promise<void> {
    if (this.isLooping) return;
    this.isLooping = true;
    while (this.viewers.size) {
      const look = await this.look().catch(() => null);
      if (look) for (const show of this.viewers) show(look);
      await new Promise((done) => setTimeout(done, look ? FRAME_MS : FRAME_MS * 6));
    }
    this.isLooping = false;
  }

  stop(): void {
    this.viewers.clear();
    for (const heard of [...this.back]) heard();
  }
}
