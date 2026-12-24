import { useState, type ReactNode } from "react";
import { GLOBAL, PERSONAL } from "./brand";
import { CompanyMark, ExtensionMark, Icon, PersonalMark } from "./parts";
import type { Page } from "./Sites";
import { accents, annexLogos, companyLogos, contrast, decided, describe, fonts, headings, isLook, monos, personalLogos, presets, resolve, surfaces, type Design } from "./theme";

export const pages: { id: Page; name: string; group: string }[] = [
  { id: "roa", name: "Room of AIs", group: "Websites" },
  { id: "platform", name: "Platform", group: "Websites" },
  { id: "annex-site", name: GLOBAL, group: "Websites" },
  { id: "personal-site", name: PERSONAL, group: "Websites" },
  { id: "annex", name: GLOBAL, group: "Apps" },
  { id: "personal", name: PERSONAL, group: "Apps" },
  { id: "logos", name: "Logos", group: "Brand" },
];

function Section({ title, hint, children, open: start = true }: { title: string; hint?: string; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <section className="border-b border-line">
      <h3>
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="focus-ring flex w-full items-center px-4 py-3 text-left text-micro font-medium tracking-wide text-muted uppercase hover:text-fg">
          {title}
          {hint && <span className="ml-2 text-micro font-normal tracking-normal normal-case">{hint}</span>}
          <Icon name="chevron" className={`ml-auto size-3.5 transition-transform duration-[calc(var(--m)*250ms)] ${open ? "rotate-180" : ""}`} />
        </button>
      </h3>
      {open && <div className="px-4 pb-4 animate-fade-in">{children}</div>}
    </section>
  );
}

