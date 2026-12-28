import type { Summary } from "./chat-lib";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { call, Diff } from "./chat-lib";
import { lineChanges } from "./line-changes";
import { Icon } from "./tool-look";

interface Props {
  fail: (e: unknown) => void;
}

/** Loads something once and again on demand. */
function useLoaded<T>(path: string, fail: Props["fail"]) {
  const [data, setData] = useState<T | null>(null);
  const load = useCallback(() => call<T>(path).then(setData, fail), [path, fail]);
  useEffect(() => void load(), [load]);
  return [data, load] as const;
}

interface Notes {
  text: string;
  limit: number;
}

/** One list of notes, saved by itself, so saving one never writes over the other. */
function NoteList({ title, hint, placeholder, notes, save }: { title: string; hint: string; placeholder: string; notes: Notes | undefined; save: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState<string | null>(null);
  const value = text ?? notes?.text ?? "";
  const isOver = notes !== undefined && value.length > notes.limit;
  return (
    <section className="note-list">
      <h3>{title}</h3>
      <p className="dim">{hint}</p>
      <textarea className="field tall" value={value} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={title} />
      <div className="actions">
        <button className="primary" disabled={text === null || isOver} onClick={() => void save(value).then(() => setText(null), () => undefined)}>Save</button>
        {notes && <span className={isOver ? "notice" : "dim"}>{value.length.toLocaleString()} of {notes.limit.toLocaleString()} characters</span>}
      </div>
    </section>
  );
}

export function Memory({ fail }: Props) {
  const [saved, load] = useLoaded<Notes & { owner: Notes }>("/api/memory", fail);
  const save = (part: "text" | "owner") => (value: string) =>
    call("/api/memory", { [part]: value }, "PUT").then(load, (e) => {
      fail(e);
      throw e;
    });
  return (
    <>
      <p className="dim">Facts the agent keeps between chats. It adds one when you ask it to remember something, and replaces those that are out of date. Check them now and then, and never put passwords here.</p>
      <NoteList title="About you" hint="Who you are and how you like things." placeholder="- I prefer short answers" notes={saved?.owner} save={save("owner")} />
      <NoteList title="Everything else" hint="Your work, your projects and your machines." placeholder="- The site is built with Vite" notes={saved ?? undefined} save={save("text")} />
    </>
  );
}

export function SecondLook({ fail }: Props) {
  const [data, load] = useLoaded<{ on: boolean }>("/api/second-look", fail);
  const on = data?.on ?? false;
  return (
    <button aria-pressed={on} disabled={data === null} onClick={() => void call("/api/second-look", { on: !on }, "PUT").then(load, fail)}>
      <Icon name="search" size={18} />
      <span><b>Second look at code</b><small>Checks a code change again before it says done. Slower</small></span>
      <em>{on ? "on" : "off"}</em>
    </button>
  );
}

type Access = "read" | "ask" | "full";
const ACCESS: Record<Access, string> = { read: "Read only", ask: "Can edit, asks you before unusual commands", full: "Full: edits and runs anything without asking" };

function AccessChoice({ value, onChange }: { value: Access; onChange: (a: Access) => void }) {
  return (
    <>
      <select className="field" value={value} onChange={(e) => onChange(e.target.value as Access)} aria-label="Access">
        {(Object.keys(ACCESS) as Access[]).map((a) => (
          <option key={a} value={a}>{ACCESS[a]}</option>
        ))}
      </select>
      {value === "full" && <p className="notice">Nothing is checked with you. A file or message that tricks the model could make it delete things or reach other machines on your network.</p>}
    </>
  );
}

const SKILL_TEMPLATE = "---\ndescription: When to use this skill, in one line\n---\n\nSteps the agent should follow.\n";

interface Proposal {
  name: string;
  description: string;
  body: string;
  hash: string;
  why?: string;
  current?: string;
  outdated?: boolean;
}

export function Skills({ fail, use }: Props & { use: (name: string) => void }) {
  const [data, load] = useLoaded<{ skills: { name: string; description: string }[]; pending: Proposal[] }>("/api/skills", fail);
  const [edit, setEdit] = useState<{ name: string; body: string; fresh: boolean } | null>(null);
  const open = (name: string) => call<{ body: string }>(`/api/skills/${name}`).then((s) => setEdit({ name, body: s.body, fresh: false }), fail);
  // The hash says which text was on screen, so nothing else is approved by it.
  const decide = (s: Proposal, approve: boolean) =>
    call(`/api/skills/${s.name}/decision`, { approve, seen: s.hash })
      .catch(fail)
      .then(load);
  const save = () => call(`/api/skills/${encodeURIComponent(edit!.name)}`, { body: edit!.body }, "PUT").then(load).then(() => setEdit(null), fail);

  if (edit)
    return (
      <>
        <input className="field" value={edit.name} disabled={!edit.fresh} placeholder="name-with-dashes" onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-label="Skill name" />
        <textarea className="field tall" value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} aria-label="Instructions" />
        <div className="actions">
          <button className="primary" onClick={save}>Save</button>
          <button onClick={() => setEdit(null)}>Cancel</button>
          {!edit.fresh && (
            <button className="danger" onClick={() => confirm(`Delete the skill ${edit.name}?`) && void call(`/api/skills/${edit.name}`, undefined, "DELETE").then(load).then(() => setEdit(null), fail)}>
              Delete
            </button>
          )}
        </div>
      </>
    );
  return (
    <>
      <p className="dim">Written how-tos the agent loads when a task matches. Uses the same SKILL.md files as other agents.</p>
      <button className="primary" onClick={() => setEdit({ name: "", body: SKILL_TEMPLATE, fresh: true })}>New skill</button>
      {data?.pending.map((s) => (
        <div key={s.name} className="card proposal">
          <b>{s.current === undefined ? "Proposed by the agent" : "The agent suggests a change to your skill"}: {s.name}</b>
          {s.why && <p>Why: {s.why}</p>}
          {s.current === undefined ? <pre>{s.body}</pre> : <Diff patch={lineChanges(s.current, s.body)} />}
          {s.outdated && <p className="notice">Your skill has changed since, so this can't be approved. Reject it, and ask for it again if you still want it.</p>}
          <div className="actions">
            <button className="primary" disabled={s.outdated} onClick={() => void decide(s, true)}>Approve</button>
            <button className="danger" onClick={() => void decide(s, false)}>Reject</button>
          </div>
        </div>
      ))}
      {data?.skills.map((s) => (
        <div key={s.name} className="card">
          <b>{s.name}</b>
          <p className="dim">{s.description}</p>
          <div className="actions">
            <button onClick={() => use(s.name)}>Use</button>
            <button onClick={() => void open(s.name)}>Edit</button>
          </div>
        </div>
      ))}
    </>
  );
}

interface Schedule {
  id: string;
  name: string;
  every: "daily" | "weekly" | "minutes" | "hook";
  hook?: string;
  web?: { search: boolean; sites: string[] };
  time?: string;
  day?: number;
  minutes?: number;
  next: string;
  telegram: boolean;
  access?: Access;
  lastError?: string;
}
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** By its id, or by name: a job made again keeps its earlier results. */
const isRunOf = (r: Summary, s: Schedule) => r.job === s.id || r.title === s.name;
const when = (s: Schedule) => (s.every === "hook" ? "When its webhook is called" : s.every === "minutes" ? `Every ${s.minutes} minutes` : s.every === "daily" ? `Daily at ${s.time}` : `${DAYS[s.day ?? 0]}s at ${s.time}`);

const RUNS_SHOWN = 5;

/** What a job came up with, newest first. */
function Runs({ runs, current, show, remove }: { runs: Summary[]; current?: string; show: (chat: string) => void; remove: (run: Summary) => Promise<void> }) {
  const [all, setAll] = useState(false);
  if (!runs.length) return <p className="dim">No results yet.</p>;
  return (
    <ul className="runs">
      {(all ? runs : runs.slice(0, RUNS_SHOWN)).map((r) => (
        <li key={r.id} className={r.id === current ? "tc-on" : ""}>
          <button onClick={() => show(r.id)}>
            {r.status === "idle" ? <Icon name="file" size={14} /> : <span className="tool-dot tc-live" title="Working" />}
            {new Date(r.created).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
          </button>
          <button onClick={() => void remove(r)} aria-label="Delete this result"><Icon name="close" size={13} /></button>
        </li>
      ))}
      {runs.length > RUNS_SHOWN && <li><button onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${runs.length}`}</button></li>}
    </ul>
  );
}

export function Schedules({ fail, show, runs, current, remove }: Props & { show: (chat: string) => void; runs: Summary[]; current?: string; remove: (run: Summary) => Promise<void> }) {
  const [data, load] = useLoaded<{ schedules: Schedule[] }>("/api/schedules", fail);
  const [form, setForm] = useState({ name: "", prompt: "", every: "daily", time: "09:00", day: 1, minutes: 60, telegram: false, access: "read" as Access, search: false, sites: "" });
  const [started, setStarted] = useState("");
  const others = runs.filter((r) => !data?.schedules.some((s) => isRunOf(r, s)));
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const { search, sites, ...rest } = form;
    const list = sites.split(/[\s,]+/).filter(Boolean);
    call("/api/schedules", { ...rest, ...(search || list.length ? { web: { search, sites: list } } : {}) }).then(load).then(() => set({ name: "", prompt: "" }), fail);
  };
  return (
    <>
      <p className="dim">The agent runs these by itself on the shared folder, with the access you give each one. Before a job that can edit, the folder is backed up. Results stay here, apart from your chats.</p>
      {data?.schedules.map((s) => (
        <div key={s.id} className="card">
          <b>{s.name}</b>
          <p className="dim">{ACCESS[s.access ?? "read"].split(",")[0]!.split(":")[0]} · {when(s)}{s.every !== "hook" && <> · next {new Date(s.next).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</>}</p>
          {s.web && <p className="dim">Web: {[s.web.search && "may search", s.web.sites.length && `reads ${s.web.sites.join(", ")}`].filter(Boolean).join(" · ")}</p>}
          {s.hook && (
            <p className="dim">
              Webhook: send a POST to <code>{`${location.origin}/api/hooks/${s.id}/${s.hook}`}</code>. Its body reaches the job as data. Anyone with this address can start the job.
            </p>
          )}
          {s.lastError && <p className="notice">{s.lastError}</p>}
          <Runs runs={runs.filter((r) => isRunOf(r, s))} current={current} show={show} remove={remove} />
          <div className="actions">
            <button onClick={() => call(`/api/schedules/${s.id}/run`, {}).then(() => setStarted(s.id), fail)}>{started === s.id ? "Started" : "Run now"}</button>
            <button onClick={() => (!s.hook || confirm("Make a new webhook address? The old one stops working.")) && void call(`/api/schedules/${s.id}/hook`, {}).then(load, fail)}>{s.hook ? "New webhook address" : "Add a webhook"}</button>
            <button className="danger" onClick={() => confirm(`Delete "${s.name}"?`) && void call(`/api/schedules/${s.id}`, undefined, "DELETE").then(load, fail)}>Delete</button>
          </div>
        </div>
      ))}
      {data && others.length > 0 && (
        <div className="card">
          <b>From jobs you deleted</b>
          <Runs runs={others} current={current} show={show} remove={remove} />
        </div>
      )}
      <button onClick={() => void load()}>Refresh</button>
      <form className="card" onSubmit={add}>
        <b>New job</b>
        <input className="field" required placeholder="Name" value={form.name} onChange={(e) => set({ name: e.target.value })} aria-label="Name" />
        <textarea className="field" required placeholder="What should it do?" value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} aria-label="What to do" />
        <select className="field" value={form.every} onChange={(e) => set({ every: e.target.value })} aria-label="How often">
          <option value="daily">Every day</option>
          <option value="weekly">Every week</option>
          <option value="minutes">Every few minutes</option>
          <option value="hook">Only when a webhook calls it</option>
        </select>
        {form.every === "weekly" && (
          <select className="field" value={form.day} onChange={(e) => set({ day: Number(e.target.value) })} aria-label="Day">
            {DAYS.map((d, i) => (
              <option key={d} value={i}>{d}</option>
            ))}
          </select>
        )}
        {form.every === "hook" ? null : form.every === "minutes" ? (
          <input className="field" type="number" min={15} max={10080} value={form.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} aria-label="Minutes" />
        ) : (
          <input className="field" type="time" required value={form.time} onChange={(e) => set({ time: e.target.value })} aria-label="Time" />
        )}
        <AccessChoice value={form.access} onChange={(access) => set({ access })} />
        <label>
          <input type="checkbox" checked={form.search} onChange={(e) => set({ search: e.target.checked })} /> May search the web
        </label>
        <input className="field" placeholder="Sites it may read, e.g. bbc.co.uk, *.github.com (* for any public site)" value={form.sites} onChange={(e) => set({ sites: e.target.value })} aria-label="Sites it may read" />
        {form.sites.split(/[\s,]+/).includes("*") && <p className="notice">With *, a page the job reads could steer it to other sites. Home and lab addresses stay blocked.</p>}
        <label>
          <input type="checkbox" checked={form.telegram} onChange={(e) => set({ telegram: e.target.checked })} /> Send the result to me (Discord or Telegram)
        </label>
        <button type="submit" className="primary">Add job</button>
      </form>
    </>
  );
}

interface TelegramStatus {
  configured: boolean;
  bot?: string;
  error?: string;
  allowed: { id: number; name: string }[];
  access: Access;
  waiting: { code: string; name: string }[];
}

export function Messaging({ fail }: Props) {
  const [s, load] = useLoaded<TelegramStatus>("/api/telegram", fail);
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  if (!s) return null;
  return (
    <>
      <p className="dim">Message the agent from Telegram.</p>
      {s.error && <p className="notice">{s.error}</p>}
      {!s.configured ? (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            call("/api/telegram", { token }, "PUT").then(load).then(() => setToken(""), fail);
          }}
        >
          <ol>
            <li>In Telegram, message <b>@BotFather</b> and send <code>/newbot</code>.</li>
            <li>Paste the token it gives you here.</li>
          </ol>
          <input className="field" type="password" required value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bot token" aria-label="Bot token" />
          <button type="submit" className="primary">Connect</button>
        </form>
      ) : (
        <>
          <p>Connected{s.bot ? <> as <b>@{s.bot}</b></> : ""}.</p>
          <div className="card">
            <b>What messages may do</b>
            <AccessChoice value={s.access} onChange={(access) => void call("/api/telegram/access", { access }, "PUT").then(load, fail)} />
          </div>
          {s.allowed.map((a) => (
            <div key={a.id} className="card">
              <b>{a.name}</b>
              <button className="danger" onClick={() => call(`/api/telegram/chats/${a.id}`, undefined, "DELETE").then(load, fail)}>Remove</button>
            </div>
          ))}
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              call("/api/telegram/pair", { code }).then(load).then(() => setCode(""), fail);
            }}
          >
            <b>Pair your phone</b>
            <p className="dim">Send your bot any message. It replies with a code.</p>
            <input className="field" required inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" aria-label="Pairing code" />
            <button type="submit" className="primary">Pair</button>
            {s.waiting.length > 0 && <p className="dim">Waiting: {s.waiting.map((w) => w.name).join(", ")}</p>}
          </form>
          <div className="actions">
            <button onClick={() => void load()}>Refresh</button>
            <button className="danger" onClick={() => confirm("Disconnect Telegram and forget paired phones?") && void call("/api/telegram", { token: "" }, "PUT").then(load, fail)}>Disconnect</button>
          </div>
        </>
      )}
    </>
  );
}

interface StoreCheck {
  status: "pass" | "fail" | "error";
  at: string;
  output: string;
  durationMs: number;
}

interface StoreEntry {
  name: string;
  description: string;
  category: string;
  status: "request" | "published" | "rejected";
  modified: boolean;
  hasCheck: boolean;
  check: StoreCheck | null;
}

const STORE_LABEL = { request: "Request", published: "Published", rejected: "Rejected" } as const;

/** The skills store: repository entries, published one by one with the owner's decision. */
export function SkillsStore({ fail }: Props) {
  const [data, load] = useLoaded<{ entries: StoreEntry[] }>("/api/store?status=all", fail);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState<"active" | "request" | "published" | "rejected">("active");
  const [detail, setDetail] = useState<{ entry: StoreEntry; body: string; check: string | null; hash: string; installed: "no" | "same" | "different" } | null>(null);
  const [busy, setBusy] = useState(false);

  const entries = (data?.entries ?? []).filter((e) => {
    if (status === "active" ? e.status === "rejected" : e.status !== status) return false;
    if (category && e.category !== category) return false;
    return !q || `${e.name} ${e.description} ${e.category}`.toLowerCase().includes(q.toLowerCase());
  });
  const categories = [...new Set((data?.entries ?? []).map((e) => e.category))].sort();

  const show = (name: string) => call<NonNullable<typeof detail>>(`/api/store/${encodeURIComponent(name)}`).then(setDetail, fail);
  const run = (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    action()
      .then(() => load())
      .then(() => after?.(), fail)
      .finally(() => setBusy(false));
  };

  if (detail) {
    const e = detail.entry;
    const url = `/api/store/${encodeURIComponent(e.name)}`;
    return (
      <>
        <button onClick={() => setDetail(null)}><Icon name="left" size={13} /> Back to the store</button>
        <div className="card">
          <b>{e.name}</b>
          <p className="dim">{e.description}</p>
          <div className="store-badges">
            <span className={`store-badge ${e.status}`}>{STORE_LABEL[e.status]}</span>
            {e.modified && <span className="store-badge changed">changed since your last decision</span>}
            <span className="tag">{e.category}</span>
            {e.check && <span className={`store-badge ${e.check.status}`}>check: {e.check.status}</span>}
            {!e.hasCheck && <span className="store-badge">no check</span>}
          </div>
          <pre>{detail.body}</pre>
          {detail.check && (
            <details>
              <summary>check.sh</summary>
              <pre>{detail.check}</pre>
            </details>
          )}
          {e.check && (
            <details>
              <summary>
                Last check: {e.check.status} ({new Date(e.check.at).toLocaleString()})
              </summary>
              <pre>{e.check.output}</pre>
            </details>
          )}
          {e.status === "rejected" && <p className="notice">Rejected. It stays hidden unless it changes, and then it comes back as a request.</p>}
          <div className="actions">
            {e.hasCheck && (
              <button disabled={busy} onClick={() => run(() => call(`${url}/check`, {}), () => void show(e.name))}>
                Run check
              </button>
            )}
            {e.status === "request" && (
              <>
                <button className="primary" disabled={busy} onClick={() => run(() => call(`${url}/decision`, { approve: true, hash: detail.hash }), () => void show(e.name))}>
                  Accept
                </button>
                <button className="danger" disabled={busy} onClick={() => run(() => call(`${url}/decision`, { approve: false, hash: detail.hash }), () => void show(e.name))}>
                  Reject
                </button>
              </>
            )}
            {e.status === "published" && (
              <button className="primary" disabled={busy} onClick={() => {
                const replace = detail.installed === "different";
                if (replace && !window.confirm(`You already have a different skill called "${e.name}". Replace it?`)) return;
                run(() => call(`${url}/install`, { replace }), () => void show(e.name));
              }}>
                {detail.installed === "same" ? "Installed" : "Install as a skill"}
              </button>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="dim">
        Ready-made skills that come with Oriel. Accept one and you can install it. Reject one to hide it. Only you can do this, not the agent.
      </p>
      <input className="field" placeholder="Search the store" value={q} onChange={(ev) => setQ(ev.target.value)} aria-label="Search the store" />
      <div className="store-filters">
        <select value={status} onChange={(ev) => setStatus(ev.target.value as typeof status)} aria-label="Status">
          <option value="active">Waiting and published</option>
          <option value="request">Requests</option>
          <option value="published">Published</option>
          <option value="rejected">Rejected</option>
        </select>
        <select value={category} onChange={(ev) => setCategory(ev.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      {entries.map((e) => (
        <div key={e.name} className="card">
          <b>{e.name}</b>
          <p className="dim">{e.description}</p>
          <div className="store-badges">
            <span className={`store-badge ${e.status}`}>{STORE_LABEL[e.status]}</span>
            {e.modified && <span className="store-badge changed">changed</span>}
            <span className="tag">{e.category}</span>
            {e.check && <span className={`store-badge ${e.check.status}`}>check: {e.check.status}</span>}
          </div>
          <div className="actions">
            <button onClick={() => void show(e.name)}>Open</button>
          </div>
        </div>
      ))}
      {data && !entries.length && <p className="dim">Nothing matches.</p>}
    </>
  );
}

export function DiscordSetup({ fail }: Props) {
  const [s, load] = useLoaded<{ configured: boolean; user?: string; bot?: string; error?: string; access: Access }>("/api/discord", fail);
  const [token, setToken] = useState("");
  const [user, setUser] = useState("");
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const save = (token: string, user: string) => {
    setBusy(true);
    return call("/api/discord", { token, user }, "PUT").then(load).then(() => setToken(""), fail).finally(() => setBusy(false));
  };
  return (
    <>
      <p className="dim">Message the bot to talk to the agent. Jobs that ask first send you a direct message; react with a tick or a cross within 15 minutes. Results can be sent here too.</p>
      {s.error && <p className="notice">{s.error}</p>}
      {s.configured ? (
        <>
          <p>Connected{s.bot ? <> as <b>{s.bot}</b></> : ""}. Only user {s.user} is answered.</p>
          <div className="card">
            <b>What messages may do</b>
            <AccessChoice value={s.access} onChange={(access) => void call("/api/discord/access", { access }, "PUT").then(load, fail)} />
          </div>
          <button className="danger" onClick={() => confirm("Disconnect Discord?") && void save("", "")}>Disconnect</button>
        </>
      ) : (
        <form className="card" onSubmit={(e) => (e.preventDefault(), void save(token, user))}>
          <ol>
            <li>At discord.com/developers, make a New Application, open Bot and copy its token.</li>
            <li>Under OAuth2, make an invite link with the <code>bot</code> scope and add the bot to a server you are in.</li>
            <li>In Discord, turn on Settings, then Advanced, then Developer Mode, right-click your name and Copy User ID.</li>
          </ol>
          <input className="field" type="password" required value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bot token" aria-label="Bot token" />
          <input className="field" required inputMode="numeric" value={user} onChange={(e) => setUser(e.target.value)} placeholder="Your user ID" aria-label="Your user ID" />
          <button type="submit" className="primary" disabled={busy}>{busy ? "Sending a test message…" : "Connect"}</button>
        </form>
      )}
    </>
  );
}
