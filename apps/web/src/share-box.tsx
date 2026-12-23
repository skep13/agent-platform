import { useState } from "react";
import { api, type Share, type SharedItem, type ShareReach } from "./api";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 30;

export interface ShareFormState {
  days: number;
  links: Share[];
  reach: ShareReach | null;
  made: { share: Share; url: string } | null;
  problem: string;
  busy: boolean;
}

interface ShareFormActions {
  setDays: (days: number) => void;
  make: () => void;
  revoke: (id: string) => void;
}

const dayOf = (iso: string) => iso.slice(0, 10);

export const linksTo = (item: SharedItem, links: Share[]): Share[] =>
  links.filter(({ of }) => ("task" in item ? "task" in of && of.task === item.task : "preview" in of && of.preview === item.preview));

export function ShareForm({ state, setDays, make, revoke }: { state: ShareFormState } & ShareFormActions) {
  const { days, links, reach, made, problem, busy } = state;
  return (
    <div className="share-form">
      <p>Anyone with the link can read a fixed copy, without signing in, until it ends or you revoke it. Later changes do not reach the copy.</p>
      {reach && <p className="share-reach">{reach.note}</p>}
      <div className="share-make">
        <label>
          Days <input type="number" min={1} max={MAX_DAYS} value={days} onChange={(e) => setDays(e.target.valueAsNumber || 0)} />
        </label>
        <button type="button" onClick={make} disabled={busy || days < 1 || days > MAX_DAYS || !Number.isInteger(days)}>Make a link</button>
      </div>
      {problem && <p className="notice" role="alert">{problem}</p>}
      {made && (
        <p className="share-made">
          <label>
            The link, shown only now: <input readOnly value={made.url} onFocus={(e) => e.target.select()} />
          </label>
        </p>
      )}
      {links.length > 0 && (
        <ul className="share-links">
          {links.map((link) => (
            <li key={link.id}>
              <span>{link.title}, ends {dayOf(link.expires)}</span>
              <button type="button" className="ghost danger" onClick={() => revoke(link.id)} disabled={busy}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ShareBox({ item, label }: { item: SharedItem; label: string }) {
  const [state, setState] = useState<ShareFormState>({ days: DEFAULT_DAYS, links: [], reach: null, made: null, problem: "", busy: false });
  const change = (next: Partial<ShareFormState>) => setState((now) => ({ ...now, ...next }));

  const refresh = async () => {
    const { shares, reach } = await api.shares();
    change({ links: linksTo(item, shares), reach });
  };
  const attempt = (action: () => Promise<void>) => {
    change({ busy: true, problem: "" });
    void action()
      .catch((e: Error) => change({ problem: e.message }))
      .finally(() => change({ busy: false }));
  };
  const make = () =>
    attempt(async () => {
      const { share, url } = await api.makeShare(item, state.days);
      change({ made: { share, url } });
      await refresh();
    });
  const revoke = (id: string) =>
    attempt(async () => {
      await api.revokeShare(id);
      if (state.made?.share.id === id) change({ made: null });
      await refresh();
    });

  return (
    <details className="share-box" onToggle={(e) => e.currentTarget.open && attempt(refresh)}>
      <summary>{label}</summary>
      <ShareForm state={state} setDays={(days) => change({ days })} make={make} revoke={revoke} />
    </details>
  );
}
