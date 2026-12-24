// Draws the snow theme: a pine wood in characters, and the flakes that fall over it, for dark and light.
//   node brand/snow/build.mjs           write the pictures next to this file
//   node brand/snow/build.mjs --check   fail if they are out of date
// Flat colours only, close to the page's own, and the trees keep to the sides so text stays easy to read.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const W = 1600, H = 1000;
const FONT = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

const LOOKS = {
  dark: {
    hills: ["#0f1112", "#121516", "#16191a"], drift: "#3a4346", cap: ["#1d2325", "#66757a"],
    far: ["#0c1312", "#1b302e"], middle: ["#0c1817", "#25504b"], near: ["#0b1514", "#1f453f"],
    wall: "#101415", roof: "#77868b", window: "#5fd6cc", flakes: "#a9b8bc",
  },
  light: {
    hills: ["#eef0ee", "#e9edeb", "#e3e9e7"], drift: "#c3cfcc", cap: ["#ffffff", "#b9c8c5"],
    far: ["#e6edea", "#c6d8d4"], middle: ["#d9e6e3", "#9dc0ba"], near: ["#d0e0dc", "#8cb3ac"],
    wall: "#d3dddb", roof: "#93a8a5", window: "#0b7a73", flakes: "#9db0b0",
  },
};

