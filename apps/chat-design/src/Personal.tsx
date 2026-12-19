import { useEffect, useRef, useState, type ReactNode } from "react";
import { chats, diff, jobs, models, personalThread, replies, type Msg, type Step } from "./data";
import { PERSONAL, PERSONAL_NAMED } from "./brand";
import { useDesign } from "./theme";
import { Avatar, Icon, PersonalMark, Kbd, Markdown, StatusDot, stateLabel, type JobState } from "./parts";

export function useAutoScroll(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [dep]);
  return ref;
}

/** Streams a canned reply a few words at a time, like a real model. */
export function useStreamer() {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const stop = () => {
    window.clearInterval(timer.current);
    setText(null);
  };
  const start = (full: string, done: (t: string) => void) => {
    const words = full.split(/(\s+)/);
    let i = 0;
    setText("");
    timer.current = window.setInterval(() => {
      i += 3;
      const next = words.slice(0, i).join("");
      setText(next);
      if (i >= words.length) {
        window.clearInterval(timer.current);
        setText(null);
        done(full);
      }
    }, 45);
  };
  useEffect(() => () => window.clearInterval(timer.current), []);
  return { text, start, stop };
}

function Sidebar({ open, active, onPick, onNew }: { open: boolean; active: string; onPick: (id: string) => void; onNew: () => void }) {
  const simple = useDesign().detail === "simple";
  return (
    <aside
      className={`flex shrink-0 flex-col overflow-hidden border-r border-line bg-panel transition-[width,opacity] duration-[calc(var(--m)*360ms)] ease-out-soft ${open ? "w-[16.75rem] opacity-100" : "w-0 opacity-0"}`}
    >
      <div className="flex w-[16.75rem] flex-1 flex-col gap-[calc(0.75rem*var(--gap))] p-3">
        <div className="flex items-center gap-2.5 px-1.5 pt-1">
          <PersonalMark className="size-6" />
          <span className="text-body font-semibold tracking-tight">{PERSONAL}</span>
          <span className="ml-auto rounded-full border border-line px-2 py-px text-micro text-muted">{PERSONAL_NAMED ? "Self-hosted" : "Name TBD"}</span>
        </div>
        <button onClick={onNew} className="focus-ring group flex items-center gap-2 rounded-ui border border-line bg-raised px-3 py-2 text-sm font-medium transition hover:border-accent/50 active:scale-[0.98]">
          <Icon name="edit" className="size-4 text-accent-text transition group-hover:rotate-[-8deg]" />
          New chat
          <span className="ml-auto"><Kbd>⌘N</Kbd></span>
        </button>
        <label className="flex items-center gap-2 rounded-ui px-3 py-1.5 text-sm text-muted transition hover:bg-raised">
          <Icon name="search" />
          <input placeholder="Search chats" className="w-full bg-transparent outline-none placeholder:text-muted" />
          <Kbd>⌘K</Kbd>
        </label>

        <nav className="-mx-1 flex-1 overflow-y-auto px-1">
          {chats.map((g, gi) => (
            <div key={g.group} className="mb-3 animate-rise" style={{ animationDelay: `${gi * 60}ms` }}>
              <h3 className="px-2 pb-1 text-micro font-medium tracking-wide text-muted uppercase">{g.group}</h3>
              {g.items.map((c) => (
                <button
                  key={c.id}
                  onClick={() => onPick(c.id)}
                  className={`focus-ring group relative flex w-full items-center gap-2 rounded-ui-sm px-2 py-[calc(0.4rem*var(--gap))] text-left text-ui transition ${active === c.id ? "bg-raised text-fg" : "text-fg/80 hover:bg-raised/60 hover:text-fg"}`}
                >
                  {active === c.id && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent animate-fade-in" />}
                  <span className="truncate">{c.title}</span>
                  {"job" in c && c.job && <span className="ml-auto"><StatusDot state={c.job} /></span>}
                </button>
              ))}
            </div>
          ))}
          {!simple && <h3 className="flex items-center px-2 pb-1 text-micro font-medium tracking-wide text-muted uppercase">
            Jobs <span className="ml-auto normal-case tracking-normal">2 active</span>
          </h3>}
          {!simple && jobs.slice(0, 4).map((j) => (
            <div key={j.id} className="flex items-center gap-2 rounded-ui-sm px-2 py-1.5 text-small text-fg/80 hover:bg-raised/60">
              <StatusDot state={j.state} />
              <span className="truncate">{j.title}</span>
              <span className="ml-auto font-mono text-micro text-muted">#{j.id}</span>
            </div>
          ))}
        </nav>

        <div className="flex items-center gap-2.5 rounded-ui border border-line p-2.5">
          <Avatar name="Jacob" size="size-7" />
          <div className="min-w-0 text-small leading-tight">
            <div className="font-medium">Jacob</div>
            <div className="text-muted">4 of 5 models online</div>
          </div>
          <Icon name="more" className="ml-auto size-4 text-muted" stroke={3} />
        </div>
      </div>
    </aside>
  );
}

function Steps({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false);
  const failed = steps.filter((s) => s.state === "failed").length;
  return (
    <div className="mb-3 rounded-ui border border-line bg-panel/60 text-small">
      <button onClick={() => setOpen(!open)} className="focus-ring flex w-full items-center gap-2 rounded-ui px-3 py-2 text-muted hover:text-fg">
        <Icon name="pulse" className="size-4 text-accent-text" />
        <span>Run activity</span>
        <span className="text-muted/70">· {steps.length} steps{failed ? ` · ${failed} retried` : ""} · 48s</span>
        <Icon name="chevron" className={`ml-auto size-4 transition-transform duration-[calc(var(--m)*300ms)] ${open ? "rotate-180" : ""}`} />
      </button>
      <div className={`grid transition-[grid-template-rows] duration-[calc(var(--m)*380ms)] ease-out-soft ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
        <ol className="overflow-hidden">
          {steps.map((s, i) => (
            <li
              key={i}
              className={`relative flex items-center gap-2.5 px-3 py-1.5 ${open ? "animate-rise" : ""}`}
              style={{ animationDelay: `${i * 55}ms` }}
            >
              {i < steps.length - 1 && <span className="absolute top-6 bottom-[-6px] left-[1.3125rem] w-px bg-line" />}
              <span className={`relative z-10 grid size-5 place-items-center rounded-full border bg-panel ${s.state === "failed" ? "border-danger/60 text-danger" : "border-line text-muted"}`}>
                <Icon name={s.icon} className="size-3" />
              </span>
              <span className="font-mono text-caption text-fg/90">{s.label}</span>
              {s.detail && <span className={`ml-auto font-mono text-caption ${s.state === "failed" ? "text-danger" : "text-muted"}`}>{s.detail}</span>}
            </li>
          ))}
          <li className="h-1.5" />
        </ol>
      </div>
    </div>
  );
}

function JobCard({ job, onInspect }: { job: NonNullable<Extract<Msg, { role: "agent" }>["job"]>; onInspect: () => void }) {
  const [state, setState] = useState<JobState>(job.state);
  return (
    <div className="card mt-4 overflow-hidden rounded-ui border border-line bg-panel animate-pop-in">
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="grid size-9 place-items-center rounded-ui-sm bg-raised text-accent-text">
          <Icon name="git" className="size-[1.125rem]" />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            {job.title} <span className="font-mono text-caption font-normal text-muted">#{job.id}</span>
          </div>
          <div className="flex items-center gap-1.5 text-small text-muted">
            <StatusDot state={state} /> {stateLabel[state]} · {job.files} files ·
            <span className="text-emerald-500">+{job.added}</span>
            <span className="text-danger">−{job.removed}</span>
          </div>
        </div>
        <button onClick={onInspect} className="focus-ring ml-auto rounded-ui-sm border border-line px-3 py-1.5 text-small transition hover:bg-raised">
          Inspect patch
        </button>
      </div>
      {state === "review" && (
        <div className="flex items-center gap-2 border-t border-line bg-raised/40 px-4 py-2.5 text-small">
          <Icon name="shield" className="size-4 text-muted" />
          <span className="text-muted">Nothing is pushed until you approve.</span>
          <button onClick={() => setState("running")} className="focus-ring ml-auto rounded-ui-sm px-3 py-1.5 text-muted transition hover:bg-raised hover:text-fg">
            Request changes
          </button>
          <button onClick={() => setState("approved")} className="focus-ring rounded-ui-sm bg-accent-strong px-3 py-1.5 font-medium text-accent-ink transition hover:brightness-110 active:scale-[0.97]">
            Approve
          </button>
        </div>
      )}
      {state === "running" && (
        <div className="relative h-0.5 overflow-hidden bg-line">
          <span className="absolute inset-y-0 w-1/3 bg-accent animate-progress" />
        </div>
      )}
      {state === "approved" && (
        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-small text-emerald-500 animate-fade-in">
          <Icon name="check" className="size-4" /> Approved · opening a pull request on skep13/agent-platform
        </div>
      )}
    </div>
  );
}

function AgentHeader({ model }: { model: string }) {
  return (
    <div className="mb-2 flex items-center gap-2 text-small text-muted">
      <PersonalMark className="size-4" />
      <span className="font-medium text-fg">{PERSONAL_NAMED ? PERSONAL : "Agent"}</span>
      <span className="font-mono text-caption">{model}</span>
    </div>
  );
}

function Message({ m, onInspect }: { m: Msg; onInspect: () => void }) {
  if (m.role === "user") {
    return (
      <div className="msg-user animate-msg-in">
        <Markdown text={m.text} />
      </div>
    );
  }
  return (
    <div className="msg-agent animate-msg-in">
      <AgentHeader model={m.model} />
      {m.steps && <Steps steps={m.steps} />}
      <Markdown text={m.text} />
      {m.job && <JobCard job={m.job} onInspect={onInspect} />}
    </div>
  );
}

function ModelMenu({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const cur = models.find((m) => m.id === value)!;
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} type="button" className="focus-ring flex items-center gap-1.5 rounded-ui-sm px-2 py-1 text-small text-muted transition hover:bg-raised hover:text-fg">
        <span className="size-1.5 rounded-full bg-emerald-500" />
        <span className="font-mono">{cur.name}</span>
        <Icon name="chevron" className="size-3.5" />
      </button>
      {open && (
        <div className="card absolute bottom-full left-0 z-30 mb-2 w-64 origin-bottom-left rounded-ui border border-line bg-panel p-1 animate-pop-in">
          {models.map((m) => (
            <button
              key={m.id}
              disabled={!m.online}
              onClick={() => { onChange(m.id); setOpen(false); }}
              className="focus-ring flex w-full items-center gap-2.5 rounded-ui-sm px-2.5 py-2 text-left text-small transition hover:bg-raised disabled:opacity-45"
            >
              <span className={`size-1.5 rounded-full ${m.online ? "bg-emerald-500" : "bg-danger"}`} />
              <span>
                <span className="block font-mono text-small">{m.name}</span>
                <span className="block text-caption text-muted">{m.note}</span>
              </span>
              {m.id === value && <Icon name="check" className="ml-auto size-4 text-accent-text" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Composer({ placeholder, busy, onSend, onStop, onAttach, left, footer }: { placeholder: string; busy: boolean; onSend: (t: string) => void; onStop?: () => void; onAttach?: () => void; left?: ReactNode; footer?: ReactNode }) {
  const [text, setText] = useState("");
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`; // capped by max-h in rem, so it follows text size
  }, [text]);
  const send = () => {
    if (!text.trim() || busy) return;
    onSend(text.trim());
    setText("");
  };
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); send(); }}
      className="card group rounded-ui-lg border border-line bg-panel p-2 transition duration-[calc(var(--m)*250ms)] focus-within:border-accent/60 focus-within:shadow-[0_0_0_4px_color-mix(in_oklab,var(--accent)_14%,transparent)]"
    >
      <textarea
        ref={ta}
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
        placeholder={placeholder}
        className="block max-h-[13.75rem] w-full resize-none overflow-y-auto bg-transparent px-2.5 pt-1.5 pb-2 text-body leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex items-center gap-1">
        <button type="button" title="Attach files" onClick={onAttach} className="focus-ring grid size-8 place-items-center rounded-ui-sm text-muted transition hover:bg-raised hover:text-fg">
          <Icon name="plus" />
        </button>
        {left}
        <span className="ml-auto" />
        {busy ? (
          <button type="button" onClick={onStop} title="Stop" className="focus-ring grid size-8 place-items-center rounded-full bg-fg text-bg animate-pop-in">
            <Icon name="stop" className="size-3.5" stroke={3} />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!text.trim()}
            title="Send"
            className="focus-ring grid size-8 place-items-center rounded-full bg-accent-strong text-accent-ink transition duration-[calc(var(--m)*200ms)] hover:brightness-110 active:scale-90 disabled:scale-90 disabled:bg-raised disabled:text-muted"
          >
            <Icon name="send" stroke={2.25} />
          </button>
        )}
      </div>
      {footer}
    </form>
  );
}

