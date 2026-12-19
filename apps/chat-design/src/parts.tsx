import { bitmaps, PixelMark } from "./pixel";
import { Fragment, type ReactNode } from "react";
import { useDesign } from "./theme";

const paths: Record<string, string> = {
  plus: "M12 5v14M5 12h14",
  edit: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M19 3l2 2-10 10-3 1 1-3Z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  sidebar: "M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1M9 4v16",
  send: "M12 20V4m-7 7 7-7 7 7",
  stop: "M7 7h10v10H7z",
  clip: "M20 12l-8 8a6 6 0 0 1-8-9l8-8a4 4 0 0 1 6 6l-8 8a2 2 0 0 1-3-3l8-8",
  chevron: "m6 9 6 6 6-6",
  right: "m9 6 6 6-6 6",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5",
  terminal: "m5 8 4 4-4 4m6 0h8",
  check: "m5 12 5 5 9-10",
  x: "M6 6l12 12M18 6 6 18",
  play: "M8 5v14l11-7Z",
  pulse: "M3 12h5l3-8 4 16 2-8h4",
  folder: "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  hash: "M5 9h14M5 15h14M10 4 8 20M16 4l-2 16",
  users: "M16 19c0-2.8-2.2-5-5-5H7c-2.8 0-5 2.2-5 5M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 19c0-2.4-1.6-4.4-4-4.9M16 3.1a4 4 0 0 1 0 7.8",
  cpu: "M9 3v2m6-2v2M9 19v2m6-2v2M3 9h2m-2 6h2m14-6h2m-2 6h2M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm4 5h4v4h-4z",
  shield: "M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6Z",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6",
  palette: "M12 3a9 9 0 1 0 0 18c1 0 1.5-.7 1.5-1.5 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-7.8-9-7.8ZM7.5 12h0M10 7.5h0M15 7.5h0",
  copy: "M8 8V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z",
  shuffle: "M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5",
  reset: "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5",
  thread: "M21 12a8 8 0 0 1-11.9 7L3 21l2-5.6A8 8 0 1 1 21 12Z",
  smile: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M8 14s1.5 2 4 2 4-2 4-2M9 9h0m6 0h0",
  git: "M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm12-6a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 0a9 9 0 0 1-9 9",
  sparkle: "M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z",
  more: "M5 12h0m7 0h0m7 0h0",
  pin: "M12 17v5M5 17h14l-2-4V5H7v8Z",
  mic: "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v3",
};

export function Icon({ name, className = "size-4", stroke = 1.75 }: { name: keyof typeof paths | string; className?: string; stroke?: number }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name] ?? ""} />
    </svg>
  );
}

/** The Extension mark from DECISIONS.md: blue square, red square at its corner. */
/** Annex's Extension mark: a square with a smaller square at its corner. The
 *  shape is fixed; the colours are what the lab compares. */
const extensionColours: Record<string, [string, string]> = {
  original: ["#3a67e0", "#c8203e"],
  "teal-red": ["var(--accent)", "#c8203e"],
  "teal-light": ["var(--accent)", "var(--text)"],
  "teal-tone": ["var(--accent-strong)", "var(--accent-text)"],
  inverse: ["var(--text)", "var(--accent)"],
};

export function ExtensionMark({ className = "size-6", variant }: { className?: string; variant?: string }) {
  const d = useDesign();
  const [main, corner] = extensionColours[variant ?? d.annexLogo] ?? extensionColours.original;
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label="Annex logo">
      <rect x="6.4" y="19.2" width="35.8" height="35.8" rx="5" fill={main} />
      <rect x="37.1" y="9" width="19.2" height="19.2" rx="3.8" fill={corner} stroke="var(--bg)" strokeWidth="3.2" />
    </svg>
  );
}