/** The same "random" numbers on every run, so a rebuild changes nothing. */
function dice(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const text = (marks, size, colour, more = "") => marks.length === 0 ? "" :
  `<text x="${marks.map((m) => m[0]).join(" ")}" y="${marks.map((m) => m[1]).join(" ")}" font-size="${size}" fill="${colour}"${more}>${marks.map((m) => m[2]).join("")}</text>`;

/** The ground: how high the snow lies at x, for the back, middle and front drift. It rises towards both sides. */
const ground = [
  (x) => 760 - 60 * Math.abs(x / 800 - 1) ** 1.6 + 8 * Math.sin(x / 150),
  (x) => 830 - 40 * Math.abs(x / 800 - 1) ** 1.6 + 11 * Math.sin(x / 210 + 2),
  (x) => 910 - 26 * Math.abs(x / 800 - 1) ** 1.6 + 10 * Math.sin(x / 260 + 4),
];

function drift(level, look, seed) {
  const roll = dice(seed), at = ground[level], marks = [];
  let edge = `M0 ${H}`;
  for (let x = 0; x <= W; x += 40) edge += `L${x} ${Math.round(at(x))}`;
  for (let x = 6; x < W; x += 12) {
    const side = Math.abs(x / 800 - 1);
    for (let row = 0; row < 3; row++) if (roll() < (row ? 0.12 : 0.5) * side) marks.push([x, Math.round(at(x)) + 9 + row * 13, "_.-~"[Math.floor(roll() * 4)]]);
  }
  return `<path d="${edge}L${W} ${H}z" fill="${look.hills[level]}"/>${text(marks, 11, look.drift)}`;
}

/** Pines as rows of cells: tiers that widen and tuck back in, snow on whatever sticks out past the row above. */
function wood(pines, cell, [tile, needle], look, seed) {
  const roll = dice(seed), [w, h] = cell, needles = [], snow = [];
  let shade = "", white = "";
  for (const [x, foot, rows] of pines) {
    let above = -1;
    for (let row = 0; row < rows; row++) {
      const trunk = row === rows - 1, tier = row % 4;
      const half = trunk ? 0 : Math.round(row * 0.27 + tier * 0.6);
      const y = foot - (rows - row) * h;
      shade += `M${x - half * w - w / 2} ${y}h${(half * 2 + 1) * w}v${h}H${x - half * w - w / 2}z`;
      for (let i = -half; i <= half; i++) {
        const cx = x + i * w, capped = !trunk && Math.abs(i) > above && roll() < 0.7;
        if (capped) white += `M${cx - w / 2} ${y}h${w}v${h}h-${w}z`;
        (capped ? snow : needles).push([cx, y + Math.round(h * 0.8), trunk ? "|" : row === 0 ? "^" : roll() < 0.1 ? ":" : i < 0 ? "/" : i > 0 ? "\\" : "|"]);
      }
      above = half;
    }
  }
  const size = h - 1;
  return `<path d="${shade}" fill="${tile}"/><path d="${white}" fill="${look.cap[0]}"/>${text(needles, size, needle)}${text(snow, size, look.cap[1])}`;
}

/** A row of pines between two points, thinning out towards the middle of the picture. */
function row(from, to, step, level, tall, sink, seed) {
  const roll = dice(seed), pines = [];
  for (let x = from; x <= to; x += step * (0.7 + roll() * 0.8)) {
    const side = Math.min(1, Math.abs(x / 800 - 1) * 1.25);
    pines.push([Math.round(x), Math.round(ground[level](x)) + sink, Math.max(4, Math.round(tall * side * (0.65 + roll() * 0.45)))]);
  }
  return pines;
}

function cabin(look) {
  const x = 1236, y = Math.round(ground[1](x)) + 10, cell = 11;
  const line = (s, n) => [...s].map((c, i) => [x + i * cell, y - 32 + n * 16, c]).filter((m) => m[2] !== " ");
  return `<path d="M${x - 5} ${y - 28}h66v32h-66z" fill="${look.wall}"/>` +
    text([...line("  /^\\", 0), ...line("/_____\\", 1).map(([a, b, c]) => [a - 5, b, c])], 16, look.roof) +
    text(line("|    |", 2), 16, look.roof) + text(line("  []", 2), 16, look.window, ' font-weight="700"');
}

function scene(look) {
  const far = [...row(20, 560, 30, 0, 10, 8, 1), ...row(1060, 1590, 34, 0, 10, 8, 2)];
  const middle = [...row(10, 330, 78, 1, 17, 22, 3), ...row(1350, 1600, 84, 1, 16, 22, 4)];
  const near = [...row(-10, 210, 120, 2, 23, 60, 5), ...row(1450, 1610, 110, 2, 21, 60, 6)];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice" font-family="${FONT}" text-anchor="middle">` +
    drift(0, look, 11) + wood(far, [8, 11], look.far, look, 21) + drift(1, look, 12) + cabin(look) +
    wood(middle, [11, 15], look.middle, look, 22) + drift(2, look, 13) + wood(near, [15, 20], look.near, look, 23) + "</svg>\n";
}

/** A square of flakes that meets itself at every edge, so it can repeat and fall for ever. */
function flakes(look, side, count, size, opacity, seed) {
  const roll = dice(seed), marks = [];
  const inside = () => Math.round(size + roll() * (side - size * 2));
  for (let i = 0; i < count; i++) marks.push([inside(), inside(), "**..+.'"[Math.floor(roll() * 7)]]);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" font-family="${FONT}" text-anchor="middle">${text(marks, size, look.flakes, ` fill-opacity="${opacity}"`)}</svg>\n`;
}

const out = {};
for (const [name, look] of Object.entries(LOOKS)) {
  out[`${name}.svg`] = scene(look);
  out[`flakes-${name}.svg`] = flakes(look, 480, 13, 20, 0.55, 31);
  out[`flakes-far-${name}.svg`] = flakes(look, 360, 15, 12, 0.4, 37);
}
const old = Object.entries(out).filter(([file, svg]) => {
  try { return readFileSync(join(here, file), "utf8").replace(/\r\n/g, "\n") !== svg; } catch { return true; }
}).map(([file]) => file);
if (!process.argv.includes("--check")) for (const file of old) writeFileSync(join(here, file), out[file]);
else if (old.length) { console.error(`brand/snow is out of date (${old.join(", ")}): run node brand/snow/build.mjs`); process.exit(1); }
