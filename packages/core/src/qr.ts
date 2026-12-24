const BLOCKS_AT_MEDIUM: { ecc: number; groups: [count: number, data: number][] }[] = [
  { ecc: 10, groups: [[1, 16]] },
  { ecc: 16, groups: [[1, 28]] },
  { ecc: 26, groups: [[1, 44]] },
  { ecc: 18, groups: [[2, 32]] },
  { ecc: 24, groups: [[2, 43]] },
  { ecc: 16, groups: [[4, 27]] },
  { ecc: 18, groups: [[4, 31]] },
  { ecc: 22, groups: [[2, 38], [2, 39]] },
  { ecc: 22, groups: [[3, 36], [2, 37]] },
  { ecc: 26, groups: [[4, 43], [1, 44]] },
];
const ALIGNMENT_CENTRES = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const BYTE_MODE = 0b0100;
const PADDING = [0xec, 0x11];
const FIELD_POLYNOMIAL = 0x11d;
const FORMAT_GENERATOR = 0b10100110111;
const FORMAT_MASK = 0b101010000010010;
const VERSION_GENERATOR = 0b1111100100101;
const FIRST_VERSION_WITH_INFO = 7;
const FIRST_VERSION_WITH_LONG_LENGTH = 10;
const TIMING_LINE = 6;
const FINDER_LIKE = ["10111010000", "00001011101"];
const MASKS: ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

type Grid = (boolean | null)[][];

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >> 7) * FIELD_POLYNOMIAL);
    if ((b >> bit) & 1) product ^= a;
  }
  return product;
}

function generatorOf(degree: number): number[] {
  let generator = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const shifted = [...generator, 0];
    generator = shifted.map((value, at) => value ^ (at > 0 ? multiply(generator[at - 1]!, root) : 0));
    root = multiply(root, 2);
  }
  return generator;
}

function correctionOf(data: number[], length: number): number[] {
  const generator = generatorOf(length);
  const rest = [...data, ...Array<number>(length).fill(0)];
  for (let at = 0; at < data.length; at++) {
    const factor = rest[at]!;
    generator.forEach((value, offset) => (rest[at + offset]! ^= multiply(value, factor)));
  }
  return rest.slice(data.length);
}

const capacityOf = (version: number): number => sum(BLOCKS_AT_MEDIUM[version - 1]!.groups.map(([count, data]) => count * data));
const lengthBits = (version: number): number => (version < FIRST_VERSION_WITH_LONG_LENGTH ? 8 : 16);

function versionFor(bytes: number): number {
  const version = BLOCKS_AT_MEDIUM.findIndex((_, at) => 4 + lengthBits(at + 1) + bytes * 8 <= capacityOf(at + 1) * 8) + 1;
  if (version === 0) throw new Error(`${bytes} bytes are too many for this QR code`);
  return version;
}

const bitsOf = (value: number, length: number): string => value.toString(2).padStart(length, "0");

function dataWords(bytes: Uint8Array, version: number): number[] {
  const capacity = capacityOf(version);
  let bits = bitsOf(BYTE_MODE, 4) + bitsOf(bytes.length, lengthBits(version)) + [...bytes].map((byte) => bitsOf(byte, 8)).join("");
  bits = bits.padEnd(Math.min(capacity * 8, bits.length + 4), "0");
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  const words = bits.match(/.{8}/g)!.map((word) => parseInt(word, 2));
  const missing = capacity - words.length;
  return [...words, ...Array.from({ length: missing }, (_, at) => PADDING[at % 2]!)];
}

function interleaved(words: number[], version: number): number[] {
  const { ecc, groups } = BLOCKS_AT_MEDIUM[version - 1]!;
  let from = 0;
  const blocks = groups.flatMap(([count, data]) => Array.from({ length: count }, () => words.slice(from, (from += data))));
  const corrections = blocks.map((block) => correctionOf(block, ecc));
  const inTurns = (lists: number[][]) => Array.from({ length: Math.max(...lists.map((list) => list.length)) }, (_, at) => lists.flatMap((list) => (at < list.length ? [list[at]!] : []))).flat();
  return [...inTurns(blocks), ...inTurns(corrections)];
}

function remainderOf(value: number, generator: number): number {
  const degree = generator.toString(2).length - 1;
  let rest = value << degree;
  while (rest.toString(2).length > degree && rest > 0) rest ^= generator << (rest.toString(2).length - 1 - degree);
  return rest;
}

