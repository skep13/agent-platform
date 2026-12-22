import { createContext, useContext } from "react";

// Every option the design lab offers. "Chosen" marks the owner's picks of
// 2026-12-18 (docs/DECISIONS.md); the rest stay available to compare. Button tones
// ("strong") are chosen so white text on them passes WCAG AA (4.5:1).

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
  { id: "blue", name: "Marina blue", note: "Previous accent · from Marina's eye", base: "#3a67e0", strong: "#2f5bd3", text: "#7aa2ff", ink: "#ffffff" },
  { id: "orange", name: "Marina orange", note: "Her other eye", base: "#e0773a", strong: "#b4561f", text: "#ffa36e", ink: "#ffffff" },
  { id: "indigo", name: "Indigo", note: "Cooler, more 'developer tool'", base: "#5b5fe0", strong: "#5054d1", text: "#a3a6ff", ink: "#ffffff" },
  { id: "teal", name: "Teal", note: "Chosen · calm, reads as 'healthy'", base: "#14a39a", strong: "#0b7a73", text: "#5fd6cc", ink: "#ffffff" },
  { id: "green", name: "Moss", note: "Terminal-ish without neon", base: "#3c9b5f", strong: "#2a7746", text: "#7cd39b", ink: "#ffffff" },
  { id: "mono", name: "Graphite", note: "No colour at all; white is the accent", base: "#e8e9ec", strong: "#e8e9ec", text: "#ffffff", ink: "#0e0f12" },
];

export const surfaces: Surface[] = [
  { id: "matte", name: "Matte", note: "Previous default · flat dark panels", bg: "#0e0f12", panel: "#15171b", raised: "#1b1d22", line: "#24272d", text: "#e8e9ec", muted: "#8a8f99", radius: 10 },
  { id: "soft", name: "Soft", note: "Rounder, layered, a little warmer", bg: "#111214", panel: "#18191d", raised: "#212329", line: "#2b2e35", text: "#ecedf0", muted: "#9297a2", radius: 18 },
  { id: "midnight", name: "Midnight", note: "Blue-black, pairs with blue/indigo", bg: "#0b0d14", panel: "#10131c", raised: "#171b27", line: "#212638", text: "#e6e8f0", muted: "#8790a6", radius: 12 },
  { id: "terminal", name: "Terminal", note: "Chosen · near-black, rounded", bg: "#09090a", panel: "#121314", raised: "#1c1d20", line: "#27292d", text: "#e4e4e4", muted: "#8f9196", radius: 12 },
  { id: "paper", name: "Paper", note: "Light mode", light: true, bg: "#f5f4f1", panel: "#ffffff", raised: "#eeede8", line: "#e0ded8", text: "#17181b", muted: "#5c6069", radius: 12 },
];

