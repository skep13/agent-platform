import { useEffect, useState } from "react";
import { Unauthorized } from "./api";
import { call } from "./chat-lib";
import { DEFAULT_NAME, Face, learnLook, Mark, PICTURE_TYPES, squared, type Look } from "./look";

type LookView = Look & { defaultName: string };
type Which = "picture" | "logo";
const MAX_NAME = 32;

async function send(which: Which, image: Blob): Promise<LookView> {
  const res = await fetch(`/api/look/${which}`, { method: "PUT", headers: { "content-type": image.type }, body: image });
  if (res.status === 401) throw new Unauthorized();
  const said = (await res.json().catch(() => ({}))) as LookView & { error?: string };
  if (!res.ok) throw new Error(said.error ?? `HTTP ${res.status}`);
  return said;
}

/** Settings, Your agent: a name, a picture and a logo of its own, and the way back to Oriel's. */
export function LookPanel({ fail }: { fail: (e: unknown) => void }) {
  const [look, setLook] = useState<LookView | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  useEffect(() => void call<LookView>("/api/look").then((now) => (setLook(now), setName(now.name)), fail), [fail]);
  if (!look) return null;

  const change = async (work: () => Promise<LookView>, done: string) => {
    setBusy(true);
    setProblem("");
    setSaid("");
    try {
      const now = await work();
      setLook(now);
      if (now.name !== look.name) setName(now.name);
      learnLook(now);
      setSaid(done);
    } catch (e) {
      if (e instanceof Unauthorized) fail(e);
      else setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const choose = (which: Which, title: string, hint: string, shown: React.ReactNode) => (
    <section className="look-row" aria-label={title}>
      {shown}
      <div>
        <b>{title}</b>
        <small>{hint}</small>
        <div className="actions">
          <label className={`chip ${busy ? "off" : ""}`}>
            {look[which] ? "Change" : "Upload"}<span className="sr-only"> {title.toLowerCase()}</span>
            <input
              className="sr-only"
              type="file"
              accept={PICTURE_TYPES}
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // so the same file can be chosen again
                if (file) void change(async () => send(which, await squared(file, which === "picture")), `${title} saved.`);
              }}
            />
          </label>
          {look[which] && <button type="button" disabled={busy} onClick={() => void change(() => call(`/api/look/${which}`, undefined, "DELETE"), `${title} removed.`)}>Remove<span className="sr-only"> {title.toLowerCase()}</span></button>}
        </div>
      </div>
    </section>
  );
  const own = look.name !== look.defaultName || look.picture !== null || look.logo !== null;
  return (
    <div className="you-form">
      <form onSubmit={(e) => (e.preventDefault(), void change(() => call("/api/look", { name }, "PUT"), "Name saved."))}>
        <label>
          <b>Name</b>
          <input className="field" autoComplete="off" maxLength={MAX_NAME} value={name} placeholder={look.defaultName} onChange={(e) => (setName(e.target.value), setSaid(""))} />
        </label>
        <div className="actions">
          <button className="primary" disabled={busy || name.trim() === look.name}>Save name</button>
        </div>
      </form>
      {choose("picture", "Picture", "Beside its messages", <span className="look-shown"><Face /></span>)}
      {choose("logo", "Logo", "In the sidebar and as the app's icon", (
        <span className="look-both">
          <span className="on-dark"><Mark /></span>
          <span className="on-light"><Mark /></span>
        </span>
      ))}
      {problem && <p className="notice" role="alert">{problem}</p>}
      <p className="dim look-said" role="status">{said}</p>
      {own && (
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => confirm(`Go back to the name ${look.defaultName} and Oriel's own logo? Your pictures are deleted.`) && void change(() => call("/api/look", undefined, "DELETE"), "Back to how it came.")}>
            Go back to {look.defaultName === DEFAULT_NAME ? DEFAULT_NAME : "how it came"}
          </button>
        </div>
      )}
    </div>
  );
}
