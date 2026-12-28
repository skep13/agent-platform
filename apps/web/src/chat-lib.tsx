import { useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Unauthorized } from "./api";
import { DEFAULT_NAME } from "./look.js";
import { Icon, toolLook } from "./tool-look.js";

export interface Summary {
  id: string;
  title: string;
  repo: string;
  branch: string;
  model: string | null;
  mode: "plan" | "build";
  /** It can leave Read only. */
  canAct?: boolean;
  /** It works by itself. */
  auto?: boolean;
  /** How hard the model was told to think. Missing: as it does by itself. */
  effort?: string | null;
  status: "idle" | "running" | "waiting";
  updated: string;
  created: string;
  todos: { text: string; status: string }[];
  /** What the last turn came to, in the core's own words. */
  last?: Facts | null;
  contextPct: number;
  /** The chat that started this one. */
  from?: string;
  /** The scheduled job this is a run of. "" for one from before that was kept. */
  job?: string;
  /** The chats this one started. */
  sides?: SideChat[];
  /** The pull request it opened or follows. */
  pull?: Pull;
}
export type Pull = { slug: string; number: number; url: string; ci: "passing" | "failing" | "pending" | "none"; state: "open" | "closed" | "merged"; failing: string[]; fixes: boolean };
export type SideChat = { id: string; title: string; status: Summary["status"] };
export type Line = { kind: "you" | "agent" | "note"; good?: boolean } & { text: string } | { kind: "thinking"; text: string; seconds?: number; running?: boolean } | { kind: "tool"; text: string; output?: string; ok?: boolean; running?: boolean };
export type Facts = { parts: string[]; isOpen: boolean };
/** What is known to work about a chat's changes, in the core's own words. */
export type Proof = { ask: boolean; lines: string[] };
export type Ask = { id: string; command: string; reason: string };
export type SharedFile = { name: string; size: number };

/** What the side chats are doing, the one that needs the owner first. */
export function sidesLine(sides: SideChat[]): string {
  const waiting = sides.filter((s) => s.status === "waiting").length;
  const working = sides.filter((s) => s.status === "running").length;
  const said = [...(waiting ? [`${waiting} ${waiting === 1 ? "needs" : "need"} you`] : []), ...(working ? [`${working} working`] : [])];
  return `Side chats: ${said.join(", ") || `${sides.length} done`}`;
}

/** The chat a link opens: "#chat/ID". */
export const linkedChat = (hash: string): string | null => /^#chat\/([a-z0-9]{4,40})$/.exec(hash)?.[1] ?? null;

/** "Steps 2 of 5: Run the tests" while it works on one, and only the count when it doesn't. */
export function stepsLine(todos: Summary["todos"]): string {
  const doing = todos.find((t) => t.status === "doing");
  return `Steps ${todos.filter((t) => t.status === "done").length} of ${todos.length}${doing ? `: ${doing.text}` : ""}`;
}

export { Unauthorized };

export async function call<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  if (res.status === 401) throw new Unauthorized();
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

export const folderName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function dayOf(at: string): string {
  const d = new Date(at);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : d.toLocaleDateString([], { month: "long", year: "numeric" });
}

/**
 * Block letters for the name, the same as the terminal's (packages/core/src/letters.ts; a test
 * keeps the two equal). "#" filled, "." empty. Characters without a glyph become a space.
 */
