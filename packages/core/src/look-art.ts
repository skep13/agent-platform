import { inflateSync } from "node:zlib";

/**
 * A logo as terminal art: a PNG made small and drawn in half blocks, like the Oriole in splash.ts. Only plain
 * 8-bit PNGs are read, which is what the app's settings save; for any other image the name stands alone.
 */

const COLUMNS = 12;
const ROWS = 12;
const HEADER_END = 33;
const CHANNELS: Record<number, number> = { 2: 3, 6: 4 }; // colour, and colour with transparency
const MAX_SIDE = 2048;
const HALF = 128;

interface Pixels {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

/** What a byte is told from: the one to its left, the one above, or whichever of three lies nearest. */
function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

function readPng(file: Uint8Array): Pixels | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < HEADER_END || view.getUint32(0) !== 0x89504e47 || view.getUint32(12) !== 0x49484452) return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const channels = CHANNELS[file[25]!];
  if (!channels || file[24] !== 8 || file[28] !== 0 || !width || !height || width > MAX_SIDE || height > MAX_SIDE) return null;
  const parts: Uint8Array[] = [];
  for (let at = HEADER_END; at + 12 <= file.length; ) {
    const length = view.getUint32(at);
    const kind = view.getUint32(at + 4);
    if (kind === 0x49444154) parts.push(file.subarray(at + 8, at + 8 + length)); // IDAT
    if (kind === 0x49454e44) break; // IEND
    at += 12 + length;
  }
  const stride = width * channels;
  const packed = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (packed.length !== (stride + 1) * height) return null;
  const data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = packed[y * (stride + 1)]!;
    if (filter > 4) return null;
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? data[at - channels]! : 0;
      const up = y ? data[at - stride]! : 0;
      const corner = y && x >= channels ? data[at - stride - channels]! : 0;
      const told = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]!;
      data[at] = packed[y * (stride + 1) + 1 + x]! + told;
    }
  }
  return { width, height, channels, data };
}

/** The average colour of each cell, or null where it is mostly see-through. The logo keeps its shape. */
function shrink({ width, height, channels, data }: Pixels): (string | null)[][] {
  const scale = Math.max(width / COLUMNS, height / ROWS);
  const [offX, offY] = [(COLUMNS * scale - width) / 2, (ROWS * scale - height) / 2];
  return Array.from({ length: ROWS }, (_, row) =>
    Array.from({ length: COLUMNS }, (_, column) => {
      const sum = [0, 0, 0];
      let alpha = 0;
      let count = 0;
      const [fromX, fromY] = [Math.floor(column * scale - offX), Math.floor(row * scale - offY)];
      const [toX, toY] = [Math.max(fromX + 1, Math.floor((column + 1) * scale - offX)), Math.max(fromY + 1, Math.floor((row + 1) * scale - offY))];
      for (let y = fromY; y < toY; y++) {
        for (let x = fromX; x < toX; x++) {
          count++;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const at = (y * width + x) * channels;
          const a = channels === 4 ? data[at + 3]! : 255;
          alpha += a;
          for (const i of [0, 1, 2]) sum[i]! += data[at + i]! * a;
        }
      }
      return alpha / count < HALF ? null : sum.map((s) => Math.round(s / alpha)).join(";");
    }),
  );
}

/** Six lines of ▀ and ▄ in the logo's own colours, or null when it can't be read. */
export function logoArt(file: Uint8Array): string[] | null {
  let cells: (string | null)[][];
  try {
    const pixels = readPng(file);
    if (!pixels) return null;
    cells = shrink(pixels);
  } catch {
    return null;
  }
  return Array.from({ length: ROWS / 2 }, (_, line) =>
    cells[line * 2]!.map((top, x) => {
      const bottom = cells[line * 2 + 1]![x]!;
      if (top && bottom) return `\x1b[38;2;${top};48;2;${bottom}m▀\x1b[0m`;
      if (top) return `\x1b[38;2;${top}m▀\x1b[0m`;
      return bottom ? `\x1b[38;2;${bottom}m▄\x1b[0m` : " ";
    }).join(""),
  );
}
