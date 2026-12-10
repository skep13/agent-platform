import { useCallback, useEffect, useState, type FormEvent } from "react";
import { call } from "./chat-lib";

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

export function Memory({ fail }: Props) {
  const [saved, load] = useLoaded<{ text: string }>("/api/memory", fail);
  const [text, setText] = useState<string | null>(null);
  const value = text ?? saved?.text ?? "";
  const save = () => call("/api/memory", { text: value }, "PUT").then(load).then(() => setText(null), fail);
  return (
    <>
      <p className="dim">Facts the agent keeps between chats. It adds to this when you ask it to remember something. Check it now and then, and never put passwords here.</p>
      <textarea className="field tall" value={value} onChange={(e) => setText(e.target.value)} placeholder="- I prefer short answers" aria-label="Memory" />
      <button className="primary" disabled={text === null} onClick={save}>Save</button>
    </>
  );
}

const SKILL_TEMPLATE = "---\ndescription: When to use this skill, in one line\n---\n\nSteps the agent should follow.\n";

export function Skills({ fail, use }: Props & { use: (name: string) => void }) {
  const [data, load] = useLoaded<{ skills: { name: string; description: string }[] }>("/api/skills", fail);
  const [edit, setEdit] = useState<{ name: string; body: string; fresh: boolean } | null>(null);
  const open = (name: string) => call<{ body: string }>(`/api/skills/${name}`).then((s) => setEdit({ name, body: s.body, fresh: false }), fail);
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
  every: "daily" | "weekly" | "minutes";
  time?: string;
  day?: number;
  minutes?: number;
  next: string;
  telegram: boolean;
  lastChat?: string;
  lastError?: string;
}
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const when = (s: Schedule) => (s.every === "minutes" ? `Every ${s.minutes} minutes` : s.every === "daily" ? `Daily at ${s.time}` : `${DAYS[s.day ?? 0]}s at ${s.time}`);

export function Schedules({ fail, show }: Props & { show: (chat: string) => void }) {
  const [data, load] = useLoaded<{ schedules: Schedule[] }>("/api/schedules", fail);
  const [form, setForm] = useState({ name: "", prompt: "", every: "daily", time: "09:00", day: 1, minutes: 60, telegram: false });
  const [started, setStarted] = useState("");
  const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
  const add = (e: FormEvent) => {
    e.preventDefault();
    call("/api/schedules", form).then(load).then(() => set({ name: "", prompt: "" }), fail);
  };
  return (
    <>
      <p className="dim">The agent runs these by itself on the shared folder. They only read: nothing is changed or run. Each result is saved as a chat.</p>
      {data?.schedules.map((s) => (
        <div key={s.id} className="card">
          <b>{s.name}</b>
          <p className="dim">{when(s)} · next {new Date(s.next).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</p>
          {s.lastError && <p className="notice">{s.lastError}</p>}
          <div className="actions">
            <button onClick={() => call(`/api/schedules/${s.id}/run`, {}).then(() => setStarted(s.id), fail)}>{started === s.id ? "Started" : "Run now"}</button>
            {s.lastChat && <button onClick={() => show(s.lastChat!)}>Last result</button>}
            <button className="danger" onClick={() => confirm(`Delete "${s.name}"?`) && void call(`/api/schedules/${s.id}`, undefined, "DELETE").then(load, fail)}>Delete</button>
          </div>
        </div>
      ))}
      <button onClick={() => void load()}>Refresh</button>
      <form className="card" onSubmit={add}>
        <b>New job</b>
        <input className="field" required placeholder="Name" value={form.name} onChange={(e) => set({ name: e.target.value })} aria-label="Name" />
        <textarea className="field" required placeholder="What should it do?" value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} aria-label="What to do" />
        <select className="field" value={form.every} onChange={(e) => set({ every: e.target.value })} aria-label="How often">
          <option value="daily">Every day</option>
          <option value="weekly">Every week</option>
          <option value="minutes">Every few minutes</option>
        </select>
        {form.every === "weekly" && (
          <select className="field" value={form.day} onChange={(e) => set({ day: Number(e.target.value) })} aria-label="Day">
            {DAYS.map((d, i) => (
              <option key={d} value={i}>{d}</option>
            ))}
          </select>
        )}
        {form.every === "minutes" ? (
          <input className="field" type="number" min={15} max={10080} value={form.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} aria-label="Minutes" />
        ) : (
          <input className="field" type="time" required value={form.time} onChange={(e) => set({ time: e.target.value })} aria-label="Time" />
        )}
        <label>
          <input type="checkbox" checked={form.telegram} onChange={(e) => set({ telegram: e.target.checked })} /> Send the result to Telegram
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
  waiting: { code: string; name: string }[];
}

export function Messaging({ fail }: Props) {
  const [s, load] = useLoaded<TelegramStatus>("/api/telegram", fail);
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  if (!s) return null;
  return (
    <>
      <p className="dim">Message the agent from Telegram. Your messages and its answers pass through Telegram's servers. It only reads from there: no edits or commands.</p>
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