function ReviewDrawer({ onClose }: { onClose: () => void }) {
  return (
    <aside className="flex w-[min(460px,44vw)] shrink-0 flex-col border-l border-line bg-panel animate-drawer">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="git" className="size-4 text-accent-text" />
        <span className="text-sm font-medium">Job #142 · Review</span>
        <button onClick={onClose} title="Close" className="focus-ring ml-auto grid size-7 place-items-center rounded-ui-sm text-muted hover:bg-raised hover:text-fg">
          <Icon name="x" />
        </button>
      </header>
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-small">
        <section>
          <h4 className="mb-2 text-micro font-medium tracking-wide text-muted uppercase">Checks</h4>
          {[
            ["npm test -w core", "63 passed", true],
            ["tsc --noEmit", "clean", true],
            ["Overseer review", "claude-sonnet-5-5 agrees", true],
            ["Windows runner", "not run yet", false],
          ].map(([n, d, ok], i) => (
            <div key={i} className="flex items-center gap-2 py-1 animate-rise" style={{ animationDelay: `${i * 70}ms` }}>
              <span className={`grid size-4 place-items-center rounded-full ${ok ? "bg-emerald-500/15 text-emerald-500" : "bg-raised text-muted"}`}>
                <Icon name={ok ? "check" : "more"} className="size-3" stroke={ok ? 3 : 4} />
              </span>
              <span className="font-mono text-caption">{n as string}</span>
              <span className="ml-auto text-muted">{d as string}</span>
            </div>
          ))}
        </section>
        <section>
          <h4 className="mb-2 text-micro font-medium tracking-wide text-muted uppercase">packages/core/src/config.ts</h4>
          <pre className="overflow-x-auto rounded-ui border border-line bg-bg py-2 font-mono text-caption leading-6">
            {diff.map((l, i) => (
              <div
                key={i}
                className={`px-3 animate-fade-in ${l.t === "+" ? "bg-emerald-500/10 text-emerald-400" : l.t === "-" ? "bg-danger/10 text-danger" : l.t === "@" ? "text-accent-text" : "text-fg/80"}`}
                style={{ animationDelay: `${120 + i * 35}ms` }}
              >
                <span className="mr-3 inline-block w-2 select-none opacity-60">{l.t === "@" ? "" : l.t}</span>
                {l.s}
              </div>
            ))}
          </pre>
        </section>
      </div>
      <footer className="flex gap-2 border-t border-line p-3">
        <button className="focus-ring flex-1 rounded-ui-sm border border-line py-2 text-small transition hover:bg-raised">Request changes</button>
        <button className="focus-ring flex-1 rounded-ui-sm bg-accent-strong py-2 text-small font-medium text-accent-ink transition hover:brightness-110 active:scale-[0.98]">Approve</button>
      </footer>
    </aside>
  );
}

