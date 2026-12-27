// The start-up banner: the Oriole and the name (brand.name) in block letters, with live status below. Plain lines when the output is
// not a terminal or NO_COLOR is set, so logs stay readable.

import { splashLines } from "./splash.js";

const TEAL = "#14a39a"; // Oriel's one accent (docs/DECISIONS.md)
const RED = "#c8203e"; // real problems only
const INK = "#e8e9ec";
const DIM = "#8a8f99";
const LINK = "#5fd6cc";
const OK = "#4fc58c";

type Piece = [text: string, fg?: string];

export interface BannerInfo {
  name: string;
  /** The owner's own logo (look.ts). */
  art?: string[] | null;
  version: string;
  url: string;
  providers: { id: string; online: boolean; models: number; error?: string }[];
  slots: { router?: string | null; worker?: string | null; overseer?: string | null };
}

function rgb(hex: string): string {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(";");
}

function paint(pieces: Piece[]): string {
  return pieces.map(([t, fg]) => (fg ? `\x1b[38;2;${rgb(fg)}m${t}\x1b[0m` : t)).join("");
}

function statusLines(info: BannerInfo): Piece[][] {
  const online = info.providers.filter((p) => p.online);
  const models = online.reduce((n, p) => n + p.models, 0);
  // true: working, false: a problem, null: simply not set.
  const square = (good: boolean | null): Piece => ["■ ", good === null ? DIM : good ? TEAL : RED];
  const row = (good: boolean | null, label: string, value: Piece[]): Piece[] => [square(good), [label.padEnd(9), DIM], ...value];
  const rows: Piece[][] = [
    [[info.name.toLowerCase(), INK], [`  v${info.version}`, DIM]],
    [["your own AI agent", DIM]],
    [],
    row(true, "core", [[info.url, LINK]]),
    row(models > 0, "models", models > 0
      ? [[`${models} online`, OK], [online.length ? ` · ${online.map((p) => p.id).join(", ")}` : "", DIM]]
      : [["none online", DIM]]),
    row(info.slots.router ? true : null, "router", [[info.slots.router ?? "not set", info.slots.router ? INK : DIM]]),
    row(info.slots.worker ? true : null, "worker", [[info.slots.worker ?? "not set", info.slots.worker ? INK : DIM]]),
  ];
  for (const p of info.providers.filter((p) => !p.online)) {
    rows.push(row(false, p.id, [[`offline${p.error ? ` (${p.error})` : ""}`, DIM]]));
  }
  return rows;
}

function plain(info: BannerInfo): string {
  const lines = info.providers.map((p) => `provider ${p.id}: ${p.online ? `${p.models} models` : `offline (${p.error ?? "unknown"})`}`);
  lines.push(`slots: router=${info.slots.router ?? "-"} worker=${info.slots.worker ?? "-"} overseer=${info.slots.overseer ?? "-"}`);
  lines.push(`${info.name} core on ${info.url}`);
  return lines.join("\n");
}

/** The banner to print at start-up. Plain lines unless stdout is a colour terminal. */
export function banner(info: BannerInfo, opts: { tty?: boolean; env?: NodeJS.ProcessEnv } = {}): string {
  const env = opts.env ?? process.env;
  const tty = opts.tty ?? process.stdout.isTTY === true;
  if (!tty || env.NO_COLOR || env.TERM === "dumb") return plain(info);
  const out: string[] = [""];
  for (const l of splashLines(true, info.name, info.art)) out.push(`  ${l}`);
  out.push("");
  for (const r of statusLines(info)) out.push(`  ${paint(r)}`.trimEnd());
  out.push("");
  return out.join("\n");
}