/** Oriel's mark (the personal agent). Prompt is the chosen one; the rest stay to compare. */
export function PersonalMark({ className = "size-6", variant }: { className?: string; variant?: string }) {
  const d = useDesign();
  const v = variant ?? d.personalLogo;
  if (bitmaps[v]) return <PixelMark id={v} className={className} />;
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label="Oriel logo">
      {v === "lit" && (<><rect x="8" y="8" width="48" height="48" rx="12" fill="none" stroke="var(--text)" strokeWidth="5" /><circle cx="32" cy="32" r="9" fill="var(--accent)" /></>)}
      {v === "prompt" && (<><rect x="6" y="6" width="52" height="52" rx="12" fill="var(--text)" /><path d="m19 23 10 9-10 9" fill="none" stroke="var(--bg)" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" /><rect x="33" y="38" width="13" height="5.5" rx="2.5" fill="var(--accent)" /></>)}
      {v === "corner" && (<><rect x="6" y="19" width="39" height="39" rx="7" fill="var(--accent)" /><rect x="35" y="6" width="23" height="23" rx="6" fill="none" stroke="var(--text)" strokeWidth="4.5" /></>)}
      {v === "ring" && (<><circle cx="32" cy="32" r="23" fill="none" stroke="var(--text)" strokeWidth="6" /><circle cx="32" cy="32" r="8" fill="var(--accent)" /></>)}
    </svg>
  );
}

/** Room of AIs company mark. */
export function CompanyMark({ className = "size-6", variant }: { className?: string; variant?: string }) {
  const d = useDesign();
  const v = variant ?? d.companyLogo;
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label="Room of AIs logo">
      {v === "dots" && (<><rect x="7" y="7" width="50" height="50" rx="12" fill="none" stroke="var(--text)" strokeWidth="4.5" /><circle cx="20" cy="32" r="5.5" fill="#c8203e" /><circle cx="32" cy="32" r="5.5" fill="#3a67e0" /><circle cx="44" cy="32" r="5.5" fill="var(--text)" /></>)}
      {v === "orbit" && (<><circle cx="32" cy="32" r="24" fill="none" stroke="var(--accent-text)" strokeWidth="3" /><path d="M32 15 49 32 32 49 15 32Z" fill="none" stroke="var(--accent-text)" strokeWidth="3" /><circle cx="32" cy="32" r="5.5" fill="var(--accent-text)" /></>)}
      {v === "plan" && (<><rect x="36" y="12" width="16" height="13.5" rx="2.5" fill="var(--accent)" /><rect x="6" y="6" width="52" height="52" rx="12" fill="none" stroke="var(--text)" strokeWidth="5" /><path d="M30 6v28M30 44v14M30 31h28" fill="none" stroke="var(--text)" strokeWidth="5" /></>)}
      {v === "windows" && (<><rect x="8" y="8" width="21" height="21" rx="5" fill="none" stroke="var(--text)" strokeWidth="4.5" /><rect x="35" y="8" width="21" height="21" rx="5" fill="var(--accent)" stroke="var(--accent)" strokeWidth="4.5" /><rect x="8" y="35" width="21" height="21" rx="5" fill="none" stroke="var(--text)" strokeWidth="4.5" /><rect x="35" y="35" width="21" height="21" rx="5" fill="none" stroke="var(--text)" strokeWidth="4.5" /></>)}
      {v === "door" && (<><rect x="6" y="6" width="52" height="52" rx="12" fill="var(--text)" /><path d="M22 58V30a10 10 0 0 1 20 0v28Z" fill="var(--bg)" /><circle cx="32" cy="44" r="5" fill="var(--accent)" /></>)}
      {v === "corner-room" && (<><path d="M32 8 54 20.5v25L32 58 10 45.5v-25Z" fill="none" /><path d="M32 8 10 20.5v25L32 33Z" fill="var(--text)" /><path d="M32 8 54 20.5v25L32 33Z" fill="var(--muted)" /><path d="M10 45.5 32 33l22 12.5L32 58Z" fill="var(--accent)" /></>)}
      {v === "annexed" && (<><path d="M36 6H18A12 12 0 0 0 6 18v28a12 12 0 0 0 12 12h28a12 12 0 0 0 12-12V28" fill="none" stroke="var(--text)" strokeWidth="5" strokeLinecap="round" /><rect x="38" y="6" width="20" height="20" rx="5" fill="var(--accent)" /></>)}
      {v === "rooms" && (<><rect x="4" y="18" width="16" height="28" rx="3" fill="none" stroke="var(--muted)" strokeWidth="3.5" /><rect x="24" y="10" width="16" height="44" rx="3" fill="var(--text)" /><rect x="44" y="18" width="16" height="28" rx="3" fill="none" stroke="var(--muted)" strokeWidth="3.5" /></>)}
    </svg>
  );
}

const avatarTones = ["#3a67e0", "#14a39a", "#c07a2c", "#7b61d1", "#3c9b5f", "#b4508f"];

