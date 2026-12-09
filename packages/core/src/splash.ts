/** The orb with satellites and TETHER in block letters, drawn with coloured text. */
const FONT: Record<string, string[]> = {
  T: ["111", "010", "010", "010", "010"],
  E: ["111", "100", "110", "100", "111"],
  H: ["101", "101", "111", "101", "101"],
  R: ["110", "101", "110", "101", "101"],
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
    const word = [..."TETHER"].map((ch) => [...FONT[ch]![r]!].map((b) => (b === "1" ? "██" : "  ")).join("")).join("  ");
    return `${orb}   ${paint(BANDS[r]!, word)}`;
  });
}
