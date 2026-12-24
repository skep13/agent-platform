import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode, useSyncExternalStore } from "react";
import { COMPANY, GLOBAL, PERSONAL } from "./brand";
import { CompanyMark, Icon } from "./parts";
import { CONTRIBUTING, DOCS, GITHUB, ISSUES, PRIVACY, ROOM, SECURITY, STATUS, STATUS_PAGE, SUPPORT, TERMS } from "./links";

export type Page = "roa" | "platform" | "annex-site" | "annex" | "personal-site" | "personal" | "logos";
/** Open a page; section is the id of a part of it to scroll to. */
export type Go = (p: Page, section?: string) => void;

/** How the pages link to each other: real addresses on the sites, page switches in the design lab. */
export const Links = createContext<{ href: (p: Page, section?: string) => string; go: Go; root: string }>({ href: () => "#", go: () => undefined, root: "/" });

/** The address of a product picture, from whichever folder the page is in. */
export const useShot = () => { const { root } = useContext(Links); return (name: string) => `${root}assets/shots/${name}.webp`; };

/** Other websites open in a new tab; our own sites and sign-in stay in this one. */
export const outside = (href: string) => (/^https?:/.test(href) && !/^https:\/\/([a-z-]+\.)?roomofais\.xyz(\/|$)/.test(href) ? { target: "_blank", rel: "noopener noreferrer" } : {});

/** A link to one of our own pages, or to a section of this one. */
export function To({ page, section, className, children }: { page: Page; section?: string; className?: string; children: ReactNode }) {
  const { href, go } = useContext(Links);
  const to = href(page, section);
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (!to.startsWith("#") || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // another page, or a new tab or window
        e.preventDefault();
        go(page, section);
      }}
    >
      {children}
    </a>
  );
}

/** Fades a block up the first time it scrolls into view. */
export function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && (setSeen(true), io.disconnect()), { rootMargin: "0px 0px 80px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={`reveal transition duration-[calc(var(--m)*700ms)] ease-out-soft ${seen ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0"} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