export const fonts: Font[] = [
  { id: "inter", name: "Inter", stack: "'Inter Variable', system-ui, sans-serif", note: "Neutral, the safe default" },
  { id: "geist", name: "Geist", stack: "'Geist Variable', system-ui, sans-serif", note: "Sharper, Vercel-style" },
  { id: "plex", name: "IBM Plex Sans", stack: "'IBM Plex Sans Variable', system-ui, sans-serif", note: "Technical, a bit of character" },
  { id: "manrope", name: "Manrope", stack: "'Manrope Variable', system-ui, sans-serif", note: "Rounded, friendlier" },
  { id: "system", name: "SF Pro", stack: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif", note: "Chosen · native on Apple devices" },
];

export const headings: Font[] = [
  { id: "match", name: "Same as body", stack: "", note: "One typeface everywhere" },
  { id: "fraunces", name: "Fraunces", stack: "'Fraunces Variable', Georgia, serif", note: "Chosen · serif, warm" },
  { id: "instrument", name: "Instrument Serif", stack: "'Instrument Serif', Georgia, serif", note: "Serif, elegant, high contrast" },
];

export const monos: Font[] = [
  { id: "jetbrains", name: "JetBrains Mono", stack: "'JetBrains Mono Variable', ui-monospace, monospace", note: "" },
  { id: "geistmono", name: "Geist Mono", stack: "'Geist Mono Variable', ui-monospace, monospace", note: "" },
  { id: "sfmono", name: "SF Mono", stack: "ui-monospace, 'SF Mono', Menlo, monospace", note: "" },
];

export const companyLogos = [
  { id: "dots", name: "Three dots", note: "Current company mark" },
  { id: "orbit", name: "Orbit", note: "Previous pick · from the 13 Dec site redesign" },
  { id: "rooms", name: "Three rooms", note: "The rooms side by side, one lit" },
  { id: "plan", name: "Floor plan", note: "New: a floor plan of three rooms, one lit teal; same tile as Prompt" },
  { id: "windows", name: "Lit windows", note: "Chosen · four rooms seen from outside, one with the light on" },
  { id: "door", name: "Doorway", note: "New: Prompt's solid tile with an open door and someone inside" },
  { id: "corner-room", name: "Corner room", note: "New: a room seen from above, teal floor" },
  { id: "annexed", name: "Annexed", note: "New: a room with Annex's corner square built on" },
];
export const personalLogos = [
  { id: "oriole", name: "Oriole", note: "Chosen · a songbird on a branch; Oriel sounds like oriole" },
  { id: "owl", name: "Owl", note: "New, animal: watchful, teal eyes that see what you show it" },
  { id: "cat", name: "Window cat", note: "New, animal: a cat sitting in a lit window" },
  { id: "fox", name: "Fox", note: "New, animal: quick and clever, teal inside the ears" },
  { id: "lit", name: "Window", note: "A lit window, for Oriel" },
  { id: "prompt", name: "Prompt", note: "Previous pick · terminal-first, vector only" },
  { id: "corner", name: "Corner", note: "Echoes Annex's square" },
  { id: "ring", name: "Ring", note: "Plain and quiet" },
  { id: "bay", name: "Bay window", note: "New, pixel: an oriel window with the centre pane lit; doubles as terminal art" },
  { id: "pixel-prompt", name: "Pixel prompt", note: "New, pixel: Prompt redrawn on a grid so the terminal can print it" },
  { id: "arch", name: "Arch", note: "New, pixel: an arched window with light in it; doubles as terminal art" },
];

export const annexLogos = [
  { id: "teal-light", name: "Accent + light", note: "Chosen · one accent, the corner in the text colour" },
  { id: "teal-red", name: "Accent + red", note: "Keeps the red corner from the original" },
  { id: "teal-tone", name: "Two tones", note: "Dark and light shades of the accent" },
  { id: "inverse", name: "Inverse", note: "Light square, accent corner" },
  { id: "original", name: "Original", note: "Blue and red, fixed colours" },
];

export type Design = {
  accent: string;
  surface: string;
  font: string;
  heading: string;
  mono: string;
  messages: "open" | "bubbles";
  density: "comfortable" | "compact";
  motion: "full" | "subtle" | "off";
  detail: "simple" | "full";
  textSize: "default" | "large";
  companyLogo: string;
  personalLogo: string;
  annexLogo: string;
  roaHero: "windows" | "rooms";
};

type Look = Pick<Design, "accent" | "surface" | "font" | "heading" | "mono" | "messages" | "density" | "motion">;

/** The owner's picks, 2026-12-18. The general direction; still being refined. */
export const decided: Design = {
  accent: "teal", surface: "terminal", font: "system", heading: "fraunces", mono: "jetbrains",
  messages: "bubbles", density: "comfortable", motion: "full", detail: "full", textSize: "large",
  companyLogo: "windows", personalLogo: "oriole", annexLogo: "teal-light",
  roaHero: "windows",
};

/** Only the look settings, leaving logos, detail and text size alone. */
const lookOf = (d: Design): Look => ({ accent: d.accent, surface: d.surface, font: d.font, heading: d.heading, mono: d.mono, messages: d.messages, density: d.density, motion: d.motion });

const previous: Look = { accent: "blue", surface: "matte", font: "inter", heading: "match", mono: "jetbrains", messages: "open", density: "comfortable", motion: "full" };

// Complete looks to flip between with keys 1–5. Logos, text size and
// detail level stay as you set them.
export const presets: { key: string; name: string; look: Look }[] = [
  { key: "1", name: "A · Chosen", look: lookOf(decided) },
  { key: "2", name: "B · Previous", look: previous },
  { key: "3", name: "C · Operator", look: { accent: "mono", surface: "terminal", font: "plex", heading: "match", mono: "jetbrains", messages: "open", density: "compact", motion: "subtle" } },
  { key: "4", name: "D · Editorial", look: { accent: "blue", surface: "paper", font: "inter", heading: "instrument", mono: "sfmono", messages: "bubbles", density: "comfortable", motion: "full" } },
  { key: "5", name: "E · Soft studio", look: { accent: "teal", surface: "soft", font: "geist", heading: "match", mono: "geistmono", messages: "bubbles", density: "comfortable", motion: "full" } },
];

export const isLook = (d: Design, l: Look) => (Object.keys(l) as (keyof Look)[]).every((k) => d[k] === l[k]);

const find = <T extends { id: string }>(list: T[], id: string) => list.find((x) => x.id === id) ?? list[0];

/** The concrete colours a design resolves to. */
export function resolve(d: Design) {
  const a = find(accents, d.accent);
  const s = find(surfaces, d.surface);
  const mono = a.id === "mono";
  return {
    bg: s.bg, panel: s.panel, raised: s.raised, line: s.line, text: s.text, muted: s.muted,
    accent: a.base,
    strong: mono && s.light ? "#17181b" : a.strong,
    ink: mono && s.light ? "#ffffff" : a.ink,
    // On a light page the pale link tint is unreadable, so use the strong tone.
    link: s.light ? (mono ? "#17181b" : a.strong) : a.text,
    danger: s.light ? "#b01c37" : "#e0445f",
    light: !!s.light,
    radius: s.radius,
  };
}

function luminance(hex: string) {
  const h = hex.replace("#", "");
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** WCAG contrast ratio between two hex colours. */
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Every CSS variable a design sets, and the data attributes its rules look for. */
export function designVars(d: Design): { vars: Record<string, string>; data: Record<string, string> } {
  const c = resolve(d);
  const body = find(fonts, d.font).stack;
  return {
    vars: {
      "--bg": c.bg, "--panel": c.panel, "--raised": c.raised, "--line": c.line, "--text": c.text, "--muted": c.muted,
      "--accent": c.accent, "--accent-strong": c.strong, "--accent-ink": c.ink, "--accent-text": c.link, "--danger": c.danger,
      "--r": `${c.radius}px`,
      "--font": body, "--font-head": find(headings, d.heading).stack || body, "--font-mono": find(monos, d.mono).stack,
    },
    data: { surface: d.surface, light: String(c.light), messages: d.messages, density: d.density, motion: d.motion, detail: d.detail, text: d.textSize },
  };
}

export function applyDesign(d: Design) {
  const { vars, data } = designVars(d);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  Object.assign(root.dataset, data);
  root.style.colorScheme = data.light === "true" ? "light" : "dark";
}

/** The sites' look: Terminal, or Paper when the visitor's system is in light mode. */
export const siteDesign = (light: boolean): Design => ({ ...decided, surface: light ? "paper" : decided.surface, detail: "full" });

/** The same look as plain CSS, written into the built pages. */
export function siteCss(): string {
  const block = (light: boolean) => `:root{${Object.entries(designVars(siteDesign(light)).vars).map(([k, v]) => `${k}:${v}`).join(";")};color-scheme:${light ? "light" : "dark"}}`;
  return `${block(false)}@media (prefers-color-scheme: light){${block(true)}}`;
}

export function describe(d: Design) {
  return [
    `Accent: ${find(accents, d.accent).name}`,
    `Surface: ${find(surfaces, d.surface).name}`,
    `Font: ${find(fonts, d.font).name}, headings ${find(headings, d.heading).name}, code ${find(monos, d.mono).name}`,
    `Messages: ${d.messages}`,
    `Density: ${d.density}`,
    `Detail: ${d.detail}`,
    `Motion: ${d.motion}`,
    `Text: ${d.textSize}`,
    `Company logo: ${find(companyLogos, d.companyLogo).name}`,
    `Personal logo: ${find(personalLogos, d.personalLogo).name}`,
    `Annex logo: ${find(annexLogos, d.annexLogo).name}`,
  ].join(" · ");
}

export const DesignContext = createContext<Design>(decided);
export const useDesign = () => useContext(DesignContext);