export function Avatar({ name, kind = "person", size = "size-8", online }: { name: string; kind?: "person" | "agent"; size?: string; online?: boolean }) {
  const tone = avatarTones[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % avatarTones.length];
  return (
    <span className={`relative inline-grid shrink-0 place-items-center ${size}`}>
      {kind === "agent" ? (
        <span className="grid size-full place-items-center rounded-ui-sm border border-line bg-raised text-muted">
          <Icon name="cpu" className="size-[55%]" />
        </span>
      ) : (
        <span className="grid size-full place-items-center rounded-full text-[0.72em] font-semibold text-white" style={{ background: tone }}>
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      {online !== undefined && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-panel ${online ? "bg-emerald-500 text-emerald-500 animate-ping-soft" : "bg-muted"}`}
        />
      )}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-raised px-1.5 py-px font-mono text-micro text-muted">{children}</kbd>;
}

export function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-label="typing">
      {[0, 1, 2].map((i) => (
        <span key={i} className="size-1.5 rounded-full bg-current animate-dot" style={{ animationDelay: `${i * 0.16}s` }} />
      ))}
    </span>
  );
}

export type JobState = "queued" | "running" | "review" | "approved" | "failed";

/** Job state as a small glyph. Each state has its own shape as well as its
 *  own colour, so they stay apart in any accent and for colour-blind users:
 *  queued = hollow ring, running = spinning arc, needs review = solid amber
 *  dot, approved = check, failed = cross. */
export function StatusDot({ state }: { state: JobState }) {
  const label = stateLabel[state];
  const glyph = {
    queued: <circle cx="8" cy="8" r="5" fill="none" stroke="var(--muted)" strokeWidth="1.75" />,
    running: (
      <>
        <circle cx="8" cy="8" r="5" fill="none" stroke="var(--line)" strokeWidth="2" />
        <path d="M8 3a5 5 0 0 1 5 5" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" className="origin-center animate-spin [animation-duration:1.1s]" />
      </>
    ),
    review: <circle cx="8" cy="8" r="5" fill="#f5b83d" stroke="#a8721a" strokeWidth="1" />, // the edge keeps it visible on Paper
    approved: (
      <>
        <circle cx="8" cy="8" r="6.5" fill="#22a065" />
        <path d="m5.2 8.2 1.9 1.9 3.7-4" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ),
    failed: (
      <>
        <circle cx="8" cy="8" r="6.5" fill="var(--danger)" />
        <path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  }[state];
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" role="img" aria-label={label}>
      <title>{label}</title>
      {glyph}
    </svg>
  );
}

export const stateLabel: Record<JobState, string> = {
  queued: "Queued",
  running: "Running",
  review: "Needs review",
  approved: "Approved",
  failed: "Failed",
};

function inline(text: string, key: number) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return (
    <Fragment key={key}>
      {parts.map((p, i) =>
        p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p.startsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : p,
      )}
    </Fragment>
  );
}

/** Just enough markdown for the sample replies: paragraphs, lists, code. */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const blocks = text.split(/```/);
  return (
    <div className="md leading-relaxed">
      {blocks.map((block, i) => {
        if (i % 2 === 1) {
          const [, ...code] = block.split("\n");
          return <pre key={i}>{code.join("\n").replace(/\n$/, "")}</pre>;
        }
        return block
          .split(/\n{2,}/)
          .filter((p) => p.trim())
          .map((p, j) =>
            p.trim().startsWith("- ") ? (
              <ul key={`${i}-${j}`}>
                {p.trim().split("\n").map((li, k) => <li key={k}>{inline(li.replace(/^- /, ""), k)}</li>)}
              </ul>
            ) : (
              <p key={`${i}-${j}`}>{inline(p, j)}</p>
            ),
          );
      })}
      {streaming && <span className="ml-0.5 inline-block h-[1.05em] w-[0.45em] translate-y-[0.18em] bg-accent animate-caret" />}
    </div>
  );
}

/** Personal / Global switch with a sliding pill. */
export function SpaceSwitch({ value, onChange, labels }: { value: "personal" | "global"; onChange: (v: "personal" | "global") => void; labels: [string, string] }) {
  return (
    <div role="tablist" aria-label="Personal or Global" className="relative grid shrink-0 grid-cols-2 rounded-full border border-line bg-panel p-0.5 text-small whitespace-nowrap">
      <span
        className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-full bg-raised shadow-sm transition-transform duration-[calc(var(--m)*380ms)] ease-out-soft"
        style={{ transform: value === "global" ? "translateX(100%)" : "none" }}
      />
      {(["personal", "global"] as const).map((v, i) => (
        <button
          key={v}
          role="tab"
          aria-selected={value === v}
          onClick={() => onChange(v)}
          className={`focus-ring relative z-10 rounded-full px-4 py-1 font-medium transition-colors ${value === v ? "text-fg" : "text-muted hover:text-fg"}`}
        >
          {labels[i]}
        </button>
      ))}
    </div>
  );
}
