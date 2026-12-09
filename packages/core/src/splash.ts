/** The orb with satellites and TETHER in block letters, drawn with coloured text. */
const FONT: Record<string, string[]> = {
  T: ["111", "010", "010", "010", "010"],
  E: ["111", "100", "110", "100", "111"],
  H: ["101", "101", "111", "101", "101"],
  R: ["110", "101", "110", "101", "101"],
};
const BANDS = ["#9bb5ff", "#9bb5ff", "#4f7af0", "#4f7af0", "#34528f"];
const ART = ["  ·     ·  ", "   ╲   ╱   ", "·──( ● )──·", "   ╱   ╲   ", "  ·     ·  "];

const fg = (hex: string, text: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m${text}\x1b[0m`;
};

/** Five lines: the orb on the left, the name beside it. Colour is optional so logs stay plain. */
export function splashLines(colour: boolean): string[] {
  const paint = (hex: string, text: string) => (colour ? fg(hex, text) : text);
  return ART.map((art, r) => {
    const orb = [...art].map((c) => (c === "●" ? paint("#9bb5ff", c) : c === "·" ? paint("#e8ecf5", c) : c === " " ? c : paint("#5b84f0", c))).join("");
    const word = [..."TETHER"].map((ch) => [...FONT[ch]![r]!].map((b) => (b === "1" ? "██" : "  ")).join("")).join("  ");
    return `${orb}   ${paint(BANDS[r]!, word)}`;
  });
}