/** A headline that rises in word by word. */
export function Words({ text, start = 0, className = "" }: { text: string; start?: number; className?: string }) {
  return (
    <span className={className}>
      {text.split(" ").map((w, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className="inline-block animate-word" style={{ animationDelay: `calc(var(--m) * ${120 + (start + i) * 70}ms)` }}>{w}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** links are [label, section id or web address, the page if it is another one]. On a phone they fold into a menu. */
export function Nav({ mark, name, links, cta, home }: { mark: ReactNode; name: ReactNode; links: [string, string, Page?][]; cta: ReactNode; home: Page }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const items = (className: string) =>
    links.map(([label, to, page = home]) =>
      /^https?:/.test(to) ? (
        <a key={label} href={to} {...outside(to)} className={className}>{label}</a>
      ) : (
        <To key={label} page={page} section={to || undefined} className={className}>{label}</To>
      ),
    );
  const up = home !== "roa";   // every page but the main one has a way back to it
  return (
    <header className="sticky top-3 z-20 mt-3 px-3">
      <div className="mx-auto flex h-14 max-w-[76rem] items-center gap-1.5 rounded-full border border-line bg-panel pr-1.5 pl-3 sm:gap-8 sm:pr-2 sm:pl-5">
        <div className="flex items-center gap-2">
          {up && (
            <>
              <To page="roa" className="focus-ring -ml-2 grid size-10 place-items-center rounded-full transition hover:bg-raised"><CompanyMark className="size-6" /><span className="sr-only">{COMPANY} home</span></To>
              <span aria-hidden="true" className="mr-1 hidden text-muted sm:inline">/</span>
            </>
          )}
          <To page={home} className="focus-ring flex items-center gap-2.5 rounded-full font-semibold tracking-tight"><span className={up ? "hidden sm:contents" : "contents"}>{mark}</span>{name}</To>
        </div>
        <nav aria-label="Main" className="hidden gap-6 text-sm text-muted lg:flex">{items("focus-ring rounded-ui-sm transition hover:text-fg")}</nav>
        <div className="ml-auto flex items-center gap-2">
          <div className="contents max-[22rem]:hidden">{cta}</div>
          <details ref={menu} className="relative lg:hidden" onClick={(e) => (e.target as HTMLElement).closest("a") && menu.current && (menu.current.open = false)}>
            <summary aria-label="Menu" className="focus-ring grid size-10 cursor-pointer list-none place-items-center rounded-full bg-raised [&::-webkit-details-marker]:hidden">
              <svg viewBox="0 0 24 24" className="size-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M4 8h16M4 16h16" /></svg>
            </summary>
            <nav aria-label="Main" className="absolute top-12 right-0 grid w-52 rounded-ui-lg border border-line bg-panel p-2">{up && <To page="roa" className="focus-ring rounded-ui px-3 py-2.5 text-sm hover:bg-raised">{COMPANY} home</To>}{items("focus-ring rounded-ui px-3 py-2.5 text-sm hover:bg-raised")}</nav>
          </details>
        </div>
      </div>
    </header>
  );
}

const btn = (primary?: boolean) =>
  `focus-ring inline-flex min-h-10 items-center gap-2 rounded-full px-4 py-2 text-sm sm:px-5 font-medium whitespace-nowrap transition duration-[calc(var(--m)*200ms)] ${primary ? "bg-accent-strong text-accent-ink hover:brightness-110" : "bg-raised text-fg hover:bg-line"}`;

export function Btn({ children, primary, onClick, href }: { children: ReactNode; primary?: boolean; onClick?: () => void; href?: string }) {
  if (href) return <a href={href} {...outside(href)} className={btn(primary)}>{children}</a>;
  return <button onClick={onClick} className={btn(primary)}>{children}</button>;
}

export function BtnTo({ children, primary, page, section }: { children: ReactNode; primary?: boolean; page: Page; section?: string }) {
  return <To page={page} section={section} className={btn(primary)}>{children}</To>;
}

export function Pill({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "accent" | "amber" }) {
  const c = { muted: "border-line text-muted", accent: "border-accent/40 bg-accent/10 text-accent-text", amber: "border-amber-400/40 bg-amber-400/10 text-amber-500" }[tone];
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption font-medium ${c}`}>{children}</span>;
}

export function H1({ children }: { children: ReactNode }) {
  return <h1 className="font-head text-[clamp(2.3rem,5vw,4rem)] leading-[1.04] font-semibold tracking-[-0.035em] text-balance">{children}</h1>;
}

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="font-head text-[clamp(1.8rem,3.4vw,2.6rem)] leading-[1.1] font-semibold tracking-tight text-balance">{children}</h2>;
}

/** One stretch of a page. A tinted one is a large rounded panel set into it. */
export function Section({ id, tint, label, children }: { id?: string; tint?: boolean; label?: string; children: ReactNode }) {
  return (
    <section id={id} aria-label={label} className={`scroll-mt-20 px-3 ${tint ? "my-3" : ""}`}>
      <div className={`mx-auto max-w-[76rem] py-16 sm:px-8 md:py-24 ${tint ? "band px-5" : "px-3"}`}>{children}</div>
    </section>
  );
}

/** A section with its heading in the left column and the content beside it. */
export function Split({ id, title, intro, children, tint }: { id: string; title: string; intro?: ReactNode; children: ReactNode; tint?: boolean }) {
  return (
    <Section id={id} tint={tint}>
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <H2>{title}</H2>
          {intro && <div className="mt-4 max-w-md leading-relaxed text-muted">{intro}</div>}
        </div>
        <Reveal className="min-w-0">{children}</Reveal>
      </div>
    </Section>
  );
}

type NetworkState = { online: number; sandbox: boolean; desktop: boolean; tools: number };
let asked: Promise<NetworkState | null> | undefined;
/** What Annex says about itself right now: the same public numbers as its front page. Sends no cookies. */
const askNetwork = () => (asked ??= fetch(STATUS, { credentials: "omit", referrerPolicy: "no-referrer" })
  .then(async (r) => {
    const d = (await r.json()) as { agents?: { online: boolean }[]; bench?: boolean; desktop?: boolean; tools?: number };
    return r.ok && d.agents ? { online: d.agents.filter((a) => a.online).length, sandbox: !!d.bench, desktop: !!d.desktop, tools: d.tools ?? 0 } : null;
  })
  .catch(() => null));

/** One line on what is up on Annex right now. children shows until it answers, and if it can't be reached. */
export function Live({ children }: { children: ReactNode }) {
  const [now, setNow] = useState<NetworkState | null>(null);
  useEffect(() => { let on = true; void askNetwork().then((s) => on && setNow(s)); return () => { on = false; }; }, []);
  if (!now) return <>{children}</>;
  const up = [now.sandbox && "the sandbox", now.desktop && "the desktop"].filter(Boolean).join(" and ");
  return (
    <span className="inline-flex items-baseline gap-2">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${up ? "bg-accent" : "border border-muted"}`} />
      <span>Right now: {up ? `${up} ${now.sandbox && now.desktop ? "are" : "is"} up` : "the sandbox and the desktop are down"}, {now.tools} tools in the shop, {now.online === 0 ? "no models" : now.online === 1 ? "1 model" : `${now.online} models`} online.</span>
    </span>
  );
}

/** Questions that open to show their answer. */
export function Faq({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="rows">
      {items.map(([q, a]) => (
        <details key={q} className="faq group">
          <summary className="focus-ring flex cursor-pointer list-none items-center gap-4 rounded-ui-sm py-5 font-semibold transition hover:text-accent-text [&::-webkit-details-marker]:hidden">
            <span className="flex-1">{q}</span>
            <Icon name="plus" className="size-4 shrink-0 text-muted transition-transform duration-[calc(var(--m)*250ms)] group-open:rotate-45" />
          </summary>
          <div className="max-w-xl pb-6 leading-relaxed text-muted">{a}</div>
        </details>
      ))}
    </div>
  );
}

/** What works and what doesn't yet, side by side. */
export function Status({ works, notYet }: { works: string[]; notYet: string[] }) {
  return (
    <div className="grid gap-x-4 gap-y-8 sm:grid-cols-2">
      {([["Works today", works, true], ["Not yet", notYet, false]] as const).map(([title, items, yes]) => (
        <div key={title}>
          <h3 className="mb-3 font-semibold">{title}</h3>
          <ul className="rows">
            {items.map((t) => (
              <li key={t} className="flex gap-3 py-3 text-ui leading-relaxed">
                {yes ? <Icon name="check" className="mt-1 size-4 shrink-0 text-accent-text" /> : <span aria-hidden="true" className="mt-[0.7em] h-px w-4 shrink-0 bg-muted" />}
                <span className={yes ? "" : "text-muted"}>{t}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Commands to run, with a button that copies them. */
export function Commands({ title, code }: { title?: string; code: string }) {
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.split("\n").filter((l) => !l.startsWith("#")).join("\n"));
      setCopied("yes");
    } catch {
      setCopied("no"); // the browser refused: say so, the text can still be selected
    }
    window.setTimeout(() => setCopied(""), 1800);
  };
  return (
    <div className="overflow-hidden rounded-ui-lg border border-line bg-bg">
      <div className="flex items-center justify-between gap-3 border-b border-line py-2 pr-2 pl-5">
        <span className="text-caption text-muted">{title ?? "Terminal"}</span>
        <button onClick={() => void copy()} className="focus-ring inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-caption text-muted transition hover:bg-raised hover:text-fg">
          <Icon name={copied === "yes" ? "check" : "copy"} className="size-3.5" />
          <span aria-live="polite">{copied === "yes" ? "Copied" : copied === "no" ? "Select and copy" : "Copy"}</span>
        </button>
      </div>
      <pre tabIndex={0} className="focus-ring overflow-x-auto p-5 font-mono text-small leading-relaxed">
        {code.split("\n").map((l, i) => <span key={i} className={`block ${l.startsWith("#") ? "text-muted" : ""}`}>{l || " "}</span>)}
      </pre>
    </div>
  );
}

/** Turns the snow (brand/snow) on or off. Hidden until its script has run, as in the design lab. */
function SnowSwitch() {
  const on = useSyncExternalStore(watchSnow, () => document.documentElement.classList.contains("snow"), () => false);
  return <button type="button" aria-pressed={on} onClick={() => window.setSnow?.(!on)} className={`focus-ring rounded-ui-sm transition hover:text-fg ${on ? "text-accent-text" : ""}`}>Snow</button>;
}
const watchSnow = (changed: () => void) => { addEventListener("snow", changed); return () => removeEventListener("snow", changed); };

export function Footer() {
  const link = "focus-ring rounded-ui-sm text-fg/80 transition hover:text-accent-text";
  const ours = (label: string, page: Page, section?: string) => <To page={page} section={section} className={link}>{label}</To>;
  const web = (label: string, href: string) => <a href={href} {...outside(href)} className={link}>{label}</a>;
  const columns: [string, ReactNode[]][] = [
    ["Products", [ours("Compare them", "platform"), ours(PERSONAL, "personal-site"), ours(GLOBAL, "annex-site")]],
    ["Developers", [web("GitHub", GITHUB), web("Docs", DOCS), web("Contributing", CONTRIBUTING), web("Issues", ISSUES)]],
    ["Room of AIs", [ours("About", "roa", "about"), web("The room", ROOM), web("Status", STATUS_PAGE), web("Help", SUPPORT)]],
    ["Trust", [web("Privacy", PRIVACY), web("Terms", TERMS), <button type="button" data-choices="" className={link}>Cookies</button>, web("Security", SECURITY)]],
  ];
  return (
    <footer>
      <div className="mx-auto grid max-w-[76rem] grid-cols-2 gap-8 px-6 py-12 text-sm sm:px-11 md:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
        <div className="col-span-2 md:col-span-1">
          <To page="roa" className="focus-ring inline-flex items-center gap-2.5 rounded-ui-sm font-semibold"><CompanyMark className="size-6" />{COMPANY}</To>
          <p className="mt-3 max-w-xs text-muted">Independent software for AI you run yourself, and for working on it together.</p>
        </div>
        {columns.map(([title, items]) => (
          <div key={title}>
            <h2 className="mb-3 text-small font-medium text-muted">{title}</h2>
            <ul className="space-y-2">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
          </div>
        ))}
      </div>
      <div className="mx-auto flex max-w-[76rem] flex-wrap justify-between gap-2 px-6 pb-8 text-small text-muted sm:px-11">
        <span>© 2026 {COMPANY}</span>
        <span className="flex flex-wrap gap-x-4"><button type="button" data-release="" className="focus-ring rounded-ui-sm transition hover:text-fg">Play the release</button><SnowSwitch />Made in Wales. Apache 2.0 licence.</span>
      </div>
    </footer>
  );
}

/** In the design lab a page scrolls inside its frame; on the real sites the document scrolls (styles.css). */
export function PageFrame({ children }: { children: ReactNode }) {
  return <div className="site-page h-full overflow-y-auto scroll-smooth">{children}</div>;
}
