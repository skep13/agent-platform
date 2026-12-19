// Every option the design lab offers. "Decided" marks what docs/DECISIONS.md
// already settles; the rest are suggestions to judge against it.

export type Accent = { id: string; name: string; note: string; base: string; strong: string; text: string; ink: string };
export type Surface = {
  id: string;
  name: string;
  note: string;
  light?: boolean;
  bg: string; panel: string; raised: string; line: string; text: string; muted: string;
  radius: number;
};
export type Font = { id: string; name: string; stack: string; note: string };

export const accents: Accent[] = [
  { id: "blue", name: "Marina blue", note: "Decided · from Marina's eye", base: "#3a67e0", strong: "#2f5bd3", text: "#7aa2ff", ink: "#ffffff" },
  { id: "orange", name: "Marina orange", note: "Her other eye", base: "#e0773a", strong: "#cf6a2f", text: "#ffa36e", ink: "#ffffff" },
  { id: "indigo", name: "Indigo", note: "Cooler, more 'developer tool'", base: "#5b5fe0", strong: "#5054d1", text: "#a3a6ff", ink: "#ffffff" },
  { id: "teal", name: "Teal", note: "Calm, reads as 'healthy'", base: "#14a39a", strong: "#0f8f87", text: "#5fd6cc", ink: "#ffffff" },
  { id: "green", name: "Moss", note: "Terminal-ish without neon", base: "#3c9b5f", strong: "#328a53", text: "#7cd39b", ink: "#ffffff" },
  { id: "mono", name: "Graphite", note: "No colour at all; white is the accent", base: "#e8e9ec", strong: "#e8e9ec", text: "#ffffff", ink: "#0e0f12" },
];

export const surfaces: Surface[] = [
  { id: "matte", name: "Matte", note: "Decided · flat dark panels", bg: "#0e0f12", panel: "#15171b", raised: "#1b1d22", line: "#24272d", text: "#e8e9ec", muted: "#8a8f99", radius: 10 },
  { id: "soft", name: "Soft", note: "Rounder, layered, a little warmer", bg: "#111214", panel: "#18191d", raised: "#212329", line: "#2b2e35", text: "#ecedf0", muted: "#9297a2", radius: 18 },
  { id: "midnight", name: "Midnight", note: "Blue-black, pairs with blue/indigo", bg: "#0b0d14", panel: "#10131c", raised: "#171b27", line: "#212638", text: "#e6e8f0", muted: "#8790a6", radius: 12 },
  { id: "terminal", name: "Terminal", note: "Square, dense, log-like", bg: "#09090a", panel: "#0e0f10", raised: "#151617", line: "#222325", text: "#e4e4e4", muted: "#86888c", radius: 3 },
  { id: "paper", name: "Paper", note: "Light mode", light: true, bg: "#f5f4f1", panel: "#ffffff", raised: "#eeede8", line: "#e0ded8", text: "#17181b", muted: "#6a6e77", radius: 12 },
];

export const fonts: Font[] = [
  { id: "inter", name: "Inter", stack: "'Inter Variable', system-ui, sans-serif", note: "Neutral, the safe default" },
  { id: "geist", name: "Geist", stack: "'Geist Variable', system-ui, sans-serif", note: "Sharper, Vercel-style" },
  { id: "plex", name: "IBM Plex Sans", stack: "'IBM Plex Sans Variable', system-ui, sans-serif", note: "Technical, a bit of character" },
  { id: "manrope", name: "Manrope", stack: "'Manrope Variable', system-ui, sans-serif", note: "Rounded, friendlier" },
  { id: "system", name: "SF Pro", stack: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif", note: "Native on macOS" },
];

export const monos: Font[] = [
  { id: "jetbrains", name: "JetBrains Mono", stack: "'JetBrains Mono Variable', ui-monospace, monospace", note: "" },
  { id: "geistmono", name: "Geist Mono", stack: "'Geist Mono Variable', ui-monospace, monospace", note: "" },
  { id: "sfmono", name: "SF Mono", stack: "ui-monospace, 'SF Mono', Menlo, monospace", note: "" },
];

export type Design = {
  accent: string;
  surface: string;
  font: string;
  mono: string;
  messages: "open" | "bubbles";
  density: "comfortable" | "compact";
  motion: "full" | "subtle" | "off";
};

export const decided: Design = { accent: "blue", surface: "matte", font: "inter", mono: "jetbrains", messages: "open", density: "comfortable", motion: "full" };

// Four complete looks to flip between with keys 1–4.
export const presets: { key: string; name: string; design: Design }[] = [
  { key: "1", name: "A · Decided", design: decided },
  { key: "2", name: "B · Soft studio", design: { accent: "teal", surface: "soft", font: "geist", mono: "geistmono", messages: "bubbles", density: "comfortable", motion: "full" } },
  { key: "3", name: "C · Operator", design: { accent: "mono", surface: "terminal", font: "plex", mono: "jetbrains", messages: "open", density: "compact", motion: "subtle" } },
  { key: "4", name: "D · Daylight", design: { accent: "blue", surface: "paper", font: "manrope", mono: "sfmono", messages: "bubbles", density: "comfortable", motion: "full" } },
];

const find = <T extends { id: string }>(list: T[], id: string) => list.find((x) => x.id === id) ?? list[0];

export function applyDesign(d: Design) {
  const a = find(accents, d.accent);
  const s = find(surfaces, d.surface);
  const root = document.documentElement;
  const set = (k: string, v: string) => root.style.setProperty(k, v);
  set("--bg", s.bg);
  set("--panel", s.panel);
  set("--raised", s.raised);
  set("--line", s.line);
  set("--text", s.text);
  set("--muted", s.muted);
  set("--accent", a.base);
  set("--accent-strong", a.id === "mono" && s.light ? "#17181b" : a.strong);
  set("--accent-ink", a.id === "mono" && s.light ? "#ffffff" : a.ink);
  // On a light page the pale link tint is unreadable, so use the strong tone.
  set("--accent-text", s.light ? (a.id === "mono" ? "#17181b" : a.strong) : a.text);
  set("--danger", s.light ? "#b01c37" : "#e0445f");
  set("--r", `${s.radius}px`);
  set("--font", find(fonts, d.font).stack);
  set("--font-mono", find(monos, d.mono).stack);
  root.dataset.surface = s.id;
  root.dataset.light = s.light ? "true" : "false";
  root.dataset.messages = d.messages;
  root.dataset.density = d.density;
  root.dataset.motion = d.motion;
  root.style.colorScheme = s.light ? "light" : "dark";
}

export function describe(d: Design) {
  return [
    `Accent: ${find(accents, d.accent).name}`,
    `Surface: ${find(surfaces, d.surface).name}`,
    `Font: ${find(fonts, d.font).name} + ${find(monos, d.mono).name}`,
    `Messages: ${d.messages}`,
    `Density: ${d.density}`,
    `Motion: ${d.motion}`,
  ].join(" · ");
}