const suggestions = [
  { icon: "git", title: "Fix a failing test", text: "in agent-platform, as a job" },
  { icon: "search", title: "Research a question", text: "with sources, saved as a doc" },
  { icon: "pulse", title: "Watch something", text: "a service, a run, a repo's CI" },
  { icon: "cpu", title: "Compare two models", text: "on this week's eval suite" },
];

function Empty({ onPick }: { onPick: (t: string) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-6 pb-10">
      <div className="mb-8 flex items-center gap-3 animate-rise">
        <PersonalMark className="size-9" />
        <h1 className="font-head text-title font-semibold tracking-tight">What should we work on?</h1>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        {suggestions.map((s, i) => (
          <button
            key={s.title}
            onClick={() => onPick(`${s.title} ${s.text}`)}
            className="card focus-ring group flex items-start gap-3 rounded-ui border border-line bg-panel p-3.5 text-left transition duration-[calc(var(--m)*200ms)] animate-rise hover:-translate-y-0.5 hover:border-accent/50"
            style={{ animationDelay: `${120 + i * 70}ms` }}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-ui-sm bg-raised text-accent-text transition group-hover:scale-110">
              <Icon name={s.icon} />
            </span>
            <span>
              <span className="block text-sm font-medium">{s.title}</span>
              <span className="block text-small text-muted">{s.text}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function Personal({ switcher, sidebarOpen, toggleSidebar }: { switcher: ReactNode; sidebarOpen: boolean; toggleSidebar: () => void }) {
  const [active, setActive] = useState("c1");
  const [thread, setThread] = useState<Msg[]>(personalThread);
  const [drawer, setDrawer] = useState(false);
  const [model, setModel] = useState("auto");
  const [asJob, setAsJob] = useState(false);
  const [thinking, setThinking] = useState(false);
  const stream = useStreamer();
  const replyIx = useRef(0);
  const scroller = useAutoScroll(`${thread.length}${stream.text?.length ?? ""}${thinking}`);
  const simple = useDesign().detail === "simple";
  const title = chats.flatMap((g) => g.items).find((c) => c.id === active)?.title ?? "New chat";

  const send = (t: string) => {
    setThread((th) => [...th, { id: crypto.randomUUID(), role: "user", text: t }]);
    setThinking(true);
    window.setTimeout(() => {
      setThinking(false);
      const full = replies[replyIx.current++ % replies.length];
      stream.start(full, (done) =>
        setThread((th) => [...th, { id: crypto.randomUUID(), role: "agent", model: model === "auto" ? "qwen4" : models.find((m) => m.id === model)!.name, text: done }]),
      );
    }, 1400);
  };

  return (
    <div className="flex h-full">
      <Sidebar open={sidebarOpen} active={active} onPick={(id) => { setActive(id); setThread(id === "c1" ? personalThread : []); }} onNew={() => { setActive("new"); setThread([]); setDrawer(false); }} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-3">
          <button onClick={toggleSidebar} title="Toggle sidebar (⌘B)" className="focus-ring grid size-8 place-items-center rounded-ui-sm text-muted transition hover:bg-raised hover:text-fg">
            <Icon name="sidebar" />
          </button>
          <div key={title} className="min-w-0 animate-fade-in">
            <div className="truncate text-sm font-medium">{title}</div>
            <div className="text-caption text-muted">{thread.length ? "Workspace: agent-platform" : "No workspace yet"}</div>
          </div>
          <div className="mx-auto">{switcher}</div>
          <button onClick={() => setDrawer(!drawer)} aria-pressed={drawer} className={`focus-ring flex items-center gap-1.5 rounded-ui-sm px-2.5 py-1.5 text-small transition ${drawer ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"}`}>
            <Icon name="pulse" /> Review
          </button>
        </header>
        <div className="flex min-h-0 flex-1">
          <section className="flex min-w-0 flex-1 flex-col">
            {thread.length === 0 && !stream.text && !thinking ? (
              <Empty onPick={send} />
            ) : (
              <div ref={scroller} className="flex-1 overflow-y-auto">
                <div className="mx-auto flex max-w-3xl flex-col gap-[calc(1.6rem*var(--gap))] px-6 py-8">
                  {thread.map((m) => <Message key={m.id} m={m} onInspect={() => setDrawer(true)} />)}
                  {thinking && (
                    <div className="msg-agent animate-msg-in">
                      <AgentHeader model={model === "auto" ? "router → qwen4" : model} />
                      <span className="shimmer-text text-sm">Routing and reading the workspace…</span>
                    </div>
                  )}
                  {stream.text !== null && (
                    <div className="msg-agent animate-msg-in">
                      <AgentHeader model={model === "auto" ? "qwen4" : model} />
                      <Markdown text={stream.text} streaming />
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="mx-auto w-full max-w-3xl px-6 pb-5">
              <Composer
                placeholder="Ask anything, or describe a job…"
                busy={thinking || stream.text !== null}
                onStop={() => { stream.stop(); setThinking(false); }}
                onSend={send}
                left={
                  <>
                    <ModelMenu value={model} onChange={setModel} />
                    {!simple && <button
                      type="button"
                      onClick={() => setAsJob(!asJob)}
                      aria-pressed={asJob}
                      className={`focus-ring flex items-center gap-1.5 rounded-ui-sm px-2 py-1 text-small transition ${asJob ? "bg-accent/15 text-accent-text" : "text-muted hover:bg-raised hover:text-fg"}`}
                    >
                      <Icon name="git" className="size-3.5" /> Run as job
                    </button>}
                  </>
                }
              />
              <p className="mt-2 text-center text-caption text-muted">Runs on your own machines. Nothing leaves them without your approval.</p>
            </div>
          </section>
          {drawer && <ReviewDrawer onClose={() => setDrawer(false)} />}
        </div>
      </main>
    </div>
  );
}
