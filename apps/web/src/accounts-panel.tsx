import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./chat-lib";

interface Account {
  id: string;
  name: string;
  installed: boolean;
  signedIn: boolean;
  as?: string;
  signIn: string;
  get: string;
  canStart: boolean;
  models: number;
}

const LOOK_AGAIN_MS = 4_000;

const FOR: Record<string, string> = { claude: "Answers in Chat and Code", chatgpt: "Answers in Chat and Code", github: "Pushes, pull requests and merges in Code" };

/** Claude, ChatGPT and GitHub: whether each is signed in on this computer. It looks again by itself while it is open. */
export function AccountsPanel({ here, changed, fail }: { here: boolean; changed: () => void; fail: (e: unknown) => void }) {
  const [all, setAll] = useState<Account[] | null>(null);
  const [waiting, setWaiting] = useState("");
  const before = useRef("");
  const load = useCallback(async () => {
    const { accounts } = await call<{ accounts: Account[] }>("/api/accounts");
    setAll(accounts);
    setWaiting((id) => (accounts.some((a) => a.id === id && a.signedIn) ? "" : id));
    const now = accounts.map((a) => `${a.id}:${a.signedIn}:${a.models}`).join();
    if (before.current && before.current !== now) changed();
    before.current = now;
  }, [changed]);
  useEffect(() => {
    load().catch(fail);
    const again = () => document.visibilityState === "visible" && void load().catch(() => undefined);
    const timer = setInterval(again, LOOK_AGAIN_MS);
    addEventListener("focus", again);
    return () => (clearInterval(timer), removeEventListener("focus", again));
  }, [load, fail]);

  const signIn = (id: string) => (setWaiting(id), void call(`/api/accounts/${id}/sign-in`, {}).catch((e) => (setWaiting(""), fail(e))));
  if (!all) return <p className="dim">Looking…</p>;
  return (
    <>
      {all.map((a) => (
        <div key={a.id} className="account">
          <span className={`tool-dot ${a.signedIn ? "ok" : ""}`} />
          <span>
            <b>{a.name}</b>
            <small>{a.signedIn ? [`Connected${a.as ? `, ${a.as}` : ""}`, a.models ? `${a.models} models` : ""].filter(Boolean).join(" · ") : a.installed ? "Not signed in" : "Its program isn't on this computer"}</small>
            <small>{a.signedIn || !a.installed || (a.canStart && here) ? FOR[a.id] : <>Type <code>{a.signIn}</code> in a terminal on the computer it runs on.</>}</small>
          </span>
          {!a.installed ? <a href={a.get} target="_blank" rel="noreferrer">Get it</a> : !a.signedIn && a.canStart && here && <button className="primary" disabled={waiting === a.id} onClick={() => signIn(a.id)}>{waiting === a.id ? "Finish in your browser…" : "Sign in"}</button>}
        </div>
      ))}
      <p className="dim">You sign in with each maker's own program. Your password and sign-in are never read or copied. What you ask a Claude or ChatGPT model goes to that company and counts toward your plan's limits.</p>
    </>
  );
}
