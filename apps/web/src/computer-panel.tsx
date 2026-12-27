import { useEffect, useState } from "react";
import { call } from "./chat-lib";

interface Setting {
  host: string;
  isOn: boolean;
}
type Seen = { picture: string; width: number; height: number };

/** The agent's own computer: where it is, whether it works, and whether the agent may use it. */
export function ComputerPanel({ name, fail }: { name: string; fail: (e: unknown) => void }) {
  const [now, setNow] = useState<Setting | null>(null);
  const [host, setHost] = useState("");
  const [seen, setSeen] = useState<Seen | null>(null);
  const [problem, setProblem] = useState("");
  const [isLooking, setIsLooking] = useState(false);
  useEffect(() => {
    call<Setting>("/api/computer").then((s) => (setNow(s), setHost(s.host)), fail);
  }, [fail]);
  if (!now) return <p className="dim">Looking…</p>;
  const save = (given: Partial<Setting>) => call<Setting>("/api/computer", given).then((s) => (setNow(s), s));
  const check = async () => {
    setIsLooking(true);
    setProblem("");
    setSeen(null);
    try {
      await save({ host });
      setSeen(await call<Seen>("/api/computer/check", {}));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setIsLooking(false);
    }
  };
  return (
    <>
      <p>
        Give {name} a computer of its own, such as a virtual machine. It sees the screen, clicks and types there, while you watch or take over. Your own computer's screen is never used.
      </p>
      <form className="computer-form" onSubmit={(e) => (e.preventDefault(), void check())}>
        <label>
          <span>Its address, as you would type it after <code>ssh</code></span>
          <input className="field" value={host} onChange={(e) => setHost(e.target.value)} placeholder="agent@192.0.2.10" spellCheck={false} autoCapitalize="off" />
        </label>
        <div className="actions">
          <button className="primary" disabled={!host.trim() || isLooking}>{isLooking ? "Looking…" : "Check"}</button>
        </div>
      </form>
      {problem && <p className="note">{problem}</p>}
      {seen && (
        <figure className="computer-seen">
          <img src={`data:image/jpeg;base64,${seen.picture}`} width={seen.width} height={seen.height} alt="Its screen now" />
          <figcaption className="dim">It works. This is its screen now.</figcaption>
        </figure>
      )}
      <label className="pull-fix">
        <input type="checkbox" checked={now.isOn} disabled={!now.host} onChange={(e) => void save({ isOn: e.target.checked }).catch(fail)} />
        <span>
          <b>{name} may use it</b>
          <small>In your own chats, with a model that can see pictures. In Read only it only looks. Allow asks you once for each message. In Auto it uses it without asking.</small>
        </span>
      </label>
      <p className="dim">
        It needs Linux with a desktop on Xorg and a user signed in, the programs <code>xdotool</code> and <code>imagemagick</code>, and ssh that works without typing a password. Use a machine with nothing on it you would miss: whatever is signed in there, {name} can use. What the screen shows goes to the model you chose.
      </p>
    </>
  );
}
