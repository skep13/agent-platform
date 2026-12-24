// Draws the flakes of the snow theme, for dark and light.
//   node brand/snow/build.mjs           write the pictures next to this file
//   node brand/snow/build.mjs --check   fail if they are out of date
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const COLOURS = { dark: "#a9b8bc", light: "#8fa5a5" };

/** The same "random" numbers on every run, so a rebuild changes nothing. */
function dice(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A square of flakes that meets itself at every edge, so it can repeat and fall for ever. */
function flakes(colour, side, count, size, opacity, seed) {
  const roll = dice(seed), marks = [];
  const inside = () => Math.round(size + roll() * (side - size * 2));
  for (let i = 0; i < count; i++) marks.push([inside(), inside(), "**..+.'"[Math.floor(roll() * 7)]]);
  const list = (n) => marks.map((m) => m[n]).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="${size}" fill="${colour}" fill-opacity="${opacity}" text-anchor="middle">` +
    `<text x="${list(0)}" y="${list(1)}">${marks.map((m) => m[2]).join("")}</text></svg>\n`;
}

const out = {};
for (const [name, colour] of Object.entries(COLOURS)) {
  out[`flakes-${name}.svg`] = flakes(colour, 480, 13, 20, 0.6, 31);
  out[`flakes-far-${name}.svg`] = flakes(colour, 360, 15, 12, 0.45, 37);
}
const old = Object.entries(out).filter(([file, svg]) => {
  try { return readFileSync(join(here, file), "utf8").replace(/\r\n/g, "\n") !== svg; } catch { return true; }
}).map(([file]) => file);
if (!process.argv.includes("--check")) for (const file of old) writeFileSync(join(here, file), out[file]);
else if (old.length) { console.error(`brand/snow is out of date (${old.join(", ")}): run node brand/snow/build.mjs`); process.exit(1); }
