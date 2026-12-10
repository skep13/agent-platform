import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "./api";

interface Summary {
  id: string;
  title: string;
  repo: string;
  branch: string;
  model: string | null;
  mode: "plan" | "build";
  status: "idle" | "running" | "waiting";
}
type Line = { kind: "you" | "agent" | "tool" | "note"; text: string };
type Ask = { id: string; command: string; reason: string };

class Unauthorized extends Error {}

async function call<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  if (res.status === 401) throw new Unauthorized();
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

const folderName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

export function Chat() {
  const [signedOut, setSignedOut] = useState(false);
  const [token, setToken] = useState("");
  const [chats, setChats] = useState<Summary[]>([]);
  const [files, setFiles] = useState<{ name: string; size: number }[]>([]);
  const [folder, setFolder] = useState("");
  const [open, setOpen] = useState<Summary | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [changed, setChanged] = useState<string[]>([]);
  const [patch, setPatch] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const stream = useRef<EventSource | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const fail = useCallback((e: unknown) => {
    if (e instanceof Unauthorized) setSignedOut(true);
    else setError(e instanceof Error ? e.message : String(e));
  }, []);

  const refresh = useCallback(async () => {
    const [c, f] = await Promise.all([call<{ chats: Summary[] }>("/api/chats"), call<{ folder: string; files: { name: string; size: number }[] }>("/api/files")]);
    setChats(c.chats);
    setFiles(f.files);
    setFolder(f.folder);
    setSignedOut(false);
  }, []);

  useEffect(() => {
    refresh().catch(fail);
    return () => stream.current?.close();
  }, [refresh, fail]);
  useEffect(() => {
    // A block, not an expression: newer browsers return a promise here, which React would treat as a cleanup.
    end.current?.scrollIntoView({ block: "end" });
  }, [lines, ask]);

  /** Shows one chat and follows it from where its saved messages end. */
  const show = async (id: string) => {
    stream.current?.close();
    setError("");
    setAsk(null);
    setPatch(null);
    setChanged([]);
    const view = await call<{ chat: Summary; messages: { role: string; text: string }[]; since: number }>(`/api/chats/${id}`);
    setOpen(view.chat);
    setLines(view.messages.map((m) => ({ kind: m.role === "user" ? "you" : m.role === "assistant" ? "agent" : "tool", text: m.text })));
    const es = new EventSource(`/api/chats/${id}/events?since=${view.since}`);
    stream.current = es;
    if (view.chat.branch) call<{ files: string[] }>(`/api/chats/${id}/diff`).then((d) => setChanged(d.files), fail);
    es.addEventListener("chat", (raw) => {
      const e = JSON.parse((raw as MessageEvent<string>).data);
      const add = (line: Line) => setLines((all) => [...all, line]);
      if (e.type === "user") add({ kind: "you", text: e.text });
      else if (e.type === "text")
        setLines((all) => (all.at(-1)?.kind === "agent" ? [...all.slice(0, -1), { kind: "agent", text: all.at(-1)!.text + e.delta }] : [...all, { kind: "agent", text: e.delta }]));
      else if (e.type === "step") add({ kind: "tool", text: `${e.ok ? "" : "failed: "}${e.call}` });
      else if (e.type === "approval") setAsk(e);
      else if (e.type === "approval_answer") setAsk(null);
      else if (e.type === "changes") setChanged(e.files);
      else if (e.type === "error") add({ kind: "note", text: e.message });
      else if (e.type === "done") setLines((all) => (e.summary && all.at(-1)?.kind !== "agent" ? [...all, { kind: "agent", text: e.summary }] : all));
      else if (e.type === "status") setOpen((o) => (o ? { ...o, status: e.status } : o));
      else if (e.type === "mode") setOpen((o) => (o ? { ...o, mode: e.mode } : o));
    });
  };

  const start = async (repo: string | undefined) => {
    const made = await call<Summary>("/api/chats", repo ? { repo } : {});
    await refresh();
    await show(made.id);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    try {
      setError("");
      let id = open?.id;
      if (!id) {
        const made = await call<Summary>("/api/chats", { repo: "shared" });
        id = made.id;
        await show(id);
      }
      await call(`/api/chats/${id}/messages`, { text: message });
      setText("");
      await refresh();
    } catch (err) {
      fail(err);
    }
  };

  const act = (action: string, body: unknown = {}) =>
    call(`/api/chats/${open!.id}/${action}`, body)
      .then(() => setError(""))
      .catch(fail);

  const upload = async (list: FileList) => {
    try {
      setError("");
      for (const file of Array.from(list)) {
        const res = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        if (res.status === 401) throw new Unauthorized();
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not add ${file.name}.`);
      }
      await refresh();
    } catch (e) {
      fail(e);
    }
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  };

  if (signedOut)
    return (
      <form
        className="chat-signin"
        onSubmit={(e) => {
          e.preventDefault();
          api.login(token.trim()).then(refresh).catch(fail);
        }}
      >
        <h1>Sign in to Tether</h1>
        <p className="muted">Paste your owner token.</p>
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
        <button type="submit">Sign in</button>
        {error && <p className="chat-error">{error}</p>}
      </form>
    );

  const busy = open !== null && open.status !== "idle";
  return (
    <div
      className={`chat ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={drop}
    >
      <aside className="chat-side">
        <div className="brand">
          <span className="mark" /> Tether
        </div>
        <button className="chat-primary" onClick={() => start("shared").catch(fail)}>
          New chat about my files
        </button>
        <button onClick={() => start(undefined).catch(fail)}>New coding chat</button>
        <h2>Chats</h2>
        <ul>
          {chats.map((c) => (
            <li key={c.id}>
              <button className={open?.id === c.id ? "on" : ""} onClick={() => show(c.id).catch(fail)}>
                {c.title}
                <small>{folderName(c.repo)}</small>
              </button>
            </li>
          ))}
        </ul>
        <a href="#tasks">Tasks and models</a>
      </aside>

      <main className="chat-main">
        <div className="chat-lines">
          {!lines.length && <p className="muted chat-empty">Drop files anywhere on this page, then ask about them.</p>}
          {lines.map((l, i) =>
            l.kind === "agent" ? (
              <div key={i} className="chat-agent prose">
                <Markdown remarkPlugins={[remarkGfm]}>{l.text}</Markdown>
              </div>
            ) : (
              <div key={i} className={`chat-${l.kind}`}>
                {l.kind === "tool" ? l.text.split("\n")[0]!.slice(0, 160) : l.text}
              </div>
            ),
          )}
          {ask && (
            <div className="chat-ask">
              <p>The agent wants to run:</p>
              <pre>{ask.command}</pre>
              <p className="muted">{ask.reason}</p>
              <button className="chat-primary" onClick={() => act(`approvals/${ask.id}`, { decision: "once" })}>Allow once</button>
              <button onClick={() => act(`approvals/${ask.id}`, { decision: "always" })}>Always allow</button>
              <button onClick={() => act(`approvals/${ask.id}`, { decision: "deny" })}>No</button>
            </div>
          )}
          {changed.length > 0 && open && (
            <div className="chat-ask">
              <p>Changed: {changed.join(", ")}</p>
              <button onClick={() => call<{ patch: string }>(`/api/chats/${open.id}/diff`).then((d) => setPatch(d.patch), fail)}>Show changes</button>
              <button className="chat-primary" disabled={busy} onClick={() => act("apply")}>Apply</button>
              <button disabled={busy} onClick={() => act("undo")}>Undo last</button>
              <button disabled={busy} onClick={() => act("discard")}>Discard</button>
              {patch && <pre className="tool-output">{patch}</pre>}
            </div>
          )}
          {busy && !ask && <p className="muted">Working…</p>}
          <div ref={end} />
        </div>
        {error && <p className="chat-error">{error}</p>}
        <form className="chat-input" onSubmit={send}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask the agent" aria-label="Message" />
          {open && open.branch !== "" && (
            <button type="button" disabled={busy} onClick={() => act("mode", { mode: open.mode === "plan" ? "build" : "plan" })}>
              {open.mode === "plan" ? "Read only" : "Can edit"}
            </button>
          )}
          {busy ? (
            <button type="button" onClick={() => act("stop")}>Stop</button>
          ) : (
            <button type="submit" className="chat-primary">Send</button>
          )}
        </form>
      </main>

      <aside className="chat-files">
        <h2>Shared files</h2>
        <label className="chat-add">
          Add files
          <input type="file" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
        </label>
        <ul>
          {files.map((f) => (
            <li key={f.name}>
              <button onClick={() => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${f.name} `)} title="Mention in your message">{f.name}</button>
            </li>
          ))}
        </ul>
        <p className="muted">The agent can read only what is here. On this Mac: {folder}</p>
      </aside>
    </div>
  );
}
