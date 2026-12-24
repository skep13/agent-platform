import { useCallback, useEffect, useState } from "react";
import { call } from "./chat-lib";

export interface UpdatesView {
  version: string;
  newest: string | null;
  auto: boolean;
  state: "idle" | "checking" | "installing" | "restart";
  checked: string | null;
  problem: string | null;
  manual: string | null;
}

export function updateLine(u: UpdatesView): string {
  if (u.state === "checking") return "Looking for a new version…";
  if (u.state === "installing") return `Installing ${u.newest}. You can keep working; it takes a few minutes.`;
  if (u.state === "restart") return "The new version is ready. It starts once nothing is being worked on, or when you restart Oriel.";
  if (u.newest) return `${u.newest} is out.`;
  return u.checked ? "You have the newest version." : "Not checked yet.";
}

const POLL_MS = 3_000;

export function UpdatesPanel({ fail }: { fail: (e: unknown) => void }) {
  const [u, setU] = useState<UpdatesView | null>(null);
  const load = useCallback(() => call<UpdatesView>("/api/updates").then(setU, fail), [fail]);
  useEffect(() => void load(), [load]);
  const moving = u?.state === "installing" || u?.state === "restart";
  useEffect(() => {
    if (!moving) return;
    // It goes quiet for a moment while it restarts, which is no error.
    const t = setInterval(() => void call<UpdatesView>("/api/updates").then(setU, () => {}), POLL_MS);
    return () => clearInterval(t);
  }, [moving]);
  if (!u) return null;
  return (
    <>
      <p><b>Version {u.version}</b></p>
      {!u.manual && <p role="status">{updateLine(u)}</p>}
      {u.problem && <p className="notice">{u.problem}</p>}
      {u.manual ? <p className="dim">{u.manual}</p> : (
        <label className="switch-row">
          <input type="checkbox" checked={u.auto} onChange={(e) => void call<UpdatesView>("/api/updates", { auto: e.target.checked }, "PUT").then(setU, fail)} />
          <span><b>Update by itself</b><small>Looks on GitHub for a new release every six hours. It tries the new version first, and never restarts in the middle of work.</small></span>
        </label>
      )}
      {!u.manual && <div className="actions">
        {u.newest && <button className="primary" disabled={u.state !== "idle"} onClick={() => void call<UpdatesView>("/api/updates/install", {}).then(setU, fail)}>Update to {u.newest}</button>}
        <button disabled={u.state !== "idle"} onClick={() => void call<UpdatesView>("/api/updates/check", {}).then(setU, fail)}>Check now</button>
      </div>}
    </>
  );
}
