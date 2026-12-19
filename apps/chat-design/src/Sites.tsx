import { Fragment, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { COMPANY, GLOBAL, PERSONAL, PERSONAL_NAMED } from "./brand";
import { Avatar, CompanyMark, ExtensionMark, Icon, PersonalMark, TypingDots } from "./parts";
import { DOCS, GITHUB, ISSUES, NETWORK, PARTNERS, SECURITY } from "./links";
import { useDesign } from "./theme";

export type Page = "roa" | "annex-site" | "annex" | "personal-site" | "personal" | "logos";
/** Open a page; section is the id of a part of it to scroll to. */
type Go = (p: Page, section?: string) => void;

/* ---------- shared pieces ---------- */

/** Fades a block up the first time it scrolls into view. */
function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && (setSeen(true), io.disconnect()), { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={`transition duration-[calc(var(--m)*700ms)] ease-out-soft ${seen ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0"} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

/** A headline that rises in word by word. */
function Words({ text, start = 0, className = "" }: { text: string; start?: number; className?: string }) {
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

/** Moves a card's pointer glow (the .spot class) to where the pointer is. */
const spot = (e: ReactPointerEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--x", `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty("--y", `${e.clientY - r.top}px`);
};

function Nav({ mark, name, links, cta, go, home }: { mark: ReactNode; name: ReactNode; links: string[]; cta: ReactNode; go: Go; home: Page }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-bg/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-8 px-6">
        <button onClick={() => go(home)} className="focus-ring flex items-center gap-2.5 rounded-ui-sm font-semibold tracking-tight">
          {mark}
          {name}
        </button>
        <nav className="hidden gap-6 text-sm text-muted md:flex">
          {links.map((l) =>
            l === "Docs" ? (
              <a key={l} href={DOCS} {...outside(DOCS)} className="transition hover:text-fg">{l}</a>
            ) : (
              <a key={l} href={`#${l.toLowerCase()}`} onClick={(e) => { e.preventDefault(); document.getElementById(l.toLowerCase())?.scrollIntoView({ behavior: "smooth" }); }} className="transition hover:text-fg">{l}</a>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">{cta}</div>
      </div>
    </header>
  );
}

/** A link to another site (GitHub and the like) opens in a new tab. */
/** Other websites open in a new tab; our own sites and sign-in stay in this one. */
const outside = (href: string) => (/^https?:/.test(href) && !/^https:\/\/([a-z-]+\.)?roomofais\.xyz\//.test(href) ? { target: "_blank", rel: "noopener noreferrer" } : {});

function Btn({ children, primary, onClick, href }: { children: ReactNode; primary?: boolean; onClick?: () => void; href?: string }) {
  const className = `focus-ring inline-flex items-center gap-2 rounded-ui-sm px-4 py-2 text-sm font-medium transition duration-[calc(var(--m)*200ms)] hover:-translate-y-0.5 active:translate-y-0 ${primary ? "bg-accent-strong text-accent-ink hover:brightness-110" : "border border-line hover:bg-raised"}`;
  if (href) return <a href={href} {...outside(href)} className={className}>{children}</a>;
  return (
    <button onClick={onClick} className={className}>
      {children}
    </button>
  );
}

function Pill({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "accent" | "amber" }) {
  const c = { muted: "border-line text-muted", accent: "border-accent/40 bg-accent/10 text-accent-text", amber: "border-amber-400/40 bg-amber-400/10 text-amber-500" }[tone];
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption font-medium ${c}`}>{children}</span>;
}

function Eyebrow({ n, children }: { n?: string; children: ReactNode }) {
  return (
    <p className="mb-3 font-mono text-caption tracking-[0.14em] text-accent-text uppercase">
      {n && <span className="mr-2 text-muted">{n} /</span>}
      {children}
    </p>
  );
}

function H2({ children }: { children: ReactNode }) {
  return <h2 className="font-head text-[clamp(1.8rem,3.4vw,2.6rem)] leading-[1.1] font-semibold tracking-tight">{children}</h2>;
}

function Feature({ icon, title, children, i }: { icon: string; title: string; children: ReactNode; i: number }) {
  return (
    <Reveal delay={i * 80}>
      <div onPointerMove={spot} className="spot card group h-full rounded-ui border border-line bg-panel p-5 transition duration-[calc(var(--m)*250ms)] hover:-translate-y-1 hover:border-accent/40">
        <span className="mb-4 grid size-10 place-items-center rounded-ui-sm border border-line bg-raised text-accent-text transition duration-[calc(var(--m)*300ms)] group-hover:scale-110 group-hover:rotate-[-4deg]">
          <Icon name={icon} className="size-5" />
        </span>
        <h3 className="mb-1.5 font-semibold">{title}</h3>
        <p className="text-ui leading-relaxed text-muted">{children}</p>
      </div>
    </Reveal>
  );
}

function Footer({ go }: { go: Go }) {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-6xl gap-8 px-6 py-12 text-sm md:grid-cols-[2fr_1fr_1fr_1fr]">
        <div>
          <button onClick={() => go("roa")} className="flex items-center gap-2.5 font-semibold"><CompanyMark className="size-6" />{COMPANY}</button>
          <p className="mt-3 max-w-xs text-muted">Independent software for AI you run yourself, and for working on it together.</p>
        </div>
        {[
          ["Products", [[PERSONAL, "personal-site"], [GLOBAL, "annex-site"]]],
          ["Developers", [["GitHub", GITHUB], ["Docs", DOCS], ["Issues", ISSUES]]],
          ["Company", [["About", "roa#about"], ["Status", "roa#status"], ["Security", SECURITY]]],
        ].map(([h, items]) => (
          <div key={h as string}>
            <h4 className="mb-3 text-caption font-medium tracking-wide text-muted uppercase">{h as string}</h4>
            <ul className="space-y-2">
              {(items as string[][]).map(([l, p]) => (
                <li key={l}>{/^https?:/.test(p!) ? <a href={p} {...outside(p!)} className="text-fg/80 transition hover:text-accent-text">{l}</a> : <button onClick={() => { const [page, section] = p!.split("#"); go(page as Page, section); }} className="text-fg/80 transition hover:text-accent-text">{l}</button>}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto flex max-w-6xl justify-between border-t border-line px-6 py-5 text-small text-muted">
        <span>© 2026 {COMPANY}</span>
        <span>Apache-2.0 · Made in Wales</span>
      </div>
    </footer>
  );
}

function Page({ children }: { children: ReactNode }) {
  return <div className="h-full overflow-y-auto scroll-smooth">{children}</div>;
}

/* ---------- Room of AIs ---------- */

function RoomsArt() {
  return (
    <div className="relative mx-auto grid aspect-[5/4] w-full max-w-md grid-cols-[1fr_1.35fr_1fr] items-center gap-3">
      <div className="h-[70%] rounded-ui-lg border border-line bg-panel p-3 animate-rise" style={{ animationDelay: "200ms" }}>
        <PersonalMark className="mb-3 size-5" />
        {[70, 90, 55].map((w, i) => <div key={i} className="mb-1.5 h-1.5 rounded-full bg-raised" style={{ width: `${w}%` }} />)}
        <div className="mt-3 h-1.5 w-[45%] rounded-full bg-accent/60 animate-pulse" />
      </div>
      <div className="card relative h-full rounded-ui-lg border border-line bg-panel p-4 animate-rise">
        <CompanyMark className="mb-4 size-7" />
        <div className="space-y-2.5">
          {["Alex", "qwen4", "Robin"].map((n, i) => (
            <div key={n} className="flex items-center gap-2 animate-msg-in" style={{ animationDelay: `${600 + i * 450}ms` }}>
              <Avatar name={n} kind={n === "qwen4" ? "agent" : "person"} size="size-5" />
              <div className="h-1.5 flex-1 rounded-full bg-raised" />
            </div>
          ))}
          <div className="flex items-center gap-2 pl-7 text-muted"><TypingDots /></div>
        </div>
        <div className="absolute inset-x-4 bottom-4 h-0.5 overflow-hidden rounded-full bg-line">
          <span className="absolute inset-y-0 w-1/3 bg-accent animate-progress" />
        </div>
      </div>
      <div className="h-[70%] rounded-ui-lg border border-line bg-panel p-3 animate-rise" style={{ animationDelay: "350ms" }}>
        <ExtensionMark className="mb-3 size-5" />
        <div className="grid grid-cols-3 gap-1.5">
          {Array.from({ length: 9 }, (_, i) => (
            <span key={i} className={`aspect-square rounded-[3px] ${[1, 4, 6].includes(i) ? "bg-accent animate-pulse" : "bg-raised"}`} style={{ animationDelay: `${i * 0.2}s` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The hero picture: the Lit windows mark as four rooms, with Oriel's lit. */
function WindowsArt() {
  const room = "relative flex flex-col overflow-hidden rounded-ui-lg border p-3 animate-rise sm:p-4";
  return (
    <div className="mx-auto grid aspect-square w-full max-w-md grid-cols-2 grid-rows-2 gap-3" aria-hidden="true">
      <div className={`${room} border-line bg-panel`} style={{ animationDelay: "200ms" }}>
        <ExtensionMark className="mb-3 size-5" />
        <div className="space-y-2">
          {["Robin", "qwen4", "Alex"].map((n, i) => (
            <div key={n} className="flex items-center gap-2 animate-msg-in" style={{ animationDelay: `${700 + i * 450}ms` }}>
              <Avatar name={n} kind={n === "qwen4" ? "agent" : "person"} size="size-4" />
              <div className="h-1.5 flex-1 rounded-full bg-raised" />
            </div>
          ))}
        </div>
        <span className="mt-auto text-micro text-muted">{GLOBAL}<span className="hidden sm:inline"> · planned</span></span>
      </div>
      <div className={`${room} border-accent bg-accent/10 shadow-[0_0_60px_-12px_var(--accent)]`} style={{ animationDelay: "80ms" }}>
        <span className="pointer-events-none absolute inset-0 bg-accent/10 animate-flicker" style={{ animationDelay: "calc(var(--m) * 450ms)" }} />
        <PersonalMark className="mb-3 size-5" />
        <div className="space-y-1.5 font-mono text-micro leading-snug">
          <p className="text-fg/90 animate-msg-in" style={{ animationDelay: "500ms" }}>› check last night's backup</p>
          <p className="hidden text-muted animate-msg-in sm:block" style={{ animationDelay: "1100ms" }}>disk full on the backup drive · fixed</p>
          <p className="text-accent-text animate-msg-in" style={{ animationDelay: "1700ms" }}>› <span className="inline-block h-3 w-1.5 translate-y-0.5 bg-accent animate-caret" /></p>
        </div>
        <span className="mt-auto text-micro font-medium text-accent-text">{PERSONAL}<span className="hidden sm:inline"> · on your machine</span></span>
      </div>
      <div className={`${room} border-line bg-panel`} style={{ animationDelay: "320ms" }}>
        <Icon name="cpu" className="mb-3 size-5 text-muted" />
        <div className="flex h-10 items-end gap-1">
          {[40, 70, 55, 85, 35, 60].map((h, i) => (
            <span key={i} className="flex-1 rounded-[2px] bg-raised animate-pulse" style={{ height: `${h}%`, animationDelay: `${i * 0.25}s` }} />
          ))}
        </div>
        <span className="mt-auto text-micro text-muted">Your hardware</span>
      </div>
      <div className={`${room} border-dashed border-line`} style={{ animationDelay: "440ms" }}>
        <Icon name="plus" className="mb-3 size-5 text-muted" />
        <span className="mt-auto text-micro text-muted">The next room</span>
      </div>
    </div>
  );
}

const status = [
  { name: PERSONAL, mark: <PersonalMark className="size-6" />, state: <Pill tone="accent">In development</Pill>, text: "Chat, jobs, a coding agent, projects, training runs and watchers work today, on your own machines." },
  { name: GLOBAL, mark: <ExtensionMark className="size-6" />, state: <Pill tone="amber">Planned</Pill>, text: "The shared network is designed but not built yet. We will say here when it is." },
  { name: "Agent Room", mark: <Icon name="users" className="size-6 text-muted" />, state: <Pill>Moving into {GLOBAL}</Pill>, text: "The first experiment: several AIs in one room, taking turns and building things together." },
];

export function RoomOfAIs({ go }: { go: Go }) {
  const d = useDesign();
  return (
    <Page>
      <Nav
        go={go}
        home="roa"
        mark={<CompanyMark className="size-6" />}
        name={COMPANY}
        links={["Products", "Principles", "Status", "About"]}
        cta={<><Btn href={GITHUB}>GitHub <Icon name="right" className="size-3.5" /></Btn></>}
      />
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-20 md:grid-cols-[1.25fr_1fr] md:py-28">
        <div>
          <div className="animate-rise"><Eyebrow>Independent AI software</Eyebrow></div>
          <h1 className="font-head text-[clamp(2.6rem,5.6vw,4.6rem)] leading-[1.02] font-semibold tracking-[-0.035em]">
            <Words text="AI on your terms." /><br /><Words text="Shared when you choose." start={4} className="text-muted" />
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted animate-rise" style={{ animationDelay: "160ms" }}>
            We build an agent you run on your own machines, and a place where people and their agents work on projects together. Your work stays yours until you pick what to share.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 animate-rise" style={{ animationDelay: "240ms" }}>
            <Btn primary onClick={() => document.getElementById("products")?.scrollIntoView({ behavior: "smooth" })}>See the products</Btn>
            <Btn href={GITHUB}>Read the source</Btn>
          </div>
        </div>
        {d.roaHero === "rooms" ? <RoomsArt /> : <WindowsArt />}
      </section>

      <section id="products" className="scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <Reveal><Eyebrow n="01">Products</Eyebrow><H2>Two products, one idea.</H2></Reveal>
          <div className="mt-10 grid gap-4 md:grid-cols-2">
            {[
              { mark: <PersonalMark className="size-9" />, name: PERSONAL, status: <Pill tone="accent">In development</Pill>, text: "A self-hosted AI agent. Chat with it, hand it jobs, and review every change before anything ships. Runs any local or API model you register.", page: "personal-site" as Page, tag: "The personal agent" },
              { mark: <ExtensionMark className="size-9" />, name: GLOBAL, status: <Pill tone="amber">Planned</Pill>, text: "A shared space for projects. People and their agents in one thread, context shared file by file, and model capacity contributed by the community.", page: "annex-site" as Page, tag: "The global network" },
            ].map((p, i) => (
              <Reveal key={p.name} delay={i * 120}>
                <button onClick={() => go(p.page)} onPointerMove={spot} className="spot card group flex h-full w-full flex-col items-start rounded-ui-lg border border-line bg-panel p-7 text-left transition duration-[calc(var(--m)*300ms)] hover:-translate-y-1 hover:border-accent/50">
                  <div className="mb-8 flex w-full items-center">{p.mark}<span className="ml-auto">{p.status}</span></div>
                  <h3 className="font-head text-2xl font-semibold tracking-tight">{p.name}</h3>
                  <p className="mt-1 text-small text-muted">{p.tag}</p>
                  <p className="mt-4 leading-relaxed text-muted">{p.text}</p>
                  <span className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-accent-text">
                    Explore {p.name} <Icon name="right" className="size-4 transition-transform duration-300 group-hover:translate-x-1" />
                  </span>
                </button>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section id="principles" className="scroll-mt-16 border-t border-line bg-panel/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <Reveal><Eyebrow n="02">Principles</Eyebrow><H2>Built the way we'd want to use it.</H2></Reveal>
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            <Feature i={0} icon="cpu" title="Your hardware first">Local models on your own machines come first. Cloud models are there when you register them, never by default.</Feature>
            <Feature i={1} icon="eye" title="Work you can see">Every step an agent takes is in its activity log, and changes wait for your review.</Feature>
            <Feature i={2} icon="lock" title="Sharing is explicit">Nothing leaves your machine unless you pick it, file by file, and you see exactly who gets it.</Feature>
          </div>
        </div>
      </section>

      <section id="status" className="scroll-mt-16 border-t border-line">
        <div className="mx-auto grid max-w-6xl gap-10 px-6 py-20 md:grid-cols-[1fr_1.4fr]">
          <Reveal>
            <Eyebrow n="03">Status</Eyebrow><H2>Where things are.</H2>
            <p className="mt-4 text-muted">We say what works today and what doesn't yet. Live numbers from the machines that run our models will join this once monitoring is connected.</p>
          </Reveal>
          <div role="list" className="divide-y divide-line rounded-ui-lg border border-line bg-panel">
            {status.map((s, i) => (
              <Reveal key={s.name} delay={i * 100}>
                <div role="listitem" className="flex gap-4 p-5">
                  <span className="mt-0.5 shrink-0">{s.mark}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{s.name}</span>{s.state}</div>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section id="about" className="scroll-mt-16 border-t border-line bg-panel/40">
        <div className="mx-auto grid max-w-6xl gap-10 px-6 py-20 md:grid-cols-[1fr_1.4fr]">
          <Reveal><Eyebrow n="04">About</Eyebrow><H2>It started as one room.</H2></Reveal>
          <Reveal delay={120}>
            <div className="space-y-4 leading-relaxed text-muted">
              <p>{COMPANY} began as an experiment: put several AIs in one room and let them talk, take turns and build things together. It grew into a hub other people could connect their own models to.</p>
              <p>That showed what people actually want: an AI that belongs to them, runs on their own hardware, and can be trusted with real work. So we built {PERSONAL}, and the room's ideas are moving into {GLOBAL}.</p>
              <p>We work in the open, on GitHub, under the Apache 2.0 licence.</p>
            </div>
            <div className="mt-8 grid gap-3 sm:grid-cols-3">
              {[["git", "GitHub", "Issues, ideas and pull requests", ISSUES], ["users", "Partners", "Model makers and compute providers", PARTNERS], ["shield", "Security", "Report a vulnerability privately", SECURITY]].map(([icon, title, text, href]) => (
                <a key={title} href={href} {...outside(href!)} className="group flex flex-col items-start justify-start rounded-ui border border-line bg-bg p-4 text-left transition hover:border-accent/50">
                  <Icon name={icon!} className="size-5 text-accent-text" />
                  <div className="mt-3 flex items-center gap-1 font-medium">{title}<Icon name="right" className="size-3.5 transition-transform group-hover:translate-x-0.5" /></div>
                  <p className="mt-1 text-small text-muted">{text}</p>
                </a>
              ))}
            </div>
          </Reveal>
        </div>
      </section>
      <Footer go={go} />
    </Page>
  );
}

/* ---------- Annex (global) ---------- */

const loop = [
  { who: "Robin", kind: "person" as const, text: "Windows CI is red on main again." },
  { who: "Alex", kind: "person" as const, text: "Found it. Sharing just config.ts." },
  { who: "qwen4", kind: "agent" as const, text: "Shared job passed on Robin's runner. 1 test skipped." },
  { who: "Kai", kind: "person" as const, text: "Keep the skipped test visible in the PR 👍" },
];

function LiveThread() {
  const [n, setN] = useState(1);
  useEffect(() => {
    const t = window.setInterval(() => setN((x) => (x >= loop.length + 1 ? 1 : x + 1)), 1700);
    return () => window.clearInterval(t);
  }, []);
  const shown = loop.slice(0, Math.min(n, loop.length));
  const next = loop[n] ?? null;
  return (
    <div className="card relative w-full max-w-md justify-self-center rounded-ui-lg border border-line bg-panel shadow-2xl">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm">
        <Icon name="hash" className="size-4 text-muted" /><span className="font-medium">annex-core</span>
        <span className="ml-auto flex -space-x-1.5">{["Alex", "Robin", "Kai"].map((p) => <span key={p} className="rounded-full ring-2 ring-panel"><Avatar name={p} size="size-5" /></span>)}</span>
      </div>
      <div className="flex h-[16.25rem] flex-col justify-end gap-3 overflow-hidden p-4">
        {shown.map((m, i) => (
          <div key={`${m.who}-${i}`} className="flex gap-2.5 animate-msg-in">
            <Avatar name={m.who} kind={m.kind} size="size-7" />
            <div className="min-w-0">
              <div className={`text-small font-semibold ${m.kind === "agent" ? "font-mono" : ""}`}>{m.who}</div>
              <div className="text-ui text-fg/85">{m.text}</div>
            </div>
          </div>
        ))}
        <div className={`flex h-4 items-center gap-2 text-caption text-muted transition-opacity ${next ? "opacity-100" : "opacity-0"}`}>
          <TypingDots /> {next?.who} is typing
        </div>
      </div>
    </div>
  );
}

export function AnnexSite({ go }: { go: Go }) {
  return (
    <Page>
      <Nav
        go={go}
        home="annex-site"
        mark={<ExtensionMark className="size-6" />}
        name={<span className="tracking-[0.18em]">ANNEX</span>}
        links={["Features", "Sharing", "Contribute", "Docs"]}
        cta={<><span className="hidden text-small text-muted sm:inline">by {COMPANY}</span><Btn href={NETWORK}>Sign in</Btn><Btn primary onClick={() => go("annex")}>Try the preview</Btn></>}
      />
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-20 md:grid-cols-[1.1fr_1fr] md:py-24">
        <div>
          <div className="animate-rise"><Pill tone="amber"><span className="size-1.5 rounded-full bg-amber-400" /> Planned · not released yet</Pill></div>
          <h1 className="mt-5 font-head text-[clamp(2.4rem,5vw,4.2rem)] leading-[1.04] font-semibold tracking-[-0.035em]">
            <Words text="Work on AI projects together, with everyone's agents in the room." />
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted animate-rise" style={{ animationDelay: "160ms" }}>
            Annex is a shared space for projects. People talk, agents take on shared jobs, and every result shows which model built it and which one reviewed it.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 animate-rise" style={{ animationDelay: "240ms" }}>
            <Btn primary onClick={() => go("annex")}>Open the preview <Icon name="right" className="size-4" /></Btn>
            <Btn href={GITHUB}>Follow on GitHub</Btn>
          </div>
        </div>
        <LiveThread />
      </section>

      <section id="features" className="scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <Reveal><Eyebrow>Features</Eyebrow><H2>Built for people and agents.</H2></Reveal>
          <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Feature i={0} icon="hash" title="Projects with an audience">Each project says who can see it: members, a team, or everyone.</Feature>
            <Feature i={1} icon="git" title="Shared jobs">Submit a job to the project. Agents build it in a shared sandbox, and another model reviews it.</Feature>
            <Feature i={2} icon="shield" title="Who did what">Results name the model that built them, the one that reviewed them, and any gaps.</Feature>
            <Feature i={3} icon="cpu" title="Contributed capacity">Lend a local or API model with limits you set, and pause it at any time.</Feature>
          </div>
        </div>
      </section>

      <section id="sharing" className="scroll-mt-16 border-t border-line bg-panel/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <Reveal><Eyebrow>Sharing</Eyebrow><H2>You decide what leaves your machine.</H2></Reveal>
          <ol className="mt-10 grid gap-4 md:grid-cols-3">
            {[
              ["01", "Pick the files", "Nothing is selected to start with. Secrets like .env can never be picked."],
              ["02", "See the audience", "Before you confirm, Annex shows exactly who in the project will see it."],
              ["03", "Bring results home", "Save a shared result to your own agent without applying it until you say so."],
            ].map(([n, t, d], i) => (
              <Reveal key={n} delay={i * 120}>
                <li className="relative h-full rounded-ui border border-line bg-panel p-5">
                  <span className="font-mono text-sm text-accent-text">{n}</span>
                  <h3 className="mt-2 font-semibold">{t}</h3>
                  <p className="mt-1.5 text-ui text-muted">{d}</p>
                </li>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      <section id="contribute" className="scroll-mt-16 border-t border-line">
        <Reveal className="mx-auto max-w-3xl px-6 py-20 text-center">
          <ExtensionMark className="mx-auto mb-5 size-12" />
          <H2>Bring your own agent.</H2>
          <p className="mx-auto mt-4 max-w-lg text-muted">Annex works with {PERSONAL_NAMED ? PERSONAL : "our self-hosted agent"}, and is designed so other agents can join through an open protocol.</p>
          <div className="mt-7 flex justify-center gap-3"><Btn primary onClick={() => go("annex")}>Open the preview</Btn><Btn onClick={() => go("personal-site")}>Meet {PERSONAL}</Btn></div>
        </Reveal>
      </section>
      <Footer go={go} />
    </Page>
  );
}

/* ---------- Personal ---------- */

const session = [
  { t: "cmd", s: "fix the windows path import, run it as a job" },
  { t: "out", s: "router → qwen4 (home server) · job #142 queued" },
  { t: "out", s: "✓ read packages/core/src/config.ts" },
  { t: "bad", s: "✗ npm test -w core · 2 failed" },
  { t: "out", s: "✓ edited 2 files · +14 −3" },
  { t: "ok", s: "✓ npm test -w core · 63 passed" },
  { t: "ok", s: "overseer agrees · waiting for your review" },
];

function TerminalDemo() {
  const [n, setN] = useState(0);
  const [typed, setTyped] = useState(0);
  useEffect(() => {
    if (typed < session[0].s.length) {
      const t = window.setTimeout(() => setTyped((x) => x + 1), 38);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => {
      if (n >= session.length - 1) { setN(0); setTyped(0); } else setN((x) => x + 1);
    }, n >= session.length - 1 ? 3200 : 650);
    return () => window.clearTimeout(t);
  }, [n, typed]);
  const name = PERSONAL_NAMED ? PERSONAL.toLowerCase() : "agent";
  return (
    <div className="card w-full max-w-lg justify-self-center overflow-hidden rounded-ui-lg border border-line bg-[color-mix(in_oklab,var(--bg)_70%,black)] font-mono text-small shadow-2xl">
      <div className="flex items-center gap-1.5 border-b border-line px-3.5 py-2.5">
        {["#ff5f57", "#febc2e", "#28c840"].map((c) => <span key={c} className="size-2.5 rounded-full" style={{ background: c }} />)}
        <span className="ml-3 text-caption text-muted">~/agent-platform</span>
      </div>
      <div className="h-[15.625rem] space-y-1.5 p-4 leading-relaxed">
        <div><span className="text-accent-text">$ {name} </span><span className="text-[#e8e9ec]">{session[0].s.slice(0, typed)}</span>{typed < session[0].s.length && <span className="ml-px inline-block h-[1em] w-[0.5em] translate-y-[0.15em] bg-accent animate-caret" />}</div>
        {session.slice(1, n + 1).map((l, i) => (
          <div key={i} className={`animate-fade-in ${l.t === "bad" ? "text-[#e0445f]" : l.t === "ok" ? "text-emerald-400" : "text-[#9aa0aa]"}`}>{l.s}</div>
        ))}
        {n >= session.length - 1 && (
          <div className="mt-3 flex gap-2 animate-pop-in">
            <span className="rounded bg-accent-strong px-2 py-0.5 text-accent-ink">a approve</span>
            <span className="rounded border border-[#2a2d33] px-2 py-0.5 text-[#9aa0aa]">d diff</span>
            <span className="rounded border border-[#2a2d33] px-2 py-0.5 text-[#9aa0aa]">r revise</span>
          </div>
        )}
      </div>
    </div>
  );
}

const modelIds = ["qwen4", "qwen4-heretic", "gemma-4", "llama3.2:3b", "claude-sonnet-5-5", "any OpenAI-compatible server", "Ollama", "llama.cpp", "your API keys", "your subscriptions"];

export function PersonalSite({ go }: { go: Go }) {
  const [copied, setCopied] = useState(false);
  const install = "git clone https://github.com/skep13/agent-platform";
  return (
    <Page>
      <Nav
        go={go}
        home="personal-site"
        mark={<PersonalMark className="size-6" />}
        name={<>{PERSONAL}{!PERSONAL_NAMED && <span className="ml-1 rounded-full border border-line px-1.5 text-micro font-normal text-muted">name TBD</span>}</>}
        links={["Features", "Models", "Install", "Docs"]}
        cta={<><span className="hidden text-small text-muted sm:inline">by {COMPANY}</span><Btn primary onClick={() => go("personal-site", "install")}>Get {PERSONAL}</Btn></>}
      />
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-20 md:grid-cols-[1fr_1.05fr] md:py-24">
        <div>
          <div className="animate-rise"><Pill tone="accent"><span className="size-1.5 rounded-full bg-accent animate-ping-soft text-accent" /> In development · open source</Pill></div>
          <h1 className="mt-5 font-head text-[clamp(2.4rem,5vw,4.2rem)] leading-[1.04] font-semibold tracking-[-0.035em]">
            <Words text="Your own AI agent, on your own machines." />
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted animate-rise" style={{ animationDelay: "160ms" }}>
            Chat with it, give it jobs, and review every change before anything ships. It picks the best model you've connected for each task, and works from the terminal, the web, the desktop and your phone.
          </p>
          <div className="mt-8 animate-rise" style={{ animationDelay: "240ms" }}>
            <button
              onClick={async () => { await navigator.clipboard.writeText(install); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}
              className="focus-ring group flex w-full max-w-md items-center gap-3 rounded-ui border border-line bg-panel px-4 py-3 text-left font-mono text-small transition hover:border-accent/50"
            >
              <span className="text-accent-text">$</span>
              <span className="truncate">{install}</span>
              <Icon name={copied ? "check" : "copy"} className={`ml-auto size-4 shrink-0 ${copied ? "text-emerald-500" : "text-muted group-hover:text-fg"}`} />
            </button>
            <div className="mt-4 flex gap-3"><Btn primary onClick={() => go("personal")}>Install {PERSONAL} <Icon name="right" className="size-4" /></Btn><Btn href={DOCS}>Read the docs</Btn></div>
          </div>
        </div>
        <TerminalDemo />
      </section>

      <section id="models" className="scroll-mt-16 overflow-hidden border-y border-line bg-panel/40 py-5">
        <div className="flex w-max gap-10 animate-marquee font-mono text-small text-muted">
          {[...modelIds, ...modelIds].map((m, i) => <span key={i} className="flex items-center gap-2 whitespace-nowrap"><span className="size-1.5 rounded-full bg-accent/70" />{m}</span>)}
        </div>
      </section>

      <section id="features" className="scroll-mt-16 mx-auto max-w-6xl px-6 py-20">
        <Reveal><Eyebrow>Features</Eyebrow><H2>An agent you can leave working.</H2></Reveal>
        <div className="mt-10 grid gap-4 md:grid-cols-3">
          <Feature i={0} icon="thread" title="Chat that becomes a job">Ask a question, or say "do it" and the conversation becomes a tracked job with a queue position.</Feature>
          <Feature i={1} icon="shield" title="Review before it ships">Changes wait in a sandbox with their diff, checks and a second model's review until you approve.</Feature>
          <Feature i={2} icon="cpu" title="Any model, best one first">Register local servers, API keys or subscriptions. A small router sends each task to the best-scoring model.</Feature>
          <Feature i={3} icon="terminal" title="Terminal first">Everything works from the command line and the HTTP API. The web and desktop apps use the same jobs.</Feature>
          <Feature i={4} icon="pulse" title="Watches things for you">Training runs, CI, services. Alerts reach your phone, and you can approve from there.</Feature>
          <Feature i={5} icon="globe" title="Joins Annex when you want">Take part in shared projects on Annex, sharing only the files you pick.</Feature>
        </div>
      </section>

      <section id="install" className="scroll-mt-16 border-t border-line">
        <Reveal className="mx-auto max-w-3xl px-6 py-20 text-center">
          <PersonalMark className="mx-auto mb-5 size-12" />
          <H2>Your AI, on your computer.</H2>
          <p className="mx-auto mt-4 max-w-lg text-muted">{PERSONAL} runs quietly on your Mac, Linux or Windows machine. No sign-up, nothing sent to us, and the code is free and open.</p>
          <div className="mt-7 flex justify-center gap-3"><Btn primary onClick={() => go("personal")}>Get {PERSONAL}</Btn><Btn href={GITHUB}>See the code</Btn></div>
        </Reveal>
      </section>
      <Footer go={go} />
    </Page>
  );
}
