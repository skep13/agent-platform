// The start-up banner: the Extension icon (a blue square with a smaller red square added at its
// corner) drawn in half-block pixels, with live status beside it. Plain lines when the output is
// not a terminal or NO_COLOR is set, so logs stay readable.

const BLUE = "#3a67e0";
const RED = "#c8203e";
const INK = "#e8e9ec";
const DIM = "#8a8f99";
const SKY = "#7aa2ff";
const OK = "#4fc58c";

type Px = string | null;
type Piece = [text: string, fg?: string];

export interface BannerInfo {
  name: string;
  version: string;
  url: string;
  providers: { id: string; online: boolean; models: number; error?: string }[];
  slots: { router?: string | null; worker?: string | null; overseer?: string | null };
}

function iconGrid(w = 24, h = 22): Px[][] {
  const g: Px[][] = Array.from({ length: h }, () => Array<Px>(w).fill(null));
  const inBox = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) =>
    x >= x0 && x < x1 && y >= y0 && y < y1 && !((x === x0 || x === x1 - 1) && (y === y0 || y === y1 - 1));
  for (let y = 0; y < h; y++) {
    const row = g[y]!;
    for (let x = 0; x < w; x++) {
      if (inBox(x, y, 1, 8, 15, 22)) row[x] = BLUE;
      // The gap that separates the extension from the square.
      if (row[x] && x >= 13 && x < 23 && y >= 1 && y < 11) row[x] = null;
      if (inBox(x, y, 14, 2, 22, 10)) row[x] = RED;
    }
  }
  return g;
}

function rgb(hex: string): string {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(";");
}

/** Two pixel rows per text line, using upper and lower half blocks. */
function iconLines(): string[] {
  const g = iconGrid();
  const out: string[] = [];
  for (let y = 0; y < g.length; y += 2) {
    let line = "";
    for (let x = 0; x < (g[0]?.length ?? 0); x++) {
      const t = g[y]?.[x] ?? null;
      const b = g[y + 1]?.[x] ?? null;
      if (t && b && t === b) line += `\x1b[38;2;${rgb(t)}m█\x1b[0m`;
      else if (t && b) line += `\x1b[38;2;${rgb(t)};48;2;${rgb(b)}m▀\x1b[0m`;
      else if (t) line += `\x1b[38;2;${rgb(t)}m▀\x1b[0m`;
      else if (b) line += `\x1b[38;2;${rgb(b)}m▄\x1b[0m`;
      else line += " ";
    }
    out.push(line);
  }
  return out;
}

function paint(pieces: Piece[]): string {
  return pieces.map(([t, fg]) => (fg ? `\x1b[38;2;${rgb(fg)}m${t}\x1b[0m` : t)).join("");
}

function statusLines(info: BannerInfo): Piece[][] {
  const online = info.providers.filter((p) => p.online);
  const models = online.reduce((n, p) => n + p.models, 0);
  const square = (good: boolean): Piece => ["■ ", good ? BLUE : RED];
  const row = (good: boolean, label: string, value: Piece[]): Piece[] => [square(good), [label.padEnd(9), DIM], ...value];
  const rows: Piece[][] = [
    [[info.name.toLowerCase(), INK], [`  v${info.version}`, DIM]],
    [["your own AI agent", DIM]],
    [],
    row(true, "core", [[info.url, SKY]]),
    row(models > 0, "models", models > 0
      ? [[`${models} online`, OK], [online.length ? ` · ${online.map((p) => p.id).join(", ")}` : "", DIM]]
      : [["none online", DIM]]),
    row(!!info.slots.router, "router", [[info.slots.router ?? "not set", info.slots.router ? INK : DIM]]),
    row(!!info.slots.worker, "worker", [[info.slots.worker ?? "not set", info.slots.worker ? INK : DIM]]),
  ];
  for (const p of info.providers.filter((p) => !p.online)) {
    rows.push(row(false, p.id, [[`offline${p.error ? ` (${p.error})` : ""}`, DIM]]));
  }
  return rows;
}

function plain(info: BannerInfo): string {
  const lines = info.providers.map((p) => `provider ${p.id}: ${p.online ? `${p.models} models` : `offline (${p.error ?? "unknown"})`}`);
  lines.push(`slots: router=${info.slots.router ?? "-"} worker=${info.slots.worker ?? "-"} overseer=${info.slots.overseer ?? "-"}`);
  lines.push(`${info.name} core on ${info.url}`);
  return lines.join("\n");
}

/** The banner to print at start-up. Plain lines unless stdout is a colour terminal. */
export function banner(info: BannerInfo, opts: { tty?: boolean; env?: NodeJS.ProcessEnv } = {}): string {
  const env = opts.env ?? process.env;
  const tty = opts.tty ?? process.stdout.isTTY === true;
  if (!tty || env.NO_COLOR || env.TERM === "dumb") return plain(info);
  const icon = iconLines();
  const status = statusLines(info);
  const top = 2; // start the text a little below the top of the icon
  const height = Math.max(icon.length, status.length + top);
  const out: string[] = [""];
  for (let i = 0; i < height; i++) {
    const left = icon[i] ?? " ".repeat(24);
    const right = status[i - top];
    out.push(`  ${left}    ${right ? paint(right) : ""}`.trimEnd());
  }
  out.push("");
  return out.join("\n");
}
