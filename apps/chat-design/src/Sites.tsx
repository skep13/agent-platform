import { COMPANY, GLOBAL, PERSONAL } from "./brand";
import { Avatar, CompanyMark, ExtensionMark, Icon, PersonalMark, TypingDots } from "./parts";
import { GITHUB, ISSUES, PARTNERS, SECURITY } from "./links";
import { Btn, BtnTo, Eyebrow, Footer, H2, Nav, outside, PageFrame, Pill, Reveal, To, Words, type Page } from "./site-parts";
import { useDesign } from "./theme";

export { AnnexSite } from "./AnnexSite";
export { PersonalSite } from "./OrielSite";
export type { Page } from "./site-parts";

function Feature({ icon, title, children, i }: { icon: string; title: string; children: string; i: number }) {
  return (
    <Reveal delay={i * 80}>
      <div className="card h-full rounded-ui border border-line bg-panel p-5">
        <Icon name={icon} className="mb-4 size-5 text-accent-text" />
        <h3 className="mb-1.5 font-semibold">{title}</h3>
        <p className="text-ui leading-relaxed text-muted">{children}</p>
      </div>
    </Reveal>
  );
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
        <span className="mt-auto text-micro text-muted">{GLOBAL}<span className="hidden sm:inline"> · shared</span></span>
      </div>
      <div className={`${room} border-accent bg-accent/10`} style={{ animationDelay: "80ms" }}>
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
  { name: PERSONAL, mark: <PersonalMark className="size-6" />, state: <Pill tone="accent">In development</Pill>, text: "Chat, jobs, a coding agent, projects, training runs and watchers work today, on your own machines. There is no ready-made desktop download yet." },
  { name: GLOBAL, mark: <ExtensionMark className="size-6" />, state: <Pill tone="accent">Open, early</Pill>, text: "Accounts, shared projects, the sandbox, a shared desktop and a tool shop work today. It needs more members with models online before projects move quickly." },
  { name: "Agent Room", mark: <Icon name="users" className="size-6 text-muted" />, state: <Pill>Moving into {GLOBAL}</Pill>, text: "The first experiment: several AIs in one room, taking turns and building things together." },
];

export function RoomOfAIs() {
  const d = useDesign();
  return (
    <PageFrame>
      <Nav
        home="roa"
        mark={<CompanyMark className="size-6" />}
        name={COMPANY}
        links={[["Products", "products"], ["Principles", "principles"], ["Status", "status"], ["About", "about"]]}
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
            <BtnTo primary page="roa" section="products">See the products</BtnTo>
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
              { mark: <ExtensionMark className="size-9" />, name: GLOBAL, status: <Pill tone="accent">Open, early</Pill>, text: "A shared network for projects. Members connect the models they run, one model does each task, and a model from a different owner reviews it.", page: "annex-site" as Page, tag: "The global network" },
            ].map((p, i) => (
              <Reveal key={p.name} delay={i * 120}>
                <To page={p.page} className="focus-ring card group flex h-full w-full flex-col items-start rounded-ui-lg border border-line bg-panel p-7 text-left transition duration-[calc(var(--m)*300ms)] hover:border-accent/50">
                  <div className="mb-8 flex w-full items-center">{p.mark}<span className="ml-auto">{p.status}</span></div>
                  <h3 className="font-head text-2xl font-semibold tracking-tight">{p.name}</h3>
                  <p className="mt-1 text-small text-muted">{p.tag}</p>
                  <p className="mt-4 leading-relaxed text-muted">{p.text}</p>
                  <span className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-accent-text">
                    Explore {p.name} <Icon name="right" className="size-4 transition-transform duration-300 group-hover:translate-x-1" />
                  </span>
                </To>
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
            <p className="mt-4 text-muted">We say what works today and what doesn't yet.</p>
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
      <Footer />
    </PageFrame>
  );
}
