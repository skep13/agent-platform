import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { globalReplies, globalThread, members, projects, type GMsg } from "./data";
import { GLOBAL, PERSONAL } from "./brand";
import { useDesign } from "./theme";
import { Avatar, ExtensionMark, Icon, Kbd, Markdown, StatusDot, TypingDots, stateLabel } from "./parts";
import { Composer, useAutoScroll } from "./Personal";

/** A short note at the bottom of the screen, for actions the preview can only describe. */
const Say = createContext<(text: string) => void>(() => {});

function Sidebar({ open, active, onPick }: { open: boolean; active: string; onPick: (id: string) => void }) {
  const simple = useDesign().detail === "simple";
  const say = useContext(Say);
  const [paused, setPaused] = useState(false);
  return (
    <aside className={`flex shrink-0 flex-col overflow-hidden border-r border-line bg-panel transition-[width,opacity] duration-[calc(var(--m)*360ms)] ease-out-soft ${open ? "w-[16.75rem] opacity-100" : "w-0 opacity-0"}`}>
      <div className="flex w-[16.75rem] flex-1 flex-col gap-[calc(0.75rem*var(--gap))] p-3">
        <div className="flex items-center gap-2.5 px-1.5 pt-1">
          <ExtensionMark className="size-6" />
          <span className="text-body font-semibold tracking-tight">{GLOBAL}</span>
          <span className="ml-auto rounded-full border border-line px-2 py-px text-micro text-muted">Shared</span>
        </div>
        <label className="flex items-center gap-2 rounded-ui border border-line bg-raised px-3 py-2 text-sm text-muted">
          <Icon name="search" />
          <input placeholder="Search projects and people" className="w-full bg-transparent outline-none placeholder:text-muted" />
          <Kbd>⌘K</Kbd>
        </label>

        <nav className="-mx-1 flex-1 overflow-y-auto px-1">
          <h3 className="flex items-center px-2 pb-1 text-micro font-medium tracking-wide text-muted uppercase">
            Projects
            <button title="New project" onClick={() => say("New projects open once Annex launches. This preview has three to try.")} className="ml-auto grid size-5 place-items-center rounded text-muted hover:bg-raised hover:text-fg"><Icon name="plus" className="size-3.5" /></button>
          </h3>
          {projects.map((p, i) => (
            <button
              key={p.id}
              onClick={() => onPick(p.id)}
              className={`focus-ring relative flex w-full items-center gap-2 rounded-ui-sm px-2 py-[calc(0.42rem*var(--gap))] text-left text-ui transition animate-rise ${active === p.id ? "bg-raised text-fg" : "text-fg/80 hover:bg-raised/60"}`}
              style={{ animationDelay: `${i * 50}ms` }}
            >
              {active === p.id && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent animate-fade-in" />}
              <Icon name="hash" className="size-4 text-muted" />
              <span className={p.unread ? "font-medium" : ""}>{p.name}</span>
              {p.unread > 0 && <span className="ml-auto rounded-full bg-accent-strong px-1.5 text-micro font-semibold text-accent-ink animate-pop-in">{p.unread}</span>}
            </button>
          ))}

          {!simple && <h3 className="mt-4 px-2 pb-1 text-micro font-medium tracking-wide text-muted uppercase">People</h3>}
          {!simple && members.filter((m) => m.kind === "person").map((m) => (
            <div key={m.name} className="flex items-center gap-2.5 rounded-ui-sm px-2 py-1.5 text-ui text-fg/80 hover:bg-raised/60">
              <Avatar name={m.name} size="size-6" online={m.online} />
              {m.name}
            </div>
          ))}
        </nav>

        {!simple && <div className="rounded-ui border border-line p-3 text-small">
          <div className="mb-2 flex items-center gap-2">
            <Icon name="cpu" className="size-4 text-accent-text" />
            <span className="font-medium">Your contribution</span>
            <span className="ml-auto text-muted">qwen4</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-raised">
            <div className={`h-full w-[38%] rounded-full transition-[width,background-color] duration-700 ${paused ? "bg-muted/50" : "bg-accent"}`} />
          </div>
          <div className="mt-1.5 flex justify-between text-muted"><span>{paused ? "Paused · nothing shared" : "38% of today's limit"}</span><button onClick={() => setPaused(!paused)} aria-pressed={paused} className="text-accent-text hover:underline">{paused ? "Resume" : "Pause"}</button></div>
        </div>}
      </div>
    </aside>
  );
}

function JobBlock({ job }: { job: NonNullable<GMsg["job"]> }) {
  const say = useContext(Say);
  const [saved, setSaved] = useState(false);
  return (
    <div className="card mt-2.5 max-w-xl rounded-ui border border-line bg-panel p-3.5 text-small animate-pop-in">
      <div className="mb-2 flex items-center gap-2">
        <Icon name="git" className="size-4 text-accent-text" />
        <span className="font-medium">{job.title}</span>
        <span className="font-mono text-caption text-muted">{job.id}</span>
        <span className="ml-auto flex items-center gap-1.5 text-muted"><StatusDot state={job.state} /> {stateLabel[job.state]}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-small">
        <dt className="text-muted">Built by</dt><dd className="font-mono">{job.built}</dd>
        <dt className="text-muted">Reviewed by</dt><dd className="font-mono">{job.reviewed}</dd>
        <dt className="text-muted">Checks</dt><dd>{job.checks}</dd>
      </dl>
      <div className="mt-3 flex gap-2">
        <button onClick={() => { setSaved(true); say(`Saved to ${PERSONAL}: the result is in your own files now.`); }} disabled={saved} className="focus-ring rounded-ui-sm border border-line px-3 py-1.5 transition hover:bg-raised disabled:opacity-60">{saved ? `Saved to ${PERSONAL}` : `Save to ${PERSONAL}`}</button>
        <button onClick={() => say("The result opens beside the thread once Annex launches. The summary above is the real shape of it.")} className="focus-ring rounded-ui-sm px-3 py-1.5 text-muted transition hover:bg-raised hover:text-fg">Open result</button>
      </div>
    </div>
  );
}

function Reactions({ list }: { list: NonNullable<GMsg["reactions"]> }) {
  const [state, setState] = useState(list);
  const add = () => setState((s) => (s.some((r) => r.e === "👍") ? s.map((r) => (r.e === "👍" && !r.mine ? { ...r, mine: true, n: r.n + 1 } : r)) : [...s, { e: "👍", n: 1, mine: true }]));
  return (
    <div className="mt-1.5 flex gap-1.5">
      {state.map((r, i) => (
        <button
          key={r.e}
          onClick={() => setState((s) => s.map((x, j) => (j === i ? { ...x, mine: !x.mine, n: x.n + (x.mine ? -1 : 1) } : x)))}
          className={`focus-ring flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption transition active:scale-90 ${r.mine ? "border-accent/50 bg-accent/12 text-accent-text" : "border-line text-muted hover:border-fg/30"}`}
        >
          <span>{r.e}</span>
          <span key={r.n} className="tabular-nums animate-pop-in">{r.n}</span>
        </button>
      ))}
      <button onClick={add} className="grid size-6 place-items-center rounded-full border border-transparent text-muted opacity-0 transition group-hover:opacity-100 focus:opacity-100 hover:border-line" title="Add reaction">
        <Icon name="smile" className="size-3.5" />
      </button>
    </div>
  );
}

function Message({ m, grouped }: { m: GMsg; grouped: boolean }) {
  const say = useContext(Say);
  const tools: Record<string, [string, string]> = {
    smile: ["React", "Reactions: use the ones under a message, or the smile beside them."],
    thread: ["Reply in thread", "Threads open beside the conversation once Annex launches."],
    pin: ["Pin", "Pinned to the project's details."],
    more: ["More", "Copy link, edit and delete come with the launch."],
  };
  return (
    <div className={`group relative flex gap-3 rounded-ui px-3 transition hover:bg-panel/70 ${grouped ? "py-0.5" : "pt-2.5 pb-1"} animate-msg-in`}>
      <div className="w-8 shrink-0">{!grouped && <Avatar name={m.who} kind={m.kind} />}</div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="mb-0.5 flex items-baseline gap-2">
            <span className={`text-sm font-semibold ${m.kind === "agent" ? "font-mono text-small" : ""}`}>{m.who}</span>
            {m.kind === "agent" && <span className="rounded border border-line px-1 text-micro font-medium tracking-wide text-muted uppercase">Agent</span>}
            <span className="text-caption text-muted">{m.time}</span>
          </div>
        )}
        <div className="text-ui text-fg/95"><Markdown text={m.text} /></div>
        {m.context && (
          <div className="mt-2 inline-flex max-w-full flex-col gap-1 rounded-ui border border-dashed border-line px-3 py-2 text-small">
            <span className="flex items-center gap-1.5 text-muted"><Icon name="lock" className="size-3.5" /> Shared from Alex's machine · these files only</span>
            {m.context.map((f) => (
              <span key={f} className="flex items-center gap-1.5 font-mono text-caption"><Icon name="file" className="size-3.5 text-muted" />{f}</span>
            ))}
          </div>
        )}
        {m.job && <JobBlock job={m.job} />}
        {m.reactions && <Reactions list={m.reactions} />}
        {m.replies && (
          <button onClick={() => say("Threads open beside the conversation once Annex launches.")} className="mt-1.5 flex items-center gap-1.5 text-small text-accent-text hover:underline">
            <Icon name="thread" className="size-3.5" /> {m.replies} replies
          </button>
        )}
      </div>
      <div className="absolute -top-3 right-3 hidden items-center rounded-ui-sm border border-line bg-panel shadow-sm group-hover:flex animate-pop-in">
        {["smile", "thread", "pin", "more"].map((n) => (
          <button key={n} title={tools[n]![0]} aria-label={tools[n]![0]} onClick={() => say(tools[n]![1])} className="grid size-7 place-items-center text-muted hover:text-fg"><Icon name={n} className="size-3.5" stroke={n === "more" ? 3 : 1.75} /></button>
        ))}
      </div>
    </div>
  );
}

