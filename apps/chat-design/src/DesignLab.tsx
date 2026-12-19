import { useState, type ReactNode } from "react";
import { accents, decided, describe, fonts, monos, presets, surfaces, type Design } from "./theme";
import { Icon } from "./parts";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3.5">
      <h3 className="mb-2.5 flex items-baseline text-[11px] font-medium tracking-wide text-muted uppercase">
        {title}
        {hint && <span className="ml-auto text-[11px] font-normal tracking-normal normal-case">{hint}</span>}
      </h3>
      {children}
    </section>
  );
}

function Segment<T extends string>({ value, options, onChange }: { value: T; options: T[]; onChange: (v: T) => void }) {
  return (
    <div className="grid rounded-ui-sm border border-line bg-bg p-0.5" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button
          key={o}
          onClick={() => onChange(o)}
          className={`focus-ring rounded-[calc(var(--r)*0.45)] py-1 text-[12.5px] capitalize transition ${value === o ? "bg-raised font-medium text-fg shadow-sm" : "text-muted hover:text-fg"}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

export function DesignLab({ design, setDesign, open, setOpen }: { design: Design; setDesign: (d: Design) => void; open: boolean; setOpen: (o: boolean) => void }) {
  const [copied, setCopied] = useState(false);
  const set = <K extends keyof Design>(k: K, v: Design[K]) => setDesign({ ...design, [k]: v });
  const shuffle = () => {
    const pick = <T,>(l: T[]) => l[Math.floor(Math.random() * l.length)];
    setDesign({
      accent: pick(accents).id,
      surface: pick(surfaces).id,
      font: pick(fonts).id,
      mono: pick(monos).id,
      messages: pick(["open", "bubbles"] as const),
      density: pick(["comfortable", "compact"] as const),
      motion: "full",
    });
  };
  const copy = async () => {
    await navigator.clipboard.writeText(describe(design));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <>
      {!open && <button
        onClick={() => setOpen(true)}
        title="Design lab (⌘.)"
        className={`focus-ring fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-full border border-line bg-panel px-3.5 py-2 text-[13px] font-medium shadow-lg transition duration-[calc(var(--m)*300ms)] animate-pop-in hover:-translate-y-0.5`}
      >
        <Icon name="palette" className="size-4 text-accent-text" /> Design lab
      </button>}
      {open && (
        <aside className="fixed top-0 right-0 bottom-0 z-40 flex w-[332px] flex-col border-l border-line bg-panel shadow-2xl animate-drawer">
          <header className="flex items-center gap-2 border-b border-line px-4 py-3">
            <Icon name="palette" className="size-4 text-accent-text" />
            <span className="text-sm font-semibold">Design lab</span>
            <button onClick={() => setOpen(false)} className="focus-ring ml-auto grid size-7 place-items-center rounded-ui-sm text-muted hover:bg-raised hover:text-fg">
              <Icon name="x" />
            </button>
          </header>
          <div className="flex-1 overflow-y-auto">
            <Section title="Complete looks" hint="keys 1–4">
              <div className="grid grid-cols-2 gap-1.5">
                {presets.map((p) => {
                  const on = JSON.stringify(p.design) === JSON.stringify(design);
                  return (
                    <button
                      key={p.key}
                      onClick={() => setDesign(p.design)}
                      className={`focus-ring rounded-ui-sm border px-2.5 py-2 text-left text-[12.5px] transition ${on ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}
                    >
                      <span className="font-medium">{p.name}</span>
                    </button>
                  );
                })}
              </div>
            </Section>

            <Section title="Accent colour">
              <div className="grid grid-cols-6 gap-2">
                {accents.map((a) => (
                  <button
                    key={a.id}
                    title={`${a.name} · ${a.note}`}
                    onClick={() => set("accent", a.id)}
                    className={`focus-ring grid aspect-square place-items-center rounded-full border-2 transition duration-200 hover:scale-110 ${design.accent === a.id ? "border-fg" : "border-transparent"}`}
                  >
                    <span className="size-[70%] rounded-full" style={{ background: a.base }} />
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-muted">
                <span className="text-fg">{accents.find((a) => a.id === design.accent)?.name}</span> · {accents.find((a) => a.id === design.accent)?.note}
              </p>
            </Section>

            <Section title="Surface">
              <div className="space-y-1.5">
                {surfaces.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => set("surface", s.id)}
                    className={`focus-ring flex w-full items-center gap-3 rounded-ui-sm border p-2 text-left transition ${design.surface === s.id ? "border-accent bg-accent/10" : "border-line hover:border-fg/30"}`}
                  >
                    <span className="flex h-7 w-12 overflow-hidden border border-black/20" style={{ borderRadius: Math.min(s.radius, 8) }}>
                      <span className="w-1/3" style={{ background: s.panel }} />
                      <span className="flex-1" style={{ background: s.bg }}><span className="m-1 block h-1.5 w-4 rounded-sm" style={{ background: s.raised }} /></span>
                    </span>
                    <span className="leading-tight">
                      <span className="block text-[13px] font-medium">{s.name}</span>
                      <span className="block text-[11.5px] text-muted">{s.note}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Section>

            <Section title="Typeface">
              <div className="space-y-1">
                {fonts.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => set("font", f.id)}
                    className={`focus-ring flex w-full items-baseline gap-2 rounded-ui-sm px-2.5 py-1.5 text-left transition ${design.font === f.id ? "bg-raised" : "hover:bg-raised/60"}`}
                  >
                    <span className="text-[15px]" style={{ fontFamily: f.stack }}>{f.name}</span>
                    <span className="ml-auto text-[11px] text-muted">{f.note}</span>
                  </button>
                ))}
              </div>
              <div className="mt-2.5">
                <Segment value={design.mono} options={monos.map((m) => m.id)} onChange={(v) => set("mono", v)} />
                <div className="mt-1 grid grid-cols-3 text-center text-[10.5px] text-muted">
                  {monos.map((m) => <span key={m.id} style={{ fontFamily: m.stack }}>{m.name}</span>)}
                </div>
              </div>
            </Section>

            <Section title="Messages">
              <Segment value={design.messages} options={["open", "bubbles"]} onChange={(v) => set("messages", v)} />
            </Section>
            <Section title="Density">
              <Segment value={design.density} options={["comfortable", "compact"]} onChange={(v) => set("density", v)} />
            </Section>
            <Section title="Motion">
              <Segment value={design.motion} options={["full", "subtle", "off"]} onChange={(v) => set("motion", v)} />
            </Section>
          </div>
          <footer className="space-y-2 border-t border-line p-3">
            <p className="text-[11.5px] leading-snug text-muted">{describe(design)}</p>
            <div className="flex gap-1.5">
              <button onClick={() => setDesign(decided)} title="Back to the decided look" className="focus-ring grid size-8 place-items-center rounded-ui-sm border border-line text-muted hover:text-fg"><Icon name="reset" /></button>
              <button onClick={shuffle} title="Shuffle" className="focus-ring grid size-8 place-items-center rounded-ui-sm border border-line text-muted hover:text-fg"><Icon name="shuffle" /></button>
              <button onClick={copy} className="focus-ring flex flex-1 items-center justify-center gap-1.5 rounded-ui-sm bg-accent-strong text-[13px] font-medium text-accent-ink transition hover:brightness-110 active:scale-[0.98]">
                <Icon name={copied ? "check" : "copy"} /> {copied ? "Copied" : "Copy my choice"}
              </button>
            </div>
          </footer>
        </aside>
      )}
    </>
  );
}
