import { useEffect, useState } from "react";
import { api, type AnnexHandoff, type AnnexRun, type AnnexStatus, type AnnexTool } from "./api";

const MAX_FILE_BYTES = 128 * 1024;

/** The Annex tab: Oriel's link to Annex. Only the files you pick go to the shared sandbox. */
export function GlobalSpace({ name }: { name: string }) {
  const [st, setSt] = useState<AnnexStatus | null>(null);
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<AnnexRun | null>(null);
  const [runId, setRunId] = useState<number | null>(null);

  const [handoffs, setHandoffs] = useState<AnnexHandoff[]>([]);
  const [started, setStarted] = useState<Record<number, string>>({});
  const [tools, setTools] = useState<AnnexTool[]>([]);
  const load = () => api.annex().then((s) => {
    setSt(s);
    if (s.linked && s.reachable) void api.annexHandoffs().then((d) => setHandoffs(d.handoffs), () => setHandoffs([]));
    if (s.linked && s.reachable) void api.annexShop().then((d) => setTools(d.tools), () => setTools([]));
  }, (e: Error) => setErr(e.message));
  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (runId === null) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api.annexRun(runId);
        if (stop) return;
        setRun(r);
        if (r.status === "queued" || r.status === "running") setTimeout(() => void tick(), 2000);
        setErr("");
      } catch (e) {
        if (stop) return;
        setErr(`${(e as Error).message} Still trying.`);
        setTimeout(() => void tick(), 5000); // a dropped connection isn't the end of the run
      }
    };
    void tick();
    return () => { stop = true; };
  }, [runId]);

  const act = async (f: () => Promise<unknown>) => {
    setErr(""); setBusy(true);
    try { await f(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const send = (list: FileList | null) => act(async () => {
    const picked = [...(list ?? [])];
    if (!picked.length) return;
    if (picked.some((f) => f.size > MAX_FILE_BYTES)) throw new Error("each file can be up to 128 KB");
    const files = await Promise.all(picked.map(async (f) => ({ path: f.name, content: await f.text() })));
    setRun(null);
    setRunId((await api.annexSandbox(files, picked.map((f) => f.name).join(", "))).run);
  });

  return (
    <main className="global">
      <div className="hello">
        <h1>Annex</h1>
        <p className="muted">The shared network: compute, a sandbox and tools that members share. {name} only reaches out to it; it never acts on this computer, and your subscriptions are never shared.</p>
        {err && <p role="alert" className="banner">{err}</p>}
        {!st ? <p className="muted">Checking…</p> : !st.linked ? (
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { setSt(await api.annexLink(key)); setKey(""); }); }}>
            <p>Link {name} to your Annex account. In Annex, open <b>My models</b> and choose <b>Get a key for Oriel</b>, then paste it here.</p>
            <p className="muted">Network: {st.hub || "not set"}</p>
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="ar_…" autoComplete="off" aria-label="Key from Annex" />
            <button type="submit" disabled={busy || !key.trim()}>{busy ? "Linking…" : "Link"}</button>
          </form>
        ) : (
          <>
            <p>{st.reachable ? <>Linked as <b>{st.owner}</b> on {st.hub}.</> : <>Linked, but Annex can't be reached: {st.error}</>}</p>
            {st.reachable && !st.emailOk && <p className="muted">Confirm your email in Annex to use the shared sandbox.</p>}
            <h2>In your chats</h2>
            <p className="muted">When you're in a chat, {name} can use these. It shows you what it will send and asks every time. Chats marked local-only never can.</p>
            <ul className="annex-list">
              <li><b>Sandbox</b> <span className="muted">{st.sandbox ? "Up." : "Down right now."} Runs code away from this computer.</span></li>
              <li><b>Desktop</b> <span className="muted">{st.desktop ? "Up." : "Down right now."} Opens a page or program on a real screen and clicks through it. {st.hub && <a href={`${st.hub}/desktop`} target="_blank" rel="noopener noreferrer">Watch it</a>}</span></li>
              {tools.map((t) => <li key={t.name}><b>{t.title}</b> <span className="muted">{t.about}</span></li>)}
            </ul>
            <h2>Fixes for this computer</h2>
            <p className="muted">Projects you marked "for my own computer" come here when they finish. {name} shows you what each will do and asks before every step.</p>
            {handoffs.length === 0 ? <p className="muted">Nothing waiting.</p> : handoffs.map((h) => (
              <div key={h.id} className="annex-run">
                <p><b>{h.title}</b> · {h.files.length} file{h.files.length === 1 ? "" : "s"}{h.status === "taken" ? " · started" : ""}</p>
                <p className="muted">{h.brief}</p>
                {started[h.id] || h.status === "taken" ? (
                  <p>
                    {started[h.id] ? `Running as task ${started[h.id]}.` : "Already started: it's on the Tasks page."} When it's finished, tell Annex how it went:{" "}
                    <button className="ghost" disabled={busy} onClick={() => void act(async () => { await api.annexHandoffReport(h.id, true, "it worked"); await load(); })}>It worked</button>{" "}
                    <button className="ghost" disabled={busy} onClick={() => void act(async () => { await api.annexHandoffReport(h.id, false, "it didn't work"); await load(); })}>It didn't</button>
                  </p>
                ) : (
                  <p>
                    <button disabled={busy} onClick={() => void act(async () => { const r = await api.annexHandoffRun(h.id); setStarted((m) => ({ ...m, [h.id]: r.task })); })}>Review and run with {name}</button>{" "}
                    <button className="ghost" disabled={busy} onClick={() => void act(async () => { await api.annexHandoffDecline(h.id); await load(); })}>Decline</button>
                  </p>
                )}
              </div>
            ))}
            <h2>Shared sandbox</h2>
            <p className="muted">Runs code on Annex's Alpine sandbox: no network, no secrets, wiped after. {st.sandbox ? "It's up." : "It's down right now; runs wait for it."}</p>
            <label className="attach">
              {busy ? "Sending…" : "Pick files to run"}
              <input type="file" multiple hidden disabled={busy || !st.reachable} onChange={(e) => void send(e.target.files)} />
            </label>
            {run && (
              <div className="annex-run">
                <p><b>Run {run.id}:</b> {run.status}{run.exit_code !== null ? ` (exit ${run.exit_code})` : ""}{run.command ? ` · ${run.command}` : ""}{run.note ? ` · ${run.note}` : ""}</p>
                {run.output && <pre>{run.output}</pre>}
              </div>
            )}
            <p><button className="ghost" disabled={busy} onClick={() => void act(async () => { await api.annexUnlink(); await load(); setRun(null); setRunId(null); })}>Unlink</button></p>
          </>
        )}
      </div>
    </main>
  );
}