function Segment<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: T[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid rounded-ui-sm border border-line bg-bg p-0.5" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button
          key={o}
          role="radio"
          aria-checked={value === o}
          onClick={() => onChange(o)}
          className={`focus-ring rounded-[calc(var(--r)*0.45)] py-1 text-small capitalize transition ${value === o ? "bg-raised font-medium text-fg shadow-sm" : "text-muted hover:text-fg"}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-3 last:mb-0">
      <div className="mb-1.5 text-small text-fg/90">{label}</div>
      {children}
    </div>
  );
}

function Contrast({ design }: { design: Design }) {
  const c = resolve(design);
  const checks: [string, string, string, number][] = [
    ["Body text", c.text, c.bg, 4.5],
    ["Secondary text", c.muted, c.raised, 4.5],
    ["Links", c.link, c.bg, 4.5],
    ["Button label", c.ink, c.strong, 4.5],
    ["Borders vs page", c.line, c.bg, 1.2],
  ];
  return (
    <div className="space-y-1">
      {checks.map(([name, fg, bg, need]) => {
        const r = contrast(fg, bg);
        const ok = r >= need;
        return (
          <div key={name} className="flex items-center gap-2 text-small">
            <span className="grid h-5 w-7 place-items-center rounded-[4px] border border-line text-micro font-semibold" style={{ color: fg, background: bg }}>Aa</span>
            <span>{name}</span>
            <span className="ml-auto font-mono text-caption text-muted tabular-nums">{r.toFixed(1)}:1</span>
            <span className={`w-10 rounded px-1 text-center text-micro font-semibold ${ok ? "bg-emerald-500/15 text-emerald-500" : "bg-danger/15 text-danger"}`}>{ok ? (need > 2 ? (r >= 7 ? "AAA" : "AA") : "OK") : "Fail"}</span>
          </div>
        );
      })}
      <p className="pt-1 text-caption text-muted">WCAG 2.1: 4.5:1 for text, 7:1 for AAA.</p>
    </div>
  );
}

export function DesignLab({ design, setDesign, open, setOpen, page, setPage }: { design: Design; setDesign: (d: Design) => void; open: boolean; setOpen: (o: boolean) => void; page: Page; setPage: (p: Page) => void }) {
  const [copied, setCopied] = useState(false);
  const set = <K extends keyof Design>(k: K, v: Design[K]) => setDesign({ ...design, [k]: v });
  const shuffle = () => {
    const pick = <T,>(l: T[]) => l[Math.floor(Math.random() * l.length)];
    setDesign({ ...design, accent: pick(accents).id, surface: pick(surfaces).id, font: pick(fonts).id, heading: pick(headings).id, mono: pick(monos).id, messages: pick(["open", "bubbles"] as const) });
  };
  const copy = async () => {
    await navigator.clipboard.writeText(describe(design));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  if (!open)
    return (
      <button onClick={() => setOpen(true)} title="Design lab (⌘.)" className="focus-ring fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-full border border-line bg-panel px-3.5 py-2 text-small font-medium shadow-lg transition animate-pop-in hover:-translate-y-0.5">
        <Icon name="palette" className="size-4 text-accent-text" /> Design lab
      </button>
    );

  return (
    <aside aria-label="Design lab" className="fixed top-0 right-0 bottom-0 z-40 flex w-[20.75rem] flex-col border-l border-line bg-panel shadow-2xl animate-drawer">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="palette" className="size-4 text-accent-text" />
        <span className="text-sm font-semibold">Design lab</span>
        <button onClick={() => setOpen(false)} aria-label="Close design lab" className="focus-ring ml-auto grid size-7 place-items-center rounded-ui-sm text-muted hover:bg-raised hover:text-fg">
          <Icon name="x" />
        </button>
      </header>

      <div className="border-b border-line p-3">
        {["Websites", "Apps", "Brand"].map((g) => (
          <div key={g} className="mb-2 last:mb-0">
            <div className="mb-1 px-1 text-micro font-medium tracking-wide text-muted uppercase">{g}</div>
            <div className="flex flex-wrap gap-1">
              {pages.filter((p) => p.group === g).map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPage(p.id)}
                  aria-current={page === p.id ? "page" : undefined}
                  className={`focus-ring rounded-full border px-3 py-1 text-small transition ${page === p.id ? "border-accent bg-accent/12 font-medium text-fg" : "border-line text-muted hover:text-fg"}`}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        <Section title="Complete looks" hint="keys 1–5">
          <div className="grid grid-cols-2 gap-1.5">
            {presets.map((p) => (
              <button
                key={p.key}
                onClick={() => setDesign({ ...design, ...p.look })}
                aria-pressed={isLook(design, p.look)}
                className={`focus-ring rounded-ui-sm border px-2.5 py-2 text-left text-small font-medium transition ${isLook(design, p.look) ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}
              >
                {p.name}
              </button>
            ))}
          </div>
        </Section>

        {page === "roa" && (
          <Section title="Room of AIs site">
            <Row label="Hero picture"><Segment label="Hero picture" value={design.roaHero} options={["windows", "rooms"]} onChange={(v) => set("roaHero", v)} /></Row>
            <p className="text-caption text-muted">Windows: the Lit windows mark as four rooms, Oriel's lit. Rooms: the earlier three cards.</p>
          </Section>
        )}

        <Section title="Logos">
          <Row label="Room of AIs">
            <div className="grid grid-cols-3 gap-1.5">
              {companyLogos.map((l) => (
                <button key={l.id} onClick={() => set("companyLogo", l.id)} aria-pressed={design.companyLogo === l.id} title={l.note}
                  className={`focus-ring flex flex-col items-center gap-1.5 rounded-ui-sm border p-2 text-micro transition ${design.companyLogo === l.id ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}>
                  <CompanyMark variant={l.id} className="size-8" />{l.name}
                </button>
              ))}
            </div>
          </Row>
          <Row label={PERSONAL}>
            <div className="grid grid-cols-4 gap-1.5">
              {personalLogos.map((l) => (
                <button key={l.id} onClick={() => set("personalLogo", l.id)} aria-pressed={design.personalLogo === l.id} title={l.note}
                  className={`focus-ring flex flex-col items-center gap-1.5 rounded-ui-sm border p-2 text-micro transition ${design.personalLogo === l.id ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}>
                  <PersonalMark variant={l.id} className="size-8" />{l.name}
                </button>
              ))}
            </div>
          </Row>
          <Row label="Annex · colours of the Extension">
            <div className="grid grid-cols-5 gap-1.5">
              {annexLogos.map((l) => (
                <button key={l.id} onClick={() => set("annexLogo", l.id)} aria-pressed={design.annexLogo === l.id} title={`${l.name} · ${l.note}`}
                  className={`focus-ring flex flex-col items-center gap-1.5 rounded-ui-sm border p-2 text-center text-micro leading-tight transition ${design.annexLogo === l.id ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}>
                  <ExtensionMark variant={l.id} className="size-8" />{l.name}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-caption text-muted">{annexLogos.find((l) => l.id === design.annexLogo)?.note}. The first four follow the accent you pick.</p>
          </Row>
        </Section>

        <Section title="Colour">
          <Row label="Accent">
            <div className="grid grid-cols-6 gap-2" role="radiogroup" aria-label="Accent colour">
              {accents.map((a) => (
                <button key={a.id} role="radio" aria-checked={design.accent === a.id} aria-label={a.name} title={`${a.name} · ${a.note}`} onClick={() => set("accent", a.id)}
                  className={`focus-ring grid aspect-square place-items-center rounded-full border-2 transition duration-200 hover:scale-110 ${design.accent === a.id ? "border-fg" : "border-transparent"}`}>
                  <span className="size-[70%] rounded-full" style={{ background: a.base }} />
                </button>
              ))}
            </div>
            <p className="mt-2 text-caption text-muted">
              <span className="text-fg">{accents.find((a) => a.id === design.accent)?.name}</span> · {accents.find((a) => a.id === design.accent)?.note}
            </p>
          </Row>
          <Row label="Surface">
            <div className="space-y-1.5">
              {surfaces.map((s) => (
                <button key={s.id} onClick={() => set("surface", s.id)} aria-pressed={design.surface === s.id}
                  className={`focus-ring flex w-full items-center gap-3 rounded-ui-sm border p-2 text-left transition ${design.surface === s.id ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}>
                  <span className="flex h-7 w-12 overflow-hidden border border-black/20" style={{ borderRadius: Math.min(s.radius, 8) }}>
                    <span className="w-1/3" style={{ background: s.panel }} />
                    <span className="flex-1" style={{ background: s.bg }}><span className="m-1 block h-1.5 w-4 rounded-sm" style={{ background: s.raised }} /></span>
                  </span>
                  <span className="leading-tight">
                    <span className="block text-small font-medium">{s.name}</span>
                    <span className="block text-caption text-muted">{s.note}</span>
                  </span>
                </button>
              ))}
            </div>
          </Row>
        </Section>

        <Section title="Typography">
          <Row label="Body">
            <div className="space-y-0.5">
              {fonts.map((f) => (
                <button key={f.id} onClick={() => set("font", f.id)} aria-pressed={design.font === f.id}
                  className={`focus-ring flex w-full items-baseline gap-2 rounded-ui-sm px-2.5 py-1.5 text-left transition ${design.font === f.id ? "bg-raised" : "hover:bg-raised/60"}`}>
                  <span className="text-body" style={{ fontFamily: f.stack }}>{f.name}</span>
                  <span className="ml-auto text-micro text-muted">{f.note}</span>
                </button>
              ))}
            </div>
          </Row>
          <Row label="Headings">
            <div className="space-y-0.5">
              {headings.map((f) => (
                <button key={f.id} onClick={() => set("heading", f.id)} aria-pressed={design.heading === f.id}
                  className={`focus-ring flex w-full items-baseline gap-2 rounded-ui-sm px-2.5 py-1.5 text-left transition ${design.heading === f.id ? "bg-raised" : "hover:bg-raised/60"}`}>
                  <span className="text-lead" style={{ fontFamily: f.stack || undefined }}>{f.name}</span>
                  <span className="ml-auto text-micro text-muted">{f.note}</span>
                </button>
              ))}
            </div>
          </Row>
          <Row label="Code">
            <Segment label="Code font" value={design.mono} options={monos.map((m) => m.id)} onChange={(v) => set("mono", v)} />
            <div className="mt-1 grid grid-cols-3 text-center text-micro text-muted">
              {monos.map((m) => <span key={m.id} style={{ fontFamily: m.stack }}>{m.name}</span>)}
            </div>
          </Row>
        </Section>

        <Section title="Layout">
          <Row label="Detail in the apps">
            <Segment label="Detail" value={design.detail} options={["simple", "full"]} onChange={(v) => set("detail", v)} />
            <p className="mt-1.5 text-caption text-muted">Simple hides jobs, members and stats until you open them.</p>
          </Row>
          <Row label="Messages"><Segment label="Messages" value={design.messages} options={["open", "bubbles"]} onChange={(v) => set("messages", v)} /></Row>
          <Row label="Density"><Segment label="Density" value={design.density} options={["comfortable", "compact"]} onChange={(v) => set("density", v)} /></Row>
        </Section>

        <Section title="Accessibility">
          <Row label="Text size"><Segment label="Text size" value={design.textSize} options={["default", "large"]} onChange={(v) => set("textSize", v)} /></Row>
          <Row label="Motion"><Segment label="Motion" value={design.motion} options={["full", "subtle", "off"]} onChange={(v) => set("motion", v)} /></Row>
          <Row label="Contrast of this look"><Contrast design={design} /></Row>
        </Section>
      </div>

      <footer className="space-y-2 border-t border-line p-3">
        <p className="line-clamp-3 text-caption leading-snug text-muted" title={describe(design)}>{describe(design)}</p>
        <div className="flex gap-1.5">
          <button onClick={() => setDesign(decided)} title="Back to the chosen look" aria-label="Reset to the chosen look" className="focus-ring grid size-8 place-items-center rounded-ui-sm border border-line text-muted hover:text-fg"><Icon name="reset" /></button>
          <button onClick={shuffle} title="Shuffle colours and fonts" aria-label="Shuffle colours and fonts" className="focus-ring grid size-8 place-items-center rounded-ui-sm border border-line text-muted hover:text-fg"><Icon name="shuffle" /></button>
          <button onClick={copy} className="focus-ring flex flex-1 items-center justify-center gap-1.5 rounded-ui-sm bg-accent-strong text-small font-medium text-accent-ink transition hover:brightness-110 active:scale-[0.98]">
            <Icon name={copied ? "check" : "copy"} /> {copied ? "Copied" : "Copy my choice"}
          </button>
        </div>
      </footer>
    </aside>
  );
}
