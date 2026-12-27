import { useEffect, useState, type FormEvent } from "react";
import { api, type GuideEntry } from "./api";
import { Answer } from "./chat-lib";
import { DEFAULT_NAME, useLook } from "./look";
import "./chat.css";

interface Step { title: string; done: boolean; entry: string; href?: string; action?: string }

/** Help: first steps that tick themselves off, the guide, and a way to put a question to your own model. */
export function Help() {
  const [entries, setEntries] = useState<GuideEntry[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const { name } = useLook();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<GuideEntry[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        setEntries((await api.guide()).entries);
        const [info, models, chats, annex] = await Promise.all([
          api.info(),
          api.models(),
          fetch("/api/chats").then((r) => (r.ok ? (r.json() as Promise<{ chats: unknown[] }>) : null)).catch(() => null),
          api.annex().catch(() => null),
        ]);
        setSteps([
          { title: "Get a model online", done: models.models.some((m) => m.online), entry: "oriel-says-no-model-is-online" },
          { title: "Choose a folder to work in", done: info.chat !== false, entry: "how-do-i-let-oriel-work-on-my-files" },
          { title: "Have your first chat", done: !!chats?.chats.length, entry: "what-can-i-type-in-a-chat", href: "#", action: "Start one" },
          { title: "Link Annex, if you use it", done: !!annex?.linked, entry: "how-do-i-link-oriel-to-annex", href: "#annex", action: "Link it" },
        ]);
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, []);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return setFound(null);
    try {
      setFound((await api.guide(q.trim())).entries);
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const chat = () => {
    sessionStorage.setItem("draft", q.trim());
    location.hash = "";
  };
  const topics = [...new Set(entries.map((e) => e.topic))];
  const show = (id: string) => {
    const el = document.getElementById(id) as HTMLDetailsElement | null;
    if (el) (el.open = true), el.scrollIntoView({ block: "start" });
  };

  return (
    <div className="annex help">
      <header><a href="#">Back to chat</a></header>
      <main>
        <h1>Help</h1>
        <form onSubmit={(e) => void ask(e)} role="search">
          <label htmlFor="help-q">What are you trying to do?</label>
          <div className="help-ask">
            <input id="help-q" type="search" value={q} maxLength={300} placeholder="Let it work on my files" onChange={(e) => { setQ(e.target.value); if (!e.target.value.trim()) setFound(null); }} />
            <button className="primary">Find</button>
          </div>
        </form>
        <p className="dim">This looks through the guide. You can also ask {name} in any chat: it reads the same guide, using your own model.{name !== DEFAULT_NAME && ` The guide says ${DEFAULT_NAME} where it means ${name}.`}</p>
        {error && <p role="alert">Can't load help: {error.replace(/\.$/, "")}. <a href="#">Go to chat</a></p>}
        {found && (
          <section aria-live="polite" className="help-found">
            {found.map((e, i) => <Entry key={e.id} entry={e} open={i === 0} />)}
            <p>{found.length ? "Not what you meant?" : "The guide doesn't answer that."} <button onClick={chat}>Ask {name} in a chat</button></p>
          </section>
        )}
        {!found && steps.some((s) => !s.done) && (
          <section className="help-steps">
            <h2>First steps</h2>
            <ol>
              {steps.map((s) => (
                <li key={s.title} className={s.done ? "done" : ""}>
                  <span>{s.title}{s.done && <span className="sr-only"> (done)</span>}</span>
                  {!s.done && <button onClick={() => show(s.entry)}>How</button>}
                  {!s.done && s.href && <a href={s.href}>{s.action}</a>}
                </li>
              ))}
            </ol>
          </section>
        )}
        {topics.map((t) => (
          <section key={t}>
            <h2>{t}</h2>
            {entries.filter((e) => e.topic === t).map((e) => <Entry key={e.id} entry={e} id={e.id} />)}
          </section>
        ))}
      </main>
    </div>
  );
}

function Entry({ entry, id, open }: { entry: GuideEntry; id?: string; open?: boolean }) {
  return (
    <details id={id} open={open}>
      <summary>{entry.title}</summary>
      <Answer text={entry.body} />
    </details>
  );
}
