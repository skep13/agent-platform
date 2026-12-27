import { DEFAULT_CONFIG } from "./config.js";
import { canSpell, glyphsFor } from "./letters.js";

/**
 * The start-up art: Oriel's Oriole beside the name (brand.name) in block letters, drawn with half-block
 * characters so two pixel rows share one line and a pixel is square. The bitmap is the same
 * one as the app icon (apps/chat-design/src/pixel.tsx): "#" text colour, "t" teal, "b" the
 * background, "." empty.
 */
const ORIOLE = [
  ".......###..",
  "......#####.",
  "......##b###",
  "......#####.",
  ".##..#tttt#.",
  ".####ttttt#.",
  "..###tttttt.",
  "...##tttttt.",
  "....##tttt..",
  "......#..#..",
  "....########",
  "............",
];
const DEFAULT_NAME = DEFAULT_CONFIG.brand.name;
const COLOURS: Record<string, string> = { "#": "#e4e4e4", t: "#14a39a", b: "#09090a" };

const fg = (hex: string, text: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m${text}\x1b[0m`;
};
const fgbg = (top: string, bottom: string, text: string): string => {
  const f = parseInt(top.slice(1), 16);
  const g = parseInt(bottom.slice(1), 16);
  return `\x1b[38;2;${(f >> 16) & 255};${(f >> 8) & 255};${f & 255};48;2;${(g >> 16) & 255};${(g >> 8) & 255};${g & 255}m${text}\x1b[0m`;
};

/** Two pixel rows into one line of ▀ ▄ █. */
function halfBlocks(rows: string[], colour: boolean): string[] {
  const lines: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    const top = rows[y]!;
    const bottom = rows[y + 1] ?? "";
    let line = "";
    for (let x = 0; x < top.length; x++) {
      const t = COLOURS[top[x]!];
      const b = COLOURS[bottom[x] ?? "."];
      // Without colour the background pixels ("b") would print as solid blocks, so leave them out.
      const tt = colour ? t : top[x] === "b" ? undefined : t;
      const bb = colour ? b : bottom[x] === "b" ? undefined : b;
      if (!tt && !bb) line += " ";
      else if (tt && bb && tt === bb) line += colour ? fg(tt, "█") : "█";
      else if (tt && !bb) line += colour ? fg(tt, "▀") : "▀";
      else if (!tt && bb) line += colour ? fg(bb, "▄") : "▄";
      else line += colour ? fgbg(tt!, bb!, "▀") : "█";
    }
    lines.push(line);
  }
  return lines;
}

/** The name in block letters, padded to six rows so it fills three half-block lines. */
const word = (name: string): string[] => {
  const glyphs = glyphsFor(name);
  return Array.from({ length: 6 }, (_, r) => glyphs.map((g) => (r < 5 ? g[r]! : ".".repeat(g[0]!.length))).join("."));
};

/**
 * Six lines: the logo on the left, the name beside it. Colour is optional so logs stay plain. `art` is the owner's
 * own logo; without one it is the Oriole, and with null (a logo that can't be drawn here) the name stands alone.
 */
export function splashLines(colour: boolean, name = DEFAULT_NAME, art?: string[] | null): string[] {
  const letters = canSpell(name) ? halfBlocks(word(name), colour) : [colour ? `\x1b[1m${name}\x1b[0m` : name];
  if (art === null) return letters;
  const bird = art ?? halfBlocks(ORIOLE, colour);
  const offset = Math.floor((bird.length - letters.length) / 2);
  return bird.map((line, i) => {
    const n = letters[i - offset];
    return n ? `${line}   ${n}` : line;
  });
}

export interface WelcomeInfo {
  /** The app's name, from brand.name. */
  name?: string;
  version: string;
  model: string;
  mode: string;
  repo: string;
  branch: string;
  delegates: string[];
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** A rounded box in the style of a coding-agent terminal: where you are, what is running, and a few tips. */
export function welcomeBox(info: WelcomeInfo, colour: boolean, width = 76): string[] {
  const paint = (hex: string, text: string) => (colour ? fg(hex, text) : text);
  const dim = (t: string) => paint("#86888c", t);
  const rows = [
    `${paint("#e4e4e4", `Welcome to ${info.name ?? DEFAULT_NAME}`)}  ${dim("your own AI agent")}`,
    "",
    `${dim("model   ")}${paint("#5fd6cc", info.model)}  ${dim(`mode ${info.mode}`)}`,
    `${dim("repo    ")}${info.repo}`,
    `${dim("branch  ")}${info.branch}  ${dim("(your repository is not changed until /apply)")}`,
    ...(info.delegates.length ? [`${dim("agents  ")}${info.delegates.join(", ")}`] : []),
    "",
    `${paint("#5fd6cc", "Tips")}  ${dim("/help  ·  @file  ·  /mode plan  ·  /undo  ·  /apply")}`,
  ];
  const title = ` ${info.name ?? DEFAULT_NAME} v${info.version} `;
  const inner = width - 2;
  const top = `╭─${title}${"─".repeat(Math.max(0, inner - title.length - 1))}╮`;
  const body = rows.map((r) => {
    const pad = Math.max(0, inner - 2 - strip(r).length);
    return `${paint("#14a39a", "│")} ${r}${" ".repeat(pad)} ${paint("#14a39a", "│")}`;
  });
  return [paint("#14a39a", top), ...body, paint("#14a39a", `╰${"─".repeat(inner)}╯`)];
}

/** One quiet line under each answer: mode, model, how full the context is, and what changed. */
export function statusLine(parts: { mode: string; model: string; contextPct: number; changes: number }, colour: boolean): string {
  const text = `${parts.mode} · ${parts.model} · context ${parts.contextPct}% · ${parts.changes} file${parts.changes === 1 ? "" : "s"} changed`;
  return colour ? fg("#8b919c", text) : text;
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A spinner on the current line. start() shows it, stop() wipes it. Safe to call either twice. */
export function createSpinner(write: (t: string) => void, label = "thinking", setTimer = setInterval, clearTimer = clearInterval) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let i = 0;
  let shown = false;
  const draw = () => {
    shown = true;
    write(`\r\x1b[2K${fg("#14a39a", FRAMES[i++ % FRAMES.length]!)} ${fg("#86888c", label)}`);
  };
  return {
    start() {
      if (timer) return;
      draw();
      timer = setTimer(draw, 90);
      (timer as { unref?: () => void }).unref?.();
    },
    stop() {
      if (timer) clearTimer(timer);
      timer = undefined;
      if (shown) write("\r\x1b[2K");
      shown = false;
    },
  };
}

/** The line above the input: a quiet rule, so the prompt stands apart from the output. */
export function inputRule(width = 76): string {
  return fg("#3a3e46", "─".repeat(width));
}