const shareable = [
  { f: "packages/core/src/config.ts", size: "4.1 KB" },
  { f: "packages/core/test/config.test.ts", size: "2.3 KB" },
  { f: "packages/core/src/remote.ts", size: "6.8 KB" },
  { f: ".env", size: "secret", blocked: true },
];

function ShareSheet({ onClose, onConfirm }: { onClose: () => void; onConfirm: (files: string[]) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-black/45 backdrop-blur-[2px] animate-fade-in" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="card w-[27.5rem] rounded-ui-lg border border-line bg-panel p-5 animate-pop-in">
        <h2 className="text-base font-semibold">Share context with #annex-core</h2>
        <p className="mt-1 text-small text-muted">Only what you tick leaves your machine. Seven people and agents in this project will see it.</p>
        <div className="mt-4 space-y-1">
          {shareable.map((s) => (
            <label key={s.f} className={`flex items-center gap-2.5 rounded-ui-sm px-2.5 py-2 text-small transition ${s.blocked ? "opacity-50" : "cursor-pointer hover:bg-raised"}`}>
              <input
                type="checkbox"
                disabled={s.blocked}
                checked={picked.includes(s.f)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.f] : p.filter((x) => x !== s.f)))}
                className="size-4 accent-[var(--accent)]"
              />
              <span className="font-mono text-small">{s.f}</span>
              <span className={`ml-auto text-caption ${s.blocked ? "text-danger" : "text-muted"}`}>{s.blocked ? "never shared" : s.size}</span>
            </label>
          ))}
        </div>
        <div className="mt-4 rounded-ui-sm bg-raised px-3 py-2 text-small text-muted">
          {picked.length ? `${picked.length} file${picked.length > 1 ? "s" : ""} will be sent.` : "Nothing selected. Annex starts with no files."}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="focus-ring rounded-ui-sm px-3 py-1.5 text-small text-muted hover:bg-raised hover:text-fg">Cancel</button>
          <button
            disabled={!picked.length}
            onClick={() => onConfirm(picked)}
            className="focus-ring rounded-ui-sm bg-accent-strong px-3 py-1.5 text-small font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-40"
          >
            Share {picked.length || ""}
          </button>
        </div>
      </div>
    </div>
  );
}