function drawFinder(grid: Grid, row: number, column: number): void {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      if (grid[row + r]?.[column + c] === undefined) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      grid[row + r]![column + c] = ring !== 2 && ring !== 4;
    }
  }
}

function drawAlignment(grid: Grid, version: number): void {
  const centres = ALIGNMENT_CENTRES[version - 1]!;
  for (const row of centres) {
    for (const column of centres) {
      if (grid[row]![column] !== null) continue;
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) grid[row + r]![column + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
    }
  }
}

function drawTiming(grid: Grid): void {
  for (let at = 8; at < grid.length - 8; at++) grid[TIMING_LINE]![at] = grid[at]![TIMING_LINE] = at % 2 === 0;
}

function drawVersion(grid: Grid, version: number): void {
  if (version < FIRST_VERSION_WITH_INFO) return;
  const info = (version << 12) | remainderOf(version, VERSION_GENERATOR);
  for (let bit = 0; bit < 18; bit++) {
    const near = Math.floor(bit / 3);
    const far = grid.length - 11 + (bit % 3);
    grid[near]![far] = grid[far]![near] = ((info >> bit) & 1) === 1;
  }
}

function drawFormat(grid: Grid, mask: number): void {
  const size = grid.length;
  const info = ((mask << 10) | remainderOf(mask, FORMAT_GENERATOR)) ^ FORMAT_MASK;
  for (let bit = 0; bit < 15; bit++) {
    const dark = ((info >> bit) & 1) === 1;
    grid[bit < 6 ? bit : bit < 8 ? bit + 1 : size - 15 + bit]![8] = dark;
    grid[8]![bit < 8 ? size - 1 - bit : bit === 8 ? 7 : 14 - bit] = dark;
  }
  grid[size - 8]![8] = true;
}

function emptyGrid(version: number): Grid {
  const size = 17 + version * 4;
  const grid: Grid = Array.from({ length: size }, () => Array<boolean | null>(size).fill(null));
  drawFinder(grid, 0, 0);
  drawFinder(grid, 0, size - 7);
  drawFinder(grid, size - 7, 0);
  drawAlignment(grid, version);
  drawTiming(grid);
  drawVersion(grid, version);
  drawFormat(grid, 0);
  return grid;
}

function freeCells(grid: Grid): [row: number, column: number][] {
  const size = grid.length;
  const cells: [number, number][] = [];
  let upwards = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === TIMING_LINE) right--;
    for (let step = 0; step < size; step++) {
      const row = upwards ? size - 1 - step : step;
      for (const column of [right, right - 1]) if (grid[row]![column] === null) cells.push([row, column]);
    }
    upwards = !upwards;
  }
  return cells;
}

function masked(version: number, bits: string, mask: number): string[] {
  const grid = emptyGrid(version);
  freeCells(grid).forEach(([row, column], at) => (grid[row]![column] = (bits[at] === "1") !== MASKS[mask]!(row, column)));
  drawFormat(grid, mask);
  return grid.map((row) => row.map((dark) => (dark ? "1" : "0")).join(""));
}

function countOf(text: string, wanted: string): number {
  let found = 0;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) found++;
  return found;
}

function penaltyOf(rows: string[]): number {
  const size = rows.length;
  const lines = [...rows, ...rows.map((_, at) => rows.map((row) => row[at]).join(""))];
  const runs = sum(lines.flatMap((line) => (line.match(/0{5,}|1{5,}/g) ?? []).map((run) => run.length - 2)));
  const finders = 40 * sum(lines.flatMap((line) => FINDER_LIKE.map((like) => countOf(line, like))));
  let squares = 0;
  for (let r = 1; r < size; r++) for (let c = 1; c < size; c++) if (new Set([rows[r]![c], rows[r - 1]![c], rows[r]![c - 1], rows[r - 1]![c - 1]]).size === 1) squares += 3;
  const dark = countOf(rows.join(""), "1") / (size * size);
  return runs + finders + squares + 10 * Math.floor(Math.abs(dark * 100 - 50) / 5);
}

export function qrRows(text: string, mask?: number): string[] {
  const bytes = new TextEncoder().encode(text);
  const version = versionFor(bytes.length);
  const bits = interleaved(dataWords(bytes, version), version).map((word) => bitsOf(word, 8)).join("");
  if (mask !== undefined) return masked(version, bits, mask);
  const candidates = MASKS.map((_, at) => masked(version, bits, at));
  return candidates.reduce((best, next) => (penaltyOf(next) < penaltyOf(best) ? next : best));
}
