import { useCallback, useEffect, useState } from "react";
import { api, type AlertEntry, type AlertSwitches, type RunComparison, type RunDetail, type RunSummary, type WatcherInfo } from "./api";
import { ALERT_SWITCH_LABELS, canFix, canStop, compareQuery, formatValue, latestLine, ownerOnlyNotice, ruleHits, toggleCompare, watcherAlerts } from "./ops-lib";

const REFRESH_MS = 15_000;

export type Skin = "desktop" | "phone";

const CLASSES = {
  desktop: { card: "card", dim: "dim", warn: "notice", actions: "actions" },
  phone: { card: "phone-card", dim: "muted", warn: "phone-error", actions: "phone-actions" },
} as const;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const stamp = (at: string | null) => (at ? new Date(at).toLocaleString() : "never");

function useRefreshed<T>(load: () => Promise<T>, fail: (e: unknown) => void) {
  const [data, setData] = useState<T | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      load().then(
        (value) => {
          setData(value);
          setNotice(null);
        },
        (e: unknown) => {
          const owner = ownerOnlyNotice(messageOf(e));
          if (owner) setNotice(owner);
          else fail(e);
        },
      ),
    [load, fail],
  );
  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);
  return { data, notice, reload };
}

function Comparison({ skin, result }: { skin: Skin; result: RunComparison }) {
  const c = CLASSES[skin];
  return (
    <div className={c.card}>
      <b>{result.runs.map((r) => r.name).join(" and ")}</b>
      {result.runs.map((r) => (
        <p key={r.id} className={c.dim}>{r.name}: {r.status}{r.seconds === null ? "" : `, ${r.seconds} s`}</p>
      ))}
      {result.paramsDiffer.length > 0 && <p className={c.dim}>Params that differ: {result.paramsDiffer.join(", ")}</p>}
      {result.metrics.map((m) => (
        <p key={m.name}>
          <b>{m.name}</b>{" "}
          {m.runs.map((r, i) => `${result.runs[i]?.name ?? r.id}: last ${r.last === null ? "none" : formatValue(r.last)}, min ${r.min === null ? "none" : formatValue(r.min)}, max ${r.max === null ? "none" : formatValue(r.max)}`).join(" | ")}
        </p>
      ))}
    </div>
  );
}

function RunOpen({ skin, run, fail, back }: { skin: Skin; run: RunDetail; fail: (e: unknown) => void; back: () => void }) {
  const c = CLASSES[skin];
  const stop = () => {
    if (!confirm(`Stop the run ${run.name}?`)) return;
    api.stopRun(run.id).then(back, fail);
  };
  const [asked, setAsked] = useState(false);
  const fix = () => {
    if (!confirm(`Ask for a coding job to fix the run ${run.name}? You will be asked to approve it on Discord, Telegram or Slack.`)) return;
    api.fixRun(run.id).then(() => setAsked(true), fail);
  };
  const stoppable = canStop(run);
  return (
    <>
      <button onClick={back}>Back to runs</button>
      <div className={c.card}>
        <b>{run.name}</b>
        <p className={c.dim}>{run.status}{run.exitCode === undefined || run.exitCode === null ? "" : `, exit ${run.exitCode}`} · started {stamp(run.startedAt ?? run.createdAt)}{run.endedAt ? ` · ended ${stamp(run.endedAt)}` : ""}</p>
        {run.command && <pre>{run.command.join(" ")}</pre>}
        {run.tracker && <p className={c.dim}>Followed in {run.tracker.kind}: {run.tracker.ref}</p>}
        <p className={c.dim}>Asks to: {run.actions.length ? run.actions.join(", ") : "nothing, it only alerts"}</p>
        {ruleHits(run).map((hit) => <p key={hit} className={c.warn}>{hit}</p>)}
        {asked && <p className={c.dim}>Asked. The job starts only if you approve it where you approve tasks.</p>}
        <div className={c.actions}>
          {canFix(run) && <button onClick={fix} disabled={asked}>Fix</button>}
          {stoppable && <button className="danger" onClick={stop}>Stop</button>}
        </div>
      </div>
      <div className={c.card}>
        <b>Metrics</b>
        {Object.keys(run.metrics).length === 0 && <p className={c.dim}>No metrics yet.</p>}
        {Object.entries(run.metrics).map(([name, points]) => (
          <p key={name}>{name}: {formatValue(points.at(-1)?.value ?? null)} <span className={c.dim}>(step {points.at(-1)?.step ?? "none"}, {points.length} points)</span></p>
        ))}
      </div>
      {run.notes.length > 0 && (
        <div className={c.card}>
          <b>Notes</b>
          {run.notes.map((n, i) => <p key={i} className={c.dim}>{stamp(n.at)}: {n.text}</p>)}
        </div>
      )}
      <div className={c.card}>
        <b>End of the log</b>
        <pre>{run.log || "No output yet."}</pre>
      </div>
    </>
  );
}