function Details({ project }: { project: (typeof projects)[number] }) {
  return (
    <aside aria-label="Project details" className="flex w-[17rem] shrink-0 flex-col gap-5 overflow-y-auto border-l border-line bg-panel p-4 text-small animate-drawer">
      <section>
        <h4 className="mb-2 text-micro font-medium tracking-wide text-muted uppercase">Audience</h4>
        <div className="flex items-center gap-2 rounded-ui-sm border border-line px-3 py-2">
          <Icon name="users" className="size-4 text-accent-text" /> Project members only
        </div>
      </section>
      <section>
        <h4 className="mb-2 text-micro font-medium tracking-wide text-muted uppercase">Members · {project.people + project.agents}</h4>
        <div className="space-y-1">
          {members.map((m, i) => (
            <div key={m.name} className="flex items-center gap-2.5 rounded-ui-sm py-1 animate-rise" style={{ animationDelay: `${i * 40}ms` }}>
              <Avatar name={m.name} kind={m.kind} size="size-7" online={m.online} />
              <div className="min-w-0 leading-tight">
                <div className={`truncate ${m.kind === "agent" ? "font-mono text-caption" : ""}`}>{m.name}</div>
                {m.role && <div className="truncate text-caption text-muted">{m.role}</div>}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h4 className="mb-2 text-micro font-medium tracking-wide text-muted uppercase">Shared queue</h4>
        {[["G-18", "Verify drive-letter fix", "review"], ["G-19", "Docs: Windows setup", "running"], ["G-20", "Eval: tool-call accuracy", "queued"]].map(([id, t, s]) => (
          <div key={id} className="flex items-center gap-2 py-1">
            <StatusDot state={s as "review"} />
            <span className="truncate">{t}</span>
            <span className="ml-auto font-mono text-micro text-muted">{id}</span>
          </div>
        ))}
      </section>
    </aside>
  );
}

export function Global({ switcher, sidebarOpen, toggleSidebar }: { switcher: ReactNode; sidebarOpen: boolean; toggleSidebar: () => void }) {
  const [active, setActive] = useState("core");
  const [thread, setThread] = useState<GMsg[]>(globalThread);
  const [typing, setTyping] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [shared, setShared] = useState<string[]>([]);
  const replyIx = useRef(0);
  const simple = useDesign().detail === "simple";
  const [details, setDetails] = useState(false);
  const [note, setNote] = useState<{ text: string; at: number } | null>(null);
  const noteTimer = useRef(0);
  const say = (text: string) => {
    setNote({ text, at: Date.now() });
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 3200);
  };
  const showDetails = simple ? details : details || window.innerWidth >= 1280;
  const scroller = useAutoScroll(`${thread.length}${typing}`);
  const project = projects.find((p) => p.id === active)!;
  const now = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const send = (t: string) => {
    setThread((th) => [...th, { id: crypto.randomUUID(), who: "Alex", kind: "person", time: now(), text: t, context: shared.length ? shared : undefined }]);
    setShared([]);
    const r = globalReplies[replyIx.current++ % globalReplies.length];
    window.setTimeout(() => setTyping(r.who), 500);
    window.setTimeout(() => {
      setTyping(null);
      setThread((th) => [...th, { id: crypto.randomUUID(), who: r.who, kind: r.kind, time: now(), text: r.text }]);
    }, 2600);
  };

  return (
    <Say.Provider value={say}>
    <div className="flex h-full">
      <Sidebar open={sidebarOpen} active={active} onPick={(id) => { setActive(id); setThread(id === "core" ? globalThread : []); }} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-3">
          <button onClick={toggleSidebar} title="Toggle sidebar (⌘B)" className="focus-ring grid size-8 place-items-center rounded-ui-sm text-muted transition hover:bg-raised hover:text-fg">
            <Icon name="sidebar" />
          </button>
          <div key={project.id} className="min-w-0 animate-fade-in">
            <div className="flex items-center gap-1 text-sm font-medium"><Icon name="hash" className="size-4 text-muted" />{project.name}</div>
            <div className="text-caption text-muted">{GLOBAL} · Shared · {project.people} people, {project.agents} agents</div>
          </div>
          <div className="mx-auto">{switcher}</div>
          <button onClick={() => setDetails(!showDetails)} aria-pressed={showDetails} title="Project details and members" className={`focus-ring flex items-center gap-2 rounded-full py-0.5 pr-2.5 pl-0.5 text-small transition ${showDetails ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"}`}>
            <span className="flex -space-x-2">
              {members.slice(0, 3).map((m) => <span key={m.name} className="rounded-full ring-2 ring-bg"><Avatar name={m.name} size="size-6" /></span>)}
            </span>
            {project.people + project.agents}
          </button>
        </header>
        <div className="flex min-h-0 flex-1">
          <section className="flex min-w-0 flex-1 flex-col">
            <div ref={scroller} className="flex-1 overflow-y-auto">
              <div className="mx-auto max-w-3xl px-4 py-6">
                {thread.length === 0 ? (
                  <div className="py-24 text-center animate-rise">
                    <ExtensionMark className="mx-auto mb-4 size-10" />
                    <h2 className="text-lg font-semibold">#{project.name} is quiet</h2>
                    <p className="mt-1 text-sm text-muted">Start a thread or submit a shared job. Nothing from your machine is shared unless you pick it.</p>
                  </div>
                ) : (
                  <>
                    <div className="my-3 flex items-center gap-3 text-caption text-muted">
                      <span className="h-px flex-1 bg-line" />Today<span className="h-px flex-1 bg-line" />
                    </div>
                    {thread.map((m, i) => <Message key={m.id} m={m} grouped={i > 0 && thread[i - 1].who === m.who} />)}
                  </>
                )}
              </div>
            </div>
            <div className="mx-auto w-full max-w-3xl px-4 pb-5">
              <div className={`flex h-6 items-center gap-2 px-2 text-caption text-muted transition-opacity ${typing ? "opacity-100" : "opacity-0"}`}>
                <TypingDots /> <span><span className="font-medium text-fg/80">{typing}</span> is typing</span>
              </div>
              <Composer
                placeholder={`Message #${project.name}`}
                busy={false}
                onSend={send}
                onAttach={() => setSheet(true)}
                left={
                  <button type="button" onClick={() => setSheet(true)} className={`focus-ring flex items-center gap-1.5 rounded-ui-sm px-2 py-1 text-small transition ${shared.length ? "bg-accent/15 text-accent-text" : "text-muted hover:bg-raised hover:text-fg"}`}>
                    <Icon name="lock" className="size-3.5" />
                    {shared.length ? `${shared.length} file${shared.length > 1 ? "s" : ""} to share` : "Share context: none"}
                  </button>
                }
              />
            </div>
          </section>
          {showDetails && <Details project={project} />}
        </div>
      </main>
      {sheet && <ShareSheet onClose={() => setSheet(false)} onConfirm={(f) => { setShared(f); setSheet(false); }} />}
      {note && (
        <div key={note.at} role="status" className="fixed bottom-6 left-1/2 z-[70] max-w-md -translate-x-1/2 rounded-ui border border-line bg-raised px-4 py-2.5 text-small shadow-lg animate-pop-in">
          {note.text}
        </div>
      )}
    </div>
    </Say.Provider>
  );
}
