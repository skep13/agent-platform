import type { CSSProperties } from "react";

/*
 * Oriel's pixel marks. Each is a bitmap: "#" is the text colour, "t" the accent,
 * "." empty. The same bitmap draws the SVG icon and the terminal art, where two
 * pixel rows share one line of half-block characters (▀ ▄ █), so a pixel is square.
 * "b" is the background colour, for eyes and cut-outs inside a filled shape.
 */
export const bitmaps: Record<string, string[]> = {
  oriole: [
    "........###...",
    ".......#####..",
    ".......##b####",
    ".......#####..",
    "..##..#tttt#..",
    "..####ttttt#..",
    "...###tttttt..",
    "....##tttttt..",
    ".....##tttt...",
    ".......#..#...",
    ".....########.",
    "..............",
  ],
  owl: [
    ".#........#.",
    ".##......##.",
    ".##########.",
    "#tttt##tttt#",
    "#tbbt##tbbt#",
    "#tttt##tttt#",
    "#####bb#####",
    "############",
    "##b######b##",
    ".##b####b##.",
    "..########..",
    "...#....#...",
  ],
  cat: [
    "tttttttttttt",
    "ttt#ttt#tttt",
    "ttt##t##tttt",
    "ttt#####tttt",
    "ttt#b#b#tttt",
    "ttt#####tttt",
    "tt#######ttt",
    "tt########tt",
    "t#########tt",
    "t##########t",
    "t##########t",
    "############",
  ],
  fox: [
    "#..........#",
    "##........##",
    "#t#......#t#",
    "#tt######tt#",
    "############",
    "##bb####bb##",
    "############",
    ".##########.",
    "..###bb###..",
    "...######...",
    "....####....",
    ".....##.....",
  ],
  bay: [
    "...########...",
    "..##########..",
    ".############.",
    ".#.#tttttt#.#.",
    ".#.#tttttt#.#.",
    ".#.#tttttt#.#.",
    ".#.#tttttt#.#.",
    ".#.#tttttt#.#.",
    ".#.#tttttt#.#.",
    ".############.",
    "..##########..",
    "...########...",
    ".....####.....",
    "......##......",
  ],
  "pixel-prompt": [
    ".##########.",
    "############",
    "##..########",
    "###..#######",
    "####..######",
    "#####..#####",
    "####..######",
    "###..#######",
    "##..###tttt#",
    "############",
    "############",
    ".##########.",
  ],
  arch: [
    ".....####.....",
    "...########...",
    "..###....###..",
    "..##......##..",
    ".##........##.",
    ".##........##.",
    ".##tttttttt##.",
    ".##tttttttt##.",
    ".##tttttttt##.",
    ".##tttttttt##.",
    ".############.",
    "##############",
  ],
};

const fill = (c: string) => (c === "#" ? "var(--text)" : c === "t" ? "var(--accent)" : c === "b" ? "var(--bg)" : null);

/** A bitmap as an SVG icon, centred in a square. */
export function PixelMark({ id, className = "size-6", label = "Oriel logo" }: { id: string; className?: string; label?: string }) {
  const rows = bitmaps[id]!;
  const w = rows[0]!.length;
  const h = rows.length;
  const side = Math.max(w, h) + 2;
  const ox = (side - w) / 2;
  const oy = (side - h) / 2;
  return (
    <svg viewBox={`0 0 ${side} ${side}`} className={className} role="img" aria-label={label} shapeRendering="crispEdges">
      {rows.flatMap((row, y) => [...row].map((c, x) => {
        const f = fill(c);
        return f && <rect key={`${x}-${y}`} x={ox + x} y={oy + y} width="1.02" height="1.02" fill={f} />;
      }))}
    </svg>
  );
}

/* The terminal's own colours: a terminal stays dark whatever the page does. */
const TERM = { text: "#e4e4e4", accent: "#14a39a", dim: "#86888c", bg: "#09090a" };
const termColour = (c: string | undefined) => (c === "#" ? TERM.text : c === "t" ? TERM.accent : c === "b" ? TERM.bg : null);