export function RunsView({ skin, fail }: { skin: Skin; fail: (e: unknown) => void }) {
  const c = CLASSES[skin];
  const { data, notice, reload } = useRefreshed(api.runs, fail);
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<RunDetail | null>(null);
  const [compared, setCompared] = useState<RunComparison | null>(null);
  const show = (run: RunSummary) => api.run(run.id).then(setOpen, fail);
  const compare = () => api.compareRuns(compareQuery(picked)).then(setCompared, fail);
  if (notice) return <p className={c.warn}>{notice}</p>;
  if (open) return <RunOpen skin={skin} run={open} fail={fail} back={() => (setOpen(null), void reload())} />;
  return (
    <>
      <p className={c.dim}>Training runs started or followed here. Open one for its log and metrics, pick two to compare them. Stopping asks you first and works like <code>annex run stop</code>.</p>
      <div className={c.actions}>
        <button onClick={() => void reload()}>Refresh</button>
        <button disabled={picked.length !== 2} onClick={() => void compare()}>Compare the two picked</button>
      </div>
      {compared && <Comparison skin={skin} result={compared} />}
      {data && data.runs.length === 0 && <p className={c.dim}>No runs yet.</p>}
      {data?.runs.map((run) => (
        <div key={run.id} className={c.card}>
          <b>{run.name}</b>
          <p className={c.dim}>{run.status} · {latestLine(run.latest)}</p>
          {ruleHits(run).map((hit) => <p key={hit} className={c.warn}>{hit}</p>)}
          <div className={c.actions}>
            <label>
              <input type="checkbox" checked={picked.includes(run.id)} onChange={() => setPicked(toggleCompare(picked, run.id))} /> Compare
            </label>
            <button onClick={() => void show(run)}>Open</button>
          </div>
        </div>
      ))}
    </>
  );
}

interface WatcherData {
  watchers: WatcherInfo[];
  alerts: AlertEntry[];
}

const loadWatchers = async (): Promise<WatcherData> => {
  const [{ watchers }, { alerts }] = await Promise.all([api.watchers(), api.alerts()]);
  return { watchers, alerts };
};

const loadSwitches = () => api.alertSwitches();

export function AlertSwitchFields({ skin, switches, set }: { skin: Skin; switches: AlertSwitches; set: (kind: keyof AlertSwitches, on: boolean) => void }) {
  return (
    <fieldset className={`${CLASSES[skin].card} alert-switches`}>
      <legend>Push alerts to your devices</legend>
      {ALERT_SWITCH_LABELS.map(({ kind, label }) => (
        <label key={kind}>
          <input type="checkbox" checked={switches[kind]} onChange={(e) => set(kind, e.target.checked)} /> {label}
        </label>
      ))}
    </fieldset>
  );
}

function AlertSwitchList({ skin, fail }: { skin: Skin; fail: (e: unknown) => void }) {
  const { data, reload } = useRefreshed(loadSwitches, fail);
  if (!data) return null;
  const set = (kind: keyof AlertSwitches, on: boolean) => void api.setAlertSwitches({ [kind]: on }).then(reload, fail);
  return <AlertSwitchFields skin={skin} switches={data} set={set} />;
}

export function WatchersView({ skin, fail }: { skin: Skin; fail: (e: unknown) => void }) {
  const c = CLASSES[skin];
  const { data, notice, reload } = useRefreshed(loadWatchers, fail);
  if (notice) return <p className={c.warn}>{notice}</p>;
  return (
    <>
      <p className={c.dim}>Checks that run on a timer and alert when something changes. They are set up in the server's config.yaml only.</p>
      <button onClick={() => void reload()}>Refresh</button>
      <AlertSwitchList skin={skin} fail={fail} />
      {data && data.watchers.length === 0 && <p className={c.dim}>No watchers are set up.</p>}
      {data?.watchers.map((w) => {
        const { lastAlert, lastRecovery } = watcherAlerts(data.alerts, w.name);
        return (
          <div key={w.name} className={c.card}>
            <b>{w.name}</b>
            <p className={c.dim}>{w.kind} · every {w.every} min · {w.state} · last checked {stamp(w.lastCheck)}</p>
            <p>{w.detail}</p>
            {w.error && <p className={c.warn}>{w.error}</p>}
            {lastAlert && <p className={c.dim}>Last alert {stamp(lastAlert.at)}: {lastAlert.text}</p>}
            {lastRecovery && <p className={c.dim}>Back to normal {stamp(lastRecovery.at)}</p>}
          </div>
        );
      })}
    </>
  );
}