export const LETTERS: Record<string, string[]> = {
  A: [".#.", "#.#", "###", "#.#", "#.#"],
  B: ["##.", "#.#", "##.", "#.#", "##."],
  C: [".##", "#..", "#..", "#..", ".##"],
  D: ["##.", "#.#", "#.#", "#.#", "##."],
  E: ["###", "#..", "##.", "#..", "###"],
  F: ["###", "#..", "##.", "#..", "#.."],
  G: [".##", "#..", "#.#", "#.#", ".##"],
  H: ["#.#", "#.#", "###", "#.#", "#.#"],
  I: ["#", "#", "#", "#", "#"],
  J: ["..#", "..#", "..#", "#.#", ".#."],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"],
  L: ["#..", "#..", "#..", "#..", "###"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  N: ["#..#", "##.#", "#.##", "#..#", "#..#"],
  O: ["###", "#.#", "#.#", "#.#", "###"],
  P: ["##.", "#.#", "##.", "#..", "#.."],
  Q: ["###", "#.#", "#.#", "##.", ".##"],
  R: ["##.", "#.#", "##.", "#.#", "#.#"],
  S: [".##", "#..", ".#.", "..#", "##."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#.#", "#.#", "#.#", "#.#", "###"],
  V: ["#.#", "#.#", "#.#", "#.#", ".#."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#.#", "#.#", ".#.", "#.#", "#.#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  Z: ["###", "..#", ".#.", "#..", "###"],
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#", "##", ".#", ".#", ".#"],
  "2": ["##.", "..#", ".#.", "#..", "###"],
  "3": ["##.", "..#", ".#.", "..#", "##."],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "##.", "..#", "##."],
  "6": [".##", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "##."],
  "-": ["...", "...", "###", "...", "..."],
  " ": ["..", "..", "..", "..", ".."],
};
const BANDS = ["var(--ink)", "var(--ink)", "var(--ink)", "var(--accent-base)", "var(--accent-base)"];
const LETTER_GAP = 1;

const LONGEST = 14;

/** The name's letters if they all have a glyph and fit, as in the terminal (letters.ts there); null for one better shown as text. */
export function spelled(name: string): string[][] | null {
  const letters = [...name.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase()];
  return letters.length <= LONGEST && letters.every((ch) => ch in LETTERS) ? letters.map((ch) => LETTERS[ch]!) : null;
}

/** The app's name in block letters: text colour on top, teal below. A name they can't write is plain text. */
export function Wordmark({ name = DEFAULT_NAME }: { name?: string }) {
  const glyphs = spelled(name);
  if (!glyphs) return <strong className="wordname">{name}</strong>;
  const edges = glyphs.map((_, i) => glyphs.slice(0, i).reduce((edge, g) => edge + g[0]!.length + LETTER_GAP, 0));
  const width = Math.max(1, glyphs.reduce((w, g) => w + g[0]!.length + LETTER_GAP, -LETTER_GAP));
  return (
    <svg className="wordmark" viewBox={`0 0 ${width} 5`} role="img" aria-label={name}>
      {glyphs.map((g, i) =>
        g.map((row, y) => [...row].map((cell, x) => cell === "#" && <rect key={`${i}-${x}-${y}`} x={edges[i]! + x} y={y} width="0.94" height="0.94" fill={BANDS[y]} />)),
      )}
    </svg>
  );
}

function Pre({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(ref.current?.innerText ?? "").then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

export function Answer({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown remarkPlugins={[remarkGfm]} components={{ pre: Pre }}>
        {text}
      </Markdown>
    </div>
  );
}

export function ToolRow({ text, output, ok, running }: { text: string; output?: string; ok?: boolean; running?: boolean }) {
  const [name = "", ...rest] = text.split(" ");
  const look = toolLook(name, rest.join(" "));
  const head = (
    <>
      <span className={`tool-icon${running ? " live" : ok === false ? " bad" : ""}`} title={name}>
        <Icon name={look.icon} />
      </span>
      <span className="tool-label">{running ? `${look.doing}…` : look.done}</span>
      {ok === false && !running && <span className="tool-failed">didn't work</span>}
    </>
  );
  return output?.trim() ? (
    <details className="tool">
      <summary>{head}</summary>
      <pre>{output}</pre>
    </details>
  ) : (
    <div className="tool">{head}</div>
  );
}

export function Diff({ patch }: { patch: string }) {
  return (
    <pre className="diff">
      {patch.split("\n").map((l, i) => (
        <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : l.startsWith("diff ") ? "file" : ""}>
          {l || " "}
        </span>
      ))}
    </pre>
  );
}
