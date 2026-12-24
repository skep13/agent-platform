// Draws the flakes of the snow theme, for dark and light.
//   node brand/snow/build.mjs           write the pictures next to this file
//   node brand/snow/build.mjs --check   fail if they are out of date
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const COLOURS = { dark: ["#e4e4e4", "#14a39a"], light: ["#9fb2b4", "#0f8f87"] }; // the bird's own white and teal

/** The same "random" numbers on every run, so a rebuild changes nothing. */
function dice(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Flakes as pixel art, like the Oriel bird.
const SHAPES = [
  ["...#...", ".#.#.#.", "..###..", "#######", "..###..", ".#.#.#.", "...#..."],
  ["#.#.#", ".###.", "#####", ".###.", "#.#.#"],
  [".#.", "###", ".#."],
  ["#.#", ".#.", "#.#"],
  ["##", "##"],
  ["#"],
];

/** The filled runs of a shape as one path, at x and y, with squares of this many pixels. */
const draw = (shape, x, y, cell) => shape.flatMap((row, r) =>
  [...row.matchAll(/#+/g)].map((run) => `M${x + run.index * cell} ${y + r * cell}h${run[0].length * cell}v${cell}h-${run[0].length * cell}z`)).join("");

/** A square of flakes that meets itself at every edge, so it can repeat and fall for ever. `counts` says how many of each shape. */
function flakes([plain, accent], side, cell, counts, opacity, seed) {
  const roll = dice(seed), taken = [], paths = ["", ""];
  counts.forEach((count, kind) => {
    const shape = SHAPES[kind], size = shape.length * cell;
    for (let n = 0; n < count; n++) {
      let x, y;
      do {
        x = Math.floor((roll() * (side - size)) / cell) * cell;
        y = Math.floor((roll() * (side - size)) / cell) * cell;
      } while (taken.some(([a, b, s]) => x < a + s + 4 * cell && a < x + size + 4 * cell && y < b + s + 4 * cell && b < y + size + 4 * cell));
      taken.push([x, y, size]);
      paths[roll() < 0.18 ? 1 : 0] += draw(shape, x, y, cell);
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" shape-rendering="crispEdges" opacity="${opacity}">` +
    `<path fill="${plain}" d="${paths[0]}"/><path fill="${accent}" d="${paths[1]}"/></svg>\n`;
}

const out = {};
for (const [name, colours] of Object.entries(COLOURS)) {
  out[`flakes-${name}.svg`] = flakes(colours, 660, 3, [5, 9, 11, 9, 11, 16], name === "dark" ? 0.6 : 0.7, 31);
  out[`flakes-far-${name}.svg`] = flakes(colours, 360, 2, [0, 3, 9, 7, 9, 14], name === "dark" ? 0.38 : 0.5, 37);
}
const old = Object.entries(out).filter(([file, svg]) => {
  try { return readFileSync(join(here, file), "utf8").replace(/\r\n/g, "\n") !== svg; } catch { return true; }
}).map(([file]) => file);
if (!process.argv.includes("--check")) for (const file of old) writeFileSync(join(here, file), out[file]);
else if (old.length) { console.error(`brand/snow is out of date (${old.join(", ")}): run node brand/snow/build.mjs`); process.exit(1); }
