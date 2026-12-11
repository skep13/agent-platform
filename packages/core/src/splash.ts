/** The orb with satellites and CTENO in block letters, drawn with coloured text. */
const FONT: Record<string, string[]> = {
  N: ["1001", "1101", "1011", "1001", "1001"],
  E: ["111", "100", "110", "100", "111"],
  C: ["111", "100", "100", "100", "111"],
  T: ["111", "010", "010", "010", "010"],
  O: ["111", "101", "101", "101", "111"],
};
// Mostly white, red and blue (Marina and Arty together), with a touch of orange.
const BANDS = ["#f2f4f8", "#f2f4f8", "#4f7af0", "#4f7af0", "#d8304f"];
const ART = ["  ·     ·  ", "   ╲   ╱   ", "·──( ● )──·", "   ╱   ╲   ", "  ·     ·  "];

const fg = (hex: string, text: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m${text}\x1b[0m`;
};

/** Five lines: the orb on the left, the name beside it. Colour is optional so logs stay plain. */
export function splashLines(colour: boolean): string[] {
  const paint = (hex: string, text: string) => (colour ? fg(hex, text) : text);
  return ART.map((art, r) => {
    const dots = ["#f2f4f8", "#d8304f", "#f2f4f8", "#ff9f43"];
    let d = 0;
    const orb = [...art].map((c) => (c === "●" ? paint("#4f7af0", c) : c === "·" ? paint(dots[d++ % dots.length]!, c) : c === " " ? c : paint("#7aa2ff", c))).join("");
    const word = [..."CTENO"].map((ch) => [...FONT[ch]![r]!].map((b) => (b === "1" ? "██" : "  ")).join("")).join("  ");
    return `${orb}   ${paint(BANDS[r]!, word)}`;
  });
}

export interface WelcomeInfo {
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
  const dim = (t: string) => paint("#8b919c", t);
  const rows = [
    `${paint("#f2f4f8", "Welcome to Cteno")}  ${dim("your own AI agent")}`,
    "",
    `${dim("model   ")}${paint("#7aa2ff", info.model)}  ${dim(`mode ${info.mode}`)}`,
    `${dim("repo    ")}${info.repo}`,
    `${dim("branch  ")}${info.branch}  ${dim("(your repository is not changed until /apply)")}`,
    ...(info.delegates.length ? [`${dim("agents  ")}${info.delegates.join(", ")}`] : []),
    "",
    `${paint("#ff9f43", "Tips")}  ${dim("/help  ·  @file  ·  /mode plan  ·  /undo  ·  /apply")}`,
  ];
  const title = ` Cteno v${info.version} `;
  const inner = width - 2;
  const top = `╭─${title}${"─".repeat(Math.max(0, inner - title.length - 1))}╮`;
  const body = rows.map((r) => {
    const pad = Math.max(0, inner - 2 - strip(r).length);
    return `${paint("#4f7af0", "│")} ${r}${" ".repeat(pad)} ${paint("#4f7af0", "│")}`;
  });
  return [paint("#4f7af0", top), ...body, paint("#4f7af0", `╰${"─".repeat(inner)}╯`)];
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
    write(`\r\x1b[2K${fg("#7aa2ff", FRAMES[i++ % FRAMES.length]!)} ${fg("#8b919c", label)}`);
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
