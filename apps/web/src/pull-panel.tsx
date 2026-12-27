import type { Pull } from "./chat-lib";

const STATES = { passing: "checks passed", failing: "checks failed", pending: "checks running", none: "no checks" } as const;

/** "PR 97 · checks passed", for the button above the chat. */
export const pullLine = (pull: Pull): string => `PR ${pull.number} · ${pull.state === "open" ? STATES[pull.ci] : pull.state}`;

export function PullPanel({ pull, name, set }: { pull: Pull | undefined; name: string; set: (body: { fixes?: boolean; url?: null }) => void }) {
  if (!pull) return <p className="dim">This chat has no pull request. One it opens shows here, or type <b>/watch</b> and a link.</p>;
  return (
    <>
      <p>
        <a href={pull.url} target="_blank" rel="noreferrer">{pull.slug}, pull request {pull.number}</a>
        <br />
        <span className="dim">{pull.state === "open" ? STATES[pull.ci] : pull.state}</span>
      </p>
      {pull.failing.length > 0 && (
        <ul className="changed">
          {pull.failing.map((check) => (
            <li key={check}>{check}</li>
          ))}
        </ul>
      )}
      {pull.state === "open" && (
        <label className="pull-fix">
          <input type="checkbox" checked={pull.fixes} onChange={(e) => set({ fixes: e.target.checked })} />
          <span>
            <b>Fix failed checks</b>
            <small>{name} looks into a failure by itself, up to 3 times in a row, with what this chat may do. In Allow it still asks you. It never merges.</small>
          </span>
        </label>
      )}
      <div className="actions">
        <button onClick={() => set({ url: null })}>Stop following</button>
      </div>
    </>
  );
}
