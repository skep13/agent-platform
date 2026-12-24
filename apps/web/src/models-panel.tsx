import { useCallback, useEffect, useState, type FormEvent } from "react";
import { call } from "./chat-lib";

type Fail = (e: unknown) => void;
interface Providers {
  connected: { id: string; online: boolean; models: number; error?: string; mine: boolean }[];
  found: { id: string; label: string; how: "running" | "key"; models: number }[];
  services: { id: string; label: string; keys: string }[];
}
interface Shown {
  id: string;
  skills: string[];
  roles: string[];
}

const OWN = "own";

/** The models it can use, and adding more: what is running here in one click, a service with its key, or an address. */
export function ModelsPanel({ models, current, busy, pick, changed, fail }: { models: Shown[]; current: string | null | undefined; busy: boolean; pick: (id: string) => void; changed: () => void; fail: Fail }) {
  const [p, setP] = useState<Providers | null>(null);
  const [adding, setAdding] = useState(false);
  const [what, setWhat] = useState(OWN);
  const [id, setId] = useState("");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [working, setWorking] = useState("");
  const [problem, setProblem] = useState("");
  const load = useCallback(() => call<Providers>("/api/providers").then(setP, fail), [fail]);
  useEffect(() => void load(), [load]);

  const connect = async (body: Record<string, string>, name: string) => {
    setWorking(name);
    setProblem("");
    try {
      await call("/api/providers", body);
      setAdding(false);
      setKey("");
      setId("");
      setAddress("");
      changed();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
    setWorking("");
    await load();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void connect(what === OWN ? { id, baseUrl: address, apiKey: key } : { service: what, apiKey: key }, "form");
  };
  const remove = (name: string) => confirm(`Remove ${name}? Its key is deleted from this computer.`) && void call(`/api/providers/${name}`, undefined, "DELETE").then(() => (changed(), load()), fail);
  if (!p) return null;
  const service = p.services.find((s) => s.id === what);

  return (
    <>
      {p.found.map((f) => (
        <div key={f.id} className="found">
          <span><b>{f.label}</b><small>{f.how === "running" ? `Running on this computer, ${f.models} ${f.models === 1 ? "model" : "models"}` : "Its key is set on this computer"}</small></span>
          <button className="primary" disabled={!!working} onClick={() => void connect({ found: f.id }, f.id)}>{working === f.id ? "Connecting…" : "Connect"}</button>
        </div>
      ))}
      {p.connected.map((c) => (
        <div key={c.id} className="provider">
          <span className={`tool-dot ${c.online ? "ok" : "bad"}`} />
          <b>{c.id}</b>
          <small>{c.online ? `${c.models} ${c.models === 1 ? "model" : "models"}` : (c.error ?? "offline")}</small>
          {c.mine && <button onClick={() => remove(c.id)} aria-label={`Remove ${c.id}`}>Remove</button>}
        </div>
      ))}
      {!p.connected.length && !p.found.length && <p className="dim">No models yet. Start Ollama or LM Studio on this computer and look again, or add one below.</p>}
      {models.length > 0 && (
        <ul>
          {models.map((m) => (
            <li key={m.id}>
              <button className={current === m.id ? "tc-on" : ""} disabled={busy} onClick={() => pick(m.id)}>
                <span>{m.id}</span>
                <small>{m.skills.join(", ") || m.roles.join(", ")}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className="you-form" onSubmit={submit}>
          <label>
            <b>Where is it?</b>
            <select className="field" value={what} onChange={(e) => (setWhat(e.target.value), setProblem(""))}>
              <option value={OWN}>My own server</option>
              {p.services.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          {what === OWN && (
            <>
              <label><b>Its address</b><input className="field" type="url" required value={address} placeholder="http://192.168.1.5:8000/v1" spellCheck={false} onChange={(e) => setAddress(e.target.value)} /></label>
              <label><b>A name for it</b><input className="field" required value={id} placeholder="lab" pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,31}" title="Letters, digits, - and _" onChange={(e) => setId(e.target.value)} /></label>
            </>
          )}
          <label>
            <b>{what === OWN ? "Its key, if it has one" : "Your key"}</b>
            <input className="field" type="password" autoComplete="off" required={what !== OWN} value={key} onChange={(e) => setKey(e.target.value)} />
            {service && <small><a href={service.keys} target="_blank" rel="noreferrer">Get a key from {service.label}</a>. It is kept on this computer. What you ask that model is sent to {service.label}.</small>}
          </label>
          {problem && <p className="notice" role="alert">{problem}</p>}
          <div className="actions">
            <button className="primary" disabled={!!working}>{working ? "Checking…" : "Connect"}</button>
            <button type="button" onClick={() => (setAdding(false), setProblem(""))}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          {problem && <p className="notice" role="alert">{problem}</p>}
          <div className="actions">
            <button className={models.length || p.found.length ? "" : "primary"} onClick={() => setAdding(true)}>Add a model</button>
            <button onClick={() => void call("/api/models/refresh", {}).then(() => (changed(), load()), fail)}>Look again</button>
          </div>
        </>
      )}
    </>
  );
}
