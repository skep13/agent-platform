import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { call } from "./chat-lib";
import { Icon } from "./tool-look";

const W = 1280;
const H = 800;
const KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete"]);

/**
 * The agent's browser, live. You can watch it work, and take over to click and type yourself,
 * for a sign-in, a code or a check. While the agent waits for you, control is yours until you
 * hand it back.
 */
export function BrowserView({ chat, page, waiting, onClose, fail }: { chat: string; page: { url: string; title: string }; waiting: string | null; onClose: () => void; fail: (e: unknown) => void }) {
  const [frame, setFrame] = useState("");
  const [control, setControl] = useState(false);
  const [address, setAddress] = useState(page.url);
  const [small, setSmall] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const mine = control || Boolean(waiting);

  useEffect(() => setAddress(page.url), [page.url]);
  // While you drive, the agent sends no page updates, so follow the address here.
  const typing = useRef(false);
  useEffect(() => {
    if (!mine) return;
    const t = setInterval(() => {
      if (!typing.current) call<{ url: string }>(`/api/chats/${chat}/browser`).then((b) => b.url && setAddress(b.url), () => undefined);
    }, 1500);
    return () => clearInterval(t);
  }, [mine, chat]);
  useEffect(() => {
    if (waiting) {
      setSmall(false);
      screen.current?.focus();
    }
  }, [waiting]);
  useEffect(() => {
    const es = new EventSource(`/api/chats/${chat}/browser/live`);
    es.addEventListener("frame", (e) => setFrame((e as MessageEvent<string>).data));
    return () => es.close();
  }, [chat]);

  const send = (body: Record<string, unknown>) => call(`/api/chats/${chat}/browser/input`, body).catch(fail);
  const at = (e: MouseEvent | WheelEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * W), y: Math.round(((e.clientY - r.top) / r.height) * H) };
  };
  const click = (e: MouseEvent<HTMLDivElement>) => {
    if (!mine) return;
    screen.current?.focus();
    void send({ type: "click", ...at(e) });
  };
  const wheel = (e: WheelEvent<HTMLDivElement>) => mine && void send({ type: "scroll", ...at(e), dy: Math.round(e.deltaY) });
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!mine || e.metaKey || e.ctrlKey || e.altKey) return;
    if (KEYS.has(e.key)) {
      e.preventDefault();
      void send({ type: "key", key: e.key });
    } else if (e.key.length === 1) {
      e.preventDefault();
      void send({ type: "text", text: e.key });
    }
  };
  const handBack = () => {
    setControl(false);
    call(`/api/chats/${chat}/browser/done`, {}).catch(fail);
  };

  return (
    <section className={`browser${mine ? " mine" : ""}${small ? " small" : ""}`} aria-label="The agent's browser">
      <header>
        <Icon name="compass" />
        {mine ? (
          <>
            <button title="Back" onClick={() => void send({ type: "back" })}><Icon name="left" size={13} /></button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send({ type: "navigate", url: address });
              }}
            >
              <input value={address} onChange={(e) => setAddress(e.target.value)} onFocus={() => (typing.current = true)} onBlur={() => (typing.current = false)} aria-label="Address" spellCheck={false} />
            </form>
          </>
        ) : (
          <span className="browser-where" title={page.url}>{page.title || page.url || "Browser"}</span>
        )}
        {waiting ? (
          <button className="primary" onClick={handBack}>Done, hand back</button>
        ) : control ? (
          <button onClick={() => setControl(false)}>Hand back</button>
        ) : (
          <button onClick={() => (setControl(true), setSmall(false))}>
            <Icon name="hand" size={13} /> Take over
          </button>
        )}
        <button title={small ? "Show" : "Shrink"} onClick={() => setSmall(!small)}><Icon name={small ? "grow" : "shrink"} size={13} /></button>
        <button title="Hide" onClick={onClose}><Icon name="close" size={13} /></button>
      </header>
      {waiting && (
        <p className="browser-ask">
          <Icon name="hand" /> {waiting} Your clicks and typing go to the page; the agent waits until you hand it back.
        </p>
      )}
      {!small && (
        <div ref={screen} className="browser-screen" tabIndex={0} onClick={click} onWheel={wheel} onKeyDown={key} onPaste={(e) => mine && (e.preventDefault(), void send({ type: "text", text: e.clipboardData.getData("text") }))}>
          {frame ? <img src={`data:image/jpeg;base64,${frame}`} alt={`Page: ${page.title}`} draggable={false} /> : <div className="browser-empty">Starting the browser…</div>}
          {!mine && <div className="browser-cover" title="Take over to click and type here" />}
        </div>
      )}
    </section>
  );
}
