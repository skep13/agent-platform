import type { CSSProperties } from "react";
import { COMPANY, GLOBAL, PERSONAL } from "./brand";
import { CompanyMark, ExtensionMark, PersonalMark } from "./parts";
import { companyLogos, useDesign, type Design } from "./theme";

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
      </div>
    </div>
  );
}
