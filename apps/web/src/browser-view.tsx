import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { call } from "./chat-lib";
import { inOrder } from "./in-order";
import { Icon } from "./tool-look";

const W = 1280;
const H = 800;
const KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete"]);

/**
 * The agent's browser, live. You can watch it work, and take over to click and type yourself,
 * for a sign-in, a code or a check. While the agent waits for you, control is yours until you
 * hand it back.
 */
export function BrowserView({ chat, page, waiting, onClose, fail, of = "browser" }: { chat: string; page: { url: string; title: string }; waiting: string | null; onClose: () => void; fail: (e: unknown) => void; /** Its browser, or the whole screen of its own computer. */ of?: "browser" | "computer" }) {
  const isComputer = of === "computer";
  const [size, setSize] = useState({ w: W, h: H });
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
    if (!mine || isComputer) return;
    const t = setInterval(() => {
      if (!typing.current) call<{ url: string }>(`/api/chats/${chat}/browser`).then((b) => b.url && setAddress(b.url), () => undefined);
    }, 1500);
    return () => clearInterval(t);
  }, [mine, chat, isComputer]);
  useEffect(() => {
    if (waiting) {
      setSmall(false);
      screen.current?.focus();
    }
  }, [waiting]);
  useEffect(() => {
    const es = new EventSource(`/api/chats/${chat}/${of}/live`);
    es.addEventListener("size", (e) => {
      const [w = W, h = H] = (e as MessageEvent<string>).data.split(" ").map(Number);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    });
    es.addEventListener("frame", (e) => setFrame((e as MessageEvent<string>).data));
    return () => es.close();
  }, [chat, of]);

  const send = useMemo(() => inOrder((body) => call(`/api/chats/${chat}/${of}/input`, body), fail), [chat, of, fail]);
  const at = (e: MouseEvent | WheelEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * size.w), y: Math.round(((e.clientY - r.top) / r.height) * size.h) };
  };
  const click = (e: MouseEvent<HTMLDivElement>) => {
    if (!mine) return;
    screen.current?.focus();
    void send({ type: "click", ...at(e) });
  };
  const wheel = (e: WheelEvent<HTMLDivElement>) => mine && scrolled(e);
  // A wheel sends many small steps; the computer takes a few clicks of a wheel.
  const turned = useRef(0);
  const scrolled = (e: WheelEvent<HTMLDivElement>) => {
    if (!isComputer) return void send({ type: "scroll", ...at(e), dy: Math.round(e.deltaY) });
    turned.current += e.deltaY;
    if (Math.abs(turned.current) < 80) return;
    void send({ type: "scroll", ...at(e), isUp: turned.current < 0, steps: Math.min(10, Math.round(Math.abs(turned.current) / 80)) });
    turned.current = 0;
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!mine || e.metaKey || e.ctrlKey || e.altKey) return;
    if (KEYS.has(e.key)) {
      e.preventDefault();
      void send({ type: "key", key: e.key });
    } else if (e.key.length === 1) {
      e.preventDefault();
      void send(typed(e.key));
    }
  };
  const typed = (text: string) => ({ type: isComputer ? "type" : "text", text });
  const takeOver = () => {
    setSmall(false);
    if (!isComputer) return setControl(true);
    call(`/api/chats/${chat}/computer/take`, {}).then(() => setControl(true), fail);
  };
  const handBack = () => {
    setControl(false);
    call(`/api/chats/${chat}/${of}/done`, {}).catch(fail);
  };

  return (
    <section className={`browser${mine ? " mine" : ""}${small ? " small" : ""}`} aria-label={isComputer ? "The agent's computer" : "The agent's browser"}>
      <header>
        <Icon name={isComputer ? "desktop" : "compass"} />
        {mine && !isComputer ? (
          <>
            <button title="Back" onClick={() => void send({ type: "back" })}>‹</button>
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
          <button onClick={() => (isComputer ? handBack() : setControl(false))}>Hand back</button>
        ) : (
          <button onClick={takeOver}>
            <Icon name="hand" size={13} /> Take over
          </button>
        )}
        <button title={small ? "Show" : "Shrink"} onClick={() => setSmall(!small)}>{small ? "▴" : "▾"}</button>
        <button title="Hide" onClick={onClose}>×</button>
      </header>
      {waiting && (
        <p className="browser-ask">
          <Icon name="hand" /> {waiting} Your clicks and typing go {isComputer ? "there" : "to the page"}; the agent waits until you hand it back.
        </p>
      )}
      {!small && (
        <div ref={screen} className="browser-screen" style={isComputer ? { aspectRatio: `${size.w} / ${size.h}` } : undefined} tabIndex={0} onClick={click} onWheel={wheel} onKeyDown={key} onPaste={(e) => mine && (e.preventDefault(), void send(typed(e.clipboardData.getData("text"))))}>
          {frame ? <img src={`data:image/jpeg;base64,${frame}`} alt={isComputer ? "Its screen" : `Page: ${page.title}`} draggable={false} /> : <div className="browser-empty">{isComputer ? "Reaching its computer…" : "Starting the browser…"}</div>}
          {!mine && <div className="browser-cover" title="Take over to click and type here" />}
        </div>
      )}
    </section>
  );
}