/** ORIEL in 3×5 block letters, padded to six rows so it fits three half-block lines. */
const LETTERS: Record<string, string[]> = {
  O: ["###", "#.#", "#.#", "#.#", "###"],
  R: ["##.", "#.#", "##.", "#.#", "#.#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  E: ["###", "#..", "##.", "#..", "###"],
  L: ["#..", "#..", "#..", "#..", "###"],
};
const word = (text: string) => {
  const rows = Array.from({ length: 6 }, (_, r) => [...text].map((ch) => (r < 5 ? LETTERS[ch]![r]! : "...")).join("."));
  return rows;
};

type Cell = { ch: string; fg?: string; bg?: string; lit: boolean };

/** Two pixel rows into one line of half-block characters. */
function halfBlocks(rows: string[]): Cell[][] {
  const out: Cell[][] = [];
  for (let y = 0; y < rows.length; y += 2) {
    const top = rows[y]!;
    const bottom = rows[y + 1] ?? "";
    out.push([...top].map((t, x) => {
      const b = bottom[x];
      const ft = termColour(t);
      const fb = termColour(b);
      const lit = t === "t" || b === "t";
      if (!ft && !fb) return { ch: " ", lit };
      if (ft && fb && ft === fb) return { ch: "█", fg: ft, lit };
      if (ft && !fb) return { ch: "▀", fg: ft, lit };
      if (!ft && fb) return { ch: "▄", fg: fb, lit };
      return { ch: "▀", fg: ft!, bg: fb!, lit };
    }));
  }
  return out;
}

/** The splash a terminal would print: the mark, ORIEL beside it, then a line of status. Lines appear in turn and the lit pixels switch on last. */
export function TerminalArt({ id, play = 0 }: { id: string; play?: number }) {
  const art = halfBlocks(bitmaps[id]!);
  const name = halfBlocks(word("ORIEL"));
  const offset = Math.max(0, Math.floor((art.length - name.length) / 2));
  const lines = art.map((cells, i) => ({ cells, name: name[i - offset] }));
  const style = (c: Cell): CSSProperties => ({ color: c.fg, background: c.bg, animationDelay: c.lit ? `calc(var(--m) * ${700 + lines.length * 70}ms)` : undefined });
  return (
    <div key={play} className="overflow-hidden rounded-ui-lg border border-[#222325] bg-[#09090a] font-mono shadow-2xl">
      <div className="flex items-center gap-1.5 border-b border-[#222325] px-3 py-2">
        {["#ff5f57", "#febc2e", "#28c840"].map((c) => <span key={c} className="size-2.5 rounded-full" style={{ background: c }} />)}
        <span className="ml-2 text-micro text-[#86888c]">zsh</span>
      </div>
      <div className="p-4 text-[0.8rem] leading-[1.15] whitespace-pre">
        <div className="mb-2 text-[#e4e4e4]"><span style={{ color: TERM.accent }}>$</span> oriel</div>
        {lines.map((l, i) => (
          <div key={i} className="h-[1em] leading-none animate-fade-in" style={{ animationDelay: `calc(var(--m) * ${200 + i * 70}ms)` }}>
            {l.cells.map((c, x) => <span key={x} className={c.lit ? "animate-flicker" : undefined} style={style(c)}>{c.ch}</span>)}
            {l.name && (
              <>
                <span>{"   "}</span>
                {l.name.map((c, x) => <span key={x} style={{ color: c.fg, background: c.bg }}>{c.ch}</span>)}
              </>
            )}
          </div>
        ))}
        <div className="mt-3 animate-fade-in" style={{ color: TERM.dim, animationDelay: `calc(var(--m) * ${300 + lines.length * 70}ms)` }}>
          your own AI agent <span style={{ color: TERM.text }}>·</span> qwen4 on your computer <span style={{ color: TERM.text }}>·</span> 3 jobs waiting
        </div>
        <div className="mt-1 animate-fade-in" style={{ animationDelay: `calc(var(--m) * ${450 + lines.length * 70}ms)` }}>
          <span style={{ color: TERM.accent }}>›</span> <span className="inline-block h-[1em] w-[0.55em] translate-y-[0.15em] animate-caret" style={{ background: TERM.accent }} />
        </div>
      </div>
    </div>
  );
}
