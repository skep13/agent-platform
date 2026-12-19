import { useState, type CSSProperties } from "react";
import { COMPANY, GLOBAL, PERSONAL } from "./brand";
import { CompanyMark, ExtensionMark, PersonalMark } from "./parts";
import { bitmaps, TerminalArt } from "./pixel";
import { companyLogos, personalLogos, useDesign, type Design } from "./theme";

/** The Paper surface, so each mark can be judged on light as well as dark. */
const paper = {
  "--bg": "#f5f4f1", "--panel": "#ffffff", "--raised": "#eeede8", "--line": "#e0ded8",
  "--text": "#17181b", "--muted": "#5c6069", "--accent-text": "var(--accent-strong)",
} as CSSProperties;

function Sizes({ id }: { id: string }) {
  return (
    <div className="flex items-end gap-4">
      <CompanyMark variant={id} className="size-16" />
      <CompanyMark variant={id} className="size-8" />
      <CompanyMark variant={id} className="size-6" />
      <CompanyMark variant={id} className="size-4" />
    </div>
  );
}

function Family({ id }: { id: string }) {
  return (
    <div className="flex items-center gap-3 text-small">
      <span className="flex items-center gap-2 font-semibold"><CompanyMark variant={id} className="size-6" />{COMPANY}</span>
      <span className="text-muted">·</span>
      <span className="flex items-center gap-1.5"><ExtensionMark className="size-5" />{GLOBAL}</span>
      <span className="flex items-center gap-1.5"><PersonalMark className="size-5" />{PERSONAL}</span>
    </div>
  );
}

function Side({ id, light }: { id: string; light?: boolean }) {
  return (
    <div className="flex flex-col gap-5 bg-bg p-5 text-fg" style={light ? paper : undefined}>
      <Sizes id={id} />
      <Family id={id} />
      <div className="flex items-center gap-2.5 border-t border-line pt-4">
        <CompanyMark variant={id} className="size-9" />
        <span className="font-head text-[1.6rem] leading-none font-semibold tracking-tight">{COMPANY}</span>
      </div>
    </div>
  );
}

/** Every Room of AIs mark at app-icon, nav and favicon size, on dark and light, beside the product marks. */
export function Logos({ setDesign }: { setDesign: (d: Design) => void }) {
  const design = useDesign();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <h1 className="font-head text-title leading-tight font-semibold tracking-tight">{COMPANY} logo</h1>
        <p className="mt-2 max-w-[60ch] text-muted">
          Each mark at 64, 32, 24 and 16 pixels, next to the {GLOBAL} and {PERSONAL} marks, then as a wordmark. Left is the dark Terminal surface, right is Paper.
          Pick one to use it across the sites.
        </p>
        <div className="mt-8 grid gap-5">
          {companyLogos.map((l, i) => {
            const on = design.companyLogo === l.id;
            return (
              <section key={l.id} className={`overflow-hidden rounded-ui-lg border animate-rise ${on ? "border-accent" : "border-line"}`} style={{ animationDelay: `${i * 50}ms` }}>
                <header className="flex items-center gap-3 border-b border-line bg-panel px-5 py-3">
                  <h2 className="font-semibold">{l.name}</h2>
                  <p className="min-w-0 flex-1 truncate text-small text-muted">{l.note}</p>
                  <button
                    onClick={() => setDesign({ ...design, companyLogo: l.id })}
                    aria-pressed={on}
                    className={`focus-ring rounded-ui-sm border px-3 py-1 text-small font-medium transition ${on ? "border-accent bg-accent text-accent-ink" : "border-line hover:border-fg/30"}`}
                  >
                    {on ? "In use" : "Use this"}
                  </button>
                </header>
                <div className="grid sm:grid-cols-2">
                  <Side id={l.id} />
                  <Side id={l.id} light />
                </div>
              </section>
            );
          })}
        </div>

        <h1 id="oriel" className="mt-16 font-head text-title leading-tight font-semibold tracking-tight">{PERSONAL} logo</h1>
        <p className="mt-2 max-w-[60ch] text-muted">
          The pixel marks are drawn on a grid, so the same picture is the app icon and the art {PERSONAL} prints when it starts in a terminal.
          The Oriole is the pick; Prompt, the previous app icon, is vector only.
        </p>
        <div className="mt-8 grid gap-5">
          {personalLogos.map((l, i) => <OrielCard key={l.id} id={l.id} name={l.name} note={l.note} i={i} setDesign={setDesign} />)}
        </div>
      </div>
    </div>
  );
}

function OrielCard({ id, name, note, i, setDesign }: { id: string; name: string; note: string; i: number; setDesign: (d: Design) => void }) {
  const design = useDesign();
  const on = design.personalLogo === id;
  const [play, setPlay] = useState(0);
  const pixel = Boolean(bitmaps[id]);
  return (
    <section className={`overflow-hidden rounded-ui-lg border animate-rise ${on ? "border-accent" : "border-line"}`} style={{ animationDelay: `${i * 50}ms` }}>
      <header className="flex items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <h2 className="font-semibold">{name}</h2>
        <p className="min-w-0 flex-1 truncate text-small text-muted">{note}</p>
        {pixel && <button onClick={() => setPlay((n) => n + 1)} className="focus-ring rounded-ui-sm border border-line px-3 py-1 text-small transition hover:border-fg/30">Replay</button>}
        <button
          onClick={() => setDesign({ ...design, personalLogo: id })}
          aria-pressed={on}
          className={`focus-ring rounded-ui-sm border px-3 py-1 text-small font-medium transition ${on ? "border-accent bg-accent text-accent-ink" : "border-line hover:border-fg/30"}`}
        >
          {on ? "In use" : "Use this"}
        </button>
      </header>
      <div className="grid md:grid-cols-[1fr_1.3fr]">
        <div className="grid grid-rows-2">
          {[false, true].map((light) => (
            <div key={String(light)} className="flex items-end gap-4 bg-bg p-5 text-fg" style={light ? paper : undefined}>
              {["size-16", "size-8", "size-6", "size-4"].map((c) => <PersonalMark key={c} variant={id} className={c} />)}
              <span className="ml-2 flex items-center gap-2 font-semibold"><PersonalMark variant={id} className="size-6" />{PERSONAL}</span>
            </div>
          ))}
        </div>
        <div className="grid place-items-center bg-[color-mix(in_oklab,var(--bg)_60%,black)] p-5">
          {pixel ? <TerminalArt id={id} play={play} /> : <p className="max-w-[32ch] text-center text-small text-muted">Vector only: a terminal can't print this one. Pixel prompt is its grid version.</p>}
        </div>
      </div>
    </section>
  );
}
