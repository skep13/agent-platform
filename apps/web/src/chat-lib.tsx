import { useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon, toolLook } from "./tool-look.js";

export interface Summary {
  id: string;
  title: string;
  repo: string;
  branch: string;
  model: string | null;
  mode: "plan" | "build";
  status: "idle" | "running" | "waiting";
  updated: string;
  todos: { text: string; status: string }[];
  contextPct: number;
}
export type Line = { kind: "you" | "agent" | "note" } & { text: string } | { kind: "tool"; text: string; output?: string; ok?: boolean; running?: boolean };
export type Ask = { id: string; command: string; reason: string };
export type SharedFile = { name: string; size: number };

export class Unauthorized extends Error {}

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

/** The block-letter CTENO from the terminal: white on top, blue in the middle, red at the bottom. */
const FONT: Record<string, string[]> = {
  N: ["1001", "1101", "1011", "1001", "1001"],
  E: ["111", "100", "111", "100", "111"],
  C: ["111", "100", "100", "100", "111"],
  T: ["111", "010", "010", "010", "010"],
  O: ["111", "101", "101", "101", "111"],
};
const BANDS = ["var(--ink)", "var(--ink)", "var(--blue)", "var(--blue)", "var(--red)"];
const LETTER_GAP = 1;
const NAME = [..."CTENO"];
const LEFT_EDGES = NAME.map((_, i) => NAME.slice(0, i).reduce((edge, letter) => edge + FONT[letter]![0]!.length + LETTER_GAP, 0));
const NAME_WIDTH = NAME.reduce((width, letter) => width + FONT[letter]![0]!.length + LETTER_GAP, -LETTER_GAP);

export function Wordmark() {
  return (
    <svg className="wordmark" viewBox={`0 0 ${NAME_WIDTH} 5`} role="img" aria-label="Cteno">
      {NAME.map((letter, i) =>
        FONT[letter]!.map((row, y) => [...row].map((bit, x) => bit === "1" && <rect key={`${i}-${x}-${y}`} x={LEFT_EDGES[i]! + x} y={y} width="0.94" height="0.94" fill={BANDS[y]} />)),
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
