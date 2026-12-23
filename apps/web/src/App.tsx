import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, onAuthRequired, onTaskEvents, subtaskStates, UPLOAD_ACCEPT, uploadBodies, uploadUrl, type Info, type Model, type PlannedSubtask, type Slots, type SubtaskEvent, type SubtaskStatus, type Task, type TaskEvent, type TaskStatus, type TaskSummary, type UploadInfo } from "./api";
import { GlobalSpace } from "./annex-global";
import { DEFAULT_NAME } from "./chat-lib";
import { PreviewPane, taskPreviews } from "./preview-pane";
import { ShareBox } from "./share-box";
import { TaskBrowser } from "./task-browser";

const SKILL_LABEL: Record<string, string> = { answer: "Answer", code: "Code", research: "Research", ops: "Ops" };

const SHAREABLE: TaskStatus[] = ["awaiting_approval", "done", "approved"];

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: "Queued",
  running: "Working",
  awaiting_approval: "Waiting for your approval",
  done: "Finished",
  approved: "Approved",
  rejected: "Rejected",
  stopped: "Stopped",
  failed: "Failed",
};

function statusAfter(event: TaskEvent, current: TaskStatus, hasAnswer: boolean): TaskStatus {
  const revising = current === "running" && hasAnswer;
  switch (event.type) {
    case "message": return "running";
    case "routed":
    case "requeued":
    case "moved":
      return current;
    case "done": return "awaiting_approval";
    case "failed": return revising ? "awaiting_approval" : "failed";
    case "stopped": return revising ? "awaiting_approval" : "stopped";
    case "approved": return "approved";
    case "rejected": return "rejected";
    default: return current === "queued" ? "running" : current;
  }
}

const isActive = (status: TaskStatus) => status === "running" || status === "queued";

const SUBTASK_LABEL: Record<SubtaskStatus, string> = {
  waiting: "Waiting",
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

const SUBTASK_DOT: Record<SubtaskStatus, TaskStatus> = {
  waiting: "queued",
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

function sameEvent(a: TaskEvent, b: TaskEvent): boolean {
  return a.at === b.at && a.type === b.type && JSON.stringify(a) === JSON.stringify(b);
}

function time(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function ago(at: string): string {
  const s = Math.round((Date.now() - new Date(at).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(at).toLocaleDateString();
}

/** Model output as markdown (GitHub flavour). Raw HTML is not rendered. */
function Prose({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
    </div>
  );
}

function StatusDot({ status }: { status: TaskSummary["status"] }) {
  return <span className={`dot dot-${status}`} aria-label={status} />;
}

function Step({ icon, title, meta, children, tone }: { icon: string; title: ReactNode; meta: string; children?: ReactNode; tone?: string }) {
  return (
    <li className={`step ${tone ?? ""}`}>
      <div className="step-icon" aria-hidden>{icon}</div>
      <div className="step-body">
        <div className="step-head">
          <span className="step-title">{title}</span>
          <span className="step-meta">{meta}</span>
        </div>
        {children}
      </div>
    </li>
  );
}

function UploadList({ uploads, taskId }: { uploads?: UploadInfo[]; taskId?: string }) {
  if (!uploads?.length) return null;
  return (
    <p className="muted">
      {uploads.map((u, i) => (
        <Fragment key={u.id}>
          {i > 0 && ", "}
          {taskId ? <a href={uploadUrl(taskId, u.id)} download={u.name}>{u.name}</a> : u.name}
        </Fragment>
      ))}
    </p>
  );
}

function EventView({ e, taskId }: { e: TaskEvent; taskId?: string }) {
  switch (e.type) {
    case "created":
      return (
        <Step icon="◆" title="Request received" meta={time(e.at)}>
          <UploadList uploads={e.uploads} taskId={taskId} />
        </Step>
      );
    case "routed":
      return (
        <Step icon="⤳" title={<>Routed to <b>{SKILL_LABEL[e.skill]}</b></>} meta={time(e.at)}>
          <p className="muted">{e.reason}{e.by ? ` · ${e.by}` : " · keyword fallback"}</p>
        </Step>
      );
    case "assigned":
      return <Step icon={e.role === "worker" ? "●" : "◎"} title={<>{e.role === "worker" ? "Worker" : "Overseer"} <code>{e.model}</code></>} meta={time(e.at)} />;
    case "output":
      return (
        <Step icon="✎" title={<>Draft {e.attempt > 1 ? `#${e.attempt}` : ""} from <code>{e.model}</code></>} meta={time(e.at)}>
          <details open={false}>
            <summary>Show draft</summary>
            <Prose text={e.text} />
          </details>
        </Step>
      );
    case "review":
      if (e.unread) return <Step icon="–" title="Not reviewed" meta={time(e.at)}><p className="muted">The overseer's reply couldn't be read, so the draft went ahead without a review.</p></Step>;
      return (
        <Step icon={e.verdict === "approve" ? "✓" : "↺"} tone={e.verdict} title={e.verdict === "approve" ? "Approved by overseer" : "Overseer asked for changes"} meta={time(e.at)}>
          {e.notes && <p className="muted">{e.notes}</p>}
        </Step>
      );
    case "plan":
      return e.split ? (
        <Step icon="⑂" title={<>Split into <b>{e.subtasks.length}</b> sub-tasks</>} meta={time(e.at)}>
          <p className="muted">{e.reason}{e.by ? ` · ${e.by}` : ""}</p>
        </Step>
      ) : (
        <Step icon="⑂" title="Not split, one worker does it" meta={time(e.at)}>
          <p className="muted">{e.reason}{e.by ? ` · ${e.by}` : ""}</p>
        </Step>
      );
    case "subtask":
      return null;
    case "combine":
      if (e.note) {
        return (
          <Step icon="⊕" tone="revise" title="Combining fell back to the best draft available" meta={time(e.at)}>
            <p className="muted">{e.note}</p>
          </Step>
        );
      }
      return (
        <Step icon="⊕" title={<>Combining {e.used.length} {e.used.length === 1 ? "result" : "results"} by <code>{e.model}</code></>} meta={time(e.at)}>
          {e.failed.length > 0 && <p className="muted">Without: {e.failed.join(", ")} (failed)</p>}
        </Step>
      );
    case "moved":
      return (
        <Step icon="→" title={<>Moved to <code>{e.to}</code></>} meta={time(e.at)}>
          <p className="muted">It waited {Math.max(1, Math.round(e.waitedSeconds / 60))} min for {e.from}, and this model was free.</p>
        </Step>
      );
    case "sandbox":
      return (
        <Step icon="⎇" title="Working in its own copy of the repository" meta={time(e.at)}>
          <p className="muted">Branch <code>{e.branch}</code>. Your checkout is not touched.</p>
        </Step>
      );
    case "tool":
      return (
        <Step icon={e.ok ? "›" : "✕"} tone={e.ok ? undefined : "revise"} title={<><code>{e.call}</code></>} meta={time(e.at)}>
          {e.output.trim() && (
            <details open={false}>
              <summary>{e.ok ? "Show output" : "Show error"}</summary>
              <pre className="tool-output">{e.output}</pre>
            </details>
          )}
        </Step>
      );
    case "diff":
      return (
        <Step icon="±" title={e.files.length ? <>Changes so far: <b>{e.files.length}</b> {e.files.length === 1 ? "file" : "files"}</> : "No files changed so far"} meta={time(e.at)}>
          {e.files.length > 0 && (
            <details open={false}>
              <summary>{e.files.join(", ")}</summary>
              <pre className="tool-output">{e.patch}</pre>
            </details>
          )}
        </Step>
      );
    case "secret":
      return <Step icon="⚿" title={<>Used the secret <b>{e.name}</b></>} meta={`${e.use} · ${time(e.at)}`} />;
    case "preview":
      return <Step icon="▣" title={<>Showed a {e.preview.kind}: <b>{e.preview.title}</b></>} meta={time(e.at)} />;
    case "browser":
      if (e.phase === "closed") return <Step icon="◫" tone="revise" title="The browser was closed" meta={time(e.at)}><p className="muted">It stopped because {e.reason}.</p></Step>;
      return <Step icon="◫" title={<>In the browser: <b>{e.title || "a page with no title"}</b></>} meta={time(e.at)}><p className="muted">{e.address}</p></Step>;
    case "done":
      return <Step icon="★" tone="approve" title="Finished, waiting for your approval" meta={time(e.at)} />;
    case "stopped":
      return <Step icon="■" tone="revise" title="Stopped" meta={time(e.at)} />;
    case "approved":
      return <Step icon="✓" tone="approve" title="Approved by you" meta={time(e.at)} />;
    case "rejected":
      return <Step icon="✕" tone="revise" title="Rejected by you" meta={time(e.at)} />;
    case "message":
      return (
        <Step icon="✉" title="You asked for changes" meta={time(e.at)}>
          <p className="muted">{e.note}</p>
          <UploadList uploads={e.uploads} taskId={taskId} />
        </Step>
      );
    case "failed":
      return (
        <Step icon="✕" tone="revise" title="Failed" meta={time(e.at)}>
          <p className="muted">{e.error}</p>
        </Step>
      );
    case "approval":
      return (
        <Step icon="?" title={<>Asked to run <code>{e.command}</code></>} meta={time(e.at)}>
          <p className="muted">{e.reason}</p>
        </Step>
      );
    case "approval_answer":
      return <Step icon={e.decision === "deny" ? "✕" : "✓"} tone={e.decision === "deny" ? "revise" : "approve"} title={e.decision === "deny" ? "Not allowed" : e.decision === "always" ? "Allowed for this job" : "Allowed once"} meta={`${time(e.at)}${e.by ? ` · ${e.by}` : ""}`}>{e.note && <p className="muted">{e.note}</p>}</Step>;
  }
}

function SubtaskEventView({ e }: { e: SubtaskEvent }) {
  if (e.type !== "done") return <EventView e={e} />;
  return (
    <Step icon="✓" tone="approve" title="Sub-task finished" meta={time(e.at)}>
      <details>
        <summary>Show result</summary>
        <Prose text={e.result} />
      </details>
    </Step>
  );
}

function SubtaskCard({ planned, events }: { planned: PlannedSubtask; events: TaskEvent[] }) {
  const state = subtaskStates(events).find((s) => s.id === planned.id);
  const status = state?.status ?? "waiting";
  const inner = events.flatMap((e) => (e.type === "subtask" && e.subtaskId === planned.id ? [e.event] : []));
  const [open, setOpen] = useState(status === "running" || status === "failed");
  useEffect(() => {
    if (status === "failed") setOpen(true);
  }, [status]);
  return (
    <li className={`subtask sub-${status}`}>
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <StatusDot status={SUBTASK_DOT[status]} />
          <span className="subtask-title">{planned.title}</span>
          {state?.model && <code>{state.model}</code>}
          <span className="subtask-status">{SUBTASK_LABEL[status]}</span>
        </summary>
        {planned.dependsOn.length > 0 && <p className="muted">Waits for: {planned.dependsOn.join(", ")}</p>}
        {state?.error && <p className="subtask-error" role="alert">{state.error}</p>}
        <ol className="timeline">
          {inner.map((e, i) => <SubtaskEventView key={i} e={e} />)}
          {status === "running" && <li className="step pending"><div className="step-icon"><span className="spinner" /></div><div className="step-body"><span className="muted">Working…</span></div></li>}
        </ol>
      </details>
    </li>
  );
}

export interface TaskActions {
  stop: (id: string) => void;
  cancel: (id: string) => void;
  approve: (id: string) => void;
  reject: (id: string) => void;
  answer: (id: string, approvalId: string, decision: "once" | "always" | "deny") => void;
}

type ApprovalEvent = Extract<TaskEvent, { type: "approval" }>;

function waitingApproval(task: Task): ApprovalEvent | null {
  if (!isActive(task.status)) return null;
  const answered = new Set(task.events.flatMap((e) => (e.type === "approval_answer" ? [e.id] : [])));
  return task.events.findLast((e): e is ApprovalEvent => e.type === "approval" && !answered.has(e.id)) ?? null;
}

function ApprovalCard({ task, ask, actions }: { task: Task; ask: ApprovalEvent; actions: TaskActions }) {
  const everyTime = ask.tier === "publish";
  return (
    <section className="result" role="alert">
      <h2>Needs your approval</h2>
      <pre className="tool-output">{ask.command}</pre>
      <p className="muted">{ask.reason}</p>
      <div className="approval">
        <button className="approve" onClick={() => actions.answer(task.id, ask.id, "once")}>Allow once</button>
        {!everyTime && <button className="ghost" onClick={() => actions.answer(task.id, ask.id, "always")}>Always for this job</button>}
        <button className="ghost danger" onClick={() => actions.answer(task.id, ask.id, "deny")}>Deny</button>
      </div>
    </section>
  );
}

const QUEUE_REFRESH_MS = 5_000;
const SECONDS_PER_MINUTE = 60;

function queueText(place: NonNullable<Task["queue"]>): string {
  const wait = place.estimatedWaitSeconds;
  const estimate = wait === null ? "wait unknown" : wait < SECONDS_PER_MINUTE ? `about ${wait}s` : `about ${Math.round(wait / SECONDS_PER_MINUTE)} min`;
  return `#${place.position} in line for ${place.model}, ${estimate}`;
}

function TaskPreviews({ task }: { task: Task }) {
  const previews = taskPreviews(task);
  const newest = previews.at(-1)?.id;
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [newest]);
  if (!newest) return null;
  return (
    <section className="result task-preview">
      <h2>Preview</h2>
      <PreviewPane previews={previews} current={picked} pick={setPicked} />
    </section>
  );
}

const isShareable = (task: Task): boolean => SHAREABLE.includes(task.status) && Boolean(task.result) && !task.workedLocalOnly;

export function TaskView({ task, actions }: { task: Task; actions: TaskActions }) {
  const ask = waitingApproval(task);
  return (
    <article className="task">
      <header className="task-head">
        <div className="task-tags">
          <StatusDot status={task.status} />
          <span>{STATUS_LABEL[task.status]}</span>
          {task.skill && <span className="tag">{SKILL_LABEL[task.skill]}</span>}
          {task.status === "queued" && task.queue?.position && <span className="tag">{queueText(task.queue)}</span>}
          {task.status === "queued" && <button className="ghost" onClick={() => actions.cancel(task.id)}>Cancel</button>}
          {isActive(task.status) && <button className="ghost danger" onClick={() => actions.stop(task.id)}>Stop</button>}
        </div>
        <h1>{task.prompt}</h1>
      </header>

      {ask && <ApprovalCard task={task} ask={ask} actions={actions} />}

      <TaskBrowser task={task} />

      {task.result && (
        <section className="result">
          <h2>Result</h2>
          <Prose text={task.result} />
          {task.status === "awaiting_approval" && (
            <div className="approval">
              <button className="approve" onClick={() => actions.approve(task.id)}>Approve</button>
              <button className="ghost danger" onClick={() => actions.reject(task.id)}>Reject</button>
            </div>
          )}
          {isShareable(task) && <ShareBox item={{ task: task.id }} label="Share this answer" />}
        </section>
      )}

      <TaskPreviews task={task} />

      <section>
        <h2>Timeline</h2>
        <ol className="timeline">
          {task.events.map((e, i) => (
            <Fragment key={i}>
              <EventView e={e} taskId={task.id} />
              {e.type === "plan" && e.split && (
                <li className="subtasks-item">
                  <ul className="subtasks">
                    {e.subtasks.map((planned) => <SubtaskCard key={planned.id} planned={planned} events={task.events} />)}
                  </ul>
                </li>
              )}
            </Fragment>
          ))}
          {task.status === "running" && <li className="step pending"><div className="step-icon"><span className="spinner" /></div><div className="step-body"><span className="muted">Working…</span></div></li>}
        </ol>
      </section>
    </article>
  );
}

export function ModelsPanel({ info, models, slots, onRefresh, refreshing }: { info: Info | null; models: Model[]; slots: Slots | null; onRefresh: () => void; refreshing: boolean }) {
  const slotOf = (id: string) => (slots ? (Object.entries(slots).filter(([, m]) => m === id).map(([r]) => r)) : []);
  return (
    <aside className="panel">
      <div className="panel-head">
        <h2>Models</h2>
        <button className="ghost" onClick={onRefresh} disabled={refreshing}>{refreshing ? "Checking…" : "Refresh"}</button>
      </div>

      <div className="slots">
        {(["router", "worker", "overseer"] as const).map((r) => (
          <div key={r} className="slot">
            <span className="slot-role">{r}</span>
            <span className={`slot-model ${slots?.[r] ? "" : "empty"}`}>{slots?.[r] ?? "none online"}</span>
          </div>
        ))}
      </div>

      <h3>Providers</h3>
      <ul className="providers">
        {info?.providers.map((p) => (
          <li key={p.id} title={p.error ?? p.baseUrl}>
            <span className={`dot ${p.online ? "dot-done" : "dot-failed"}`} />
            <span>{p.id}</span>
            <span className="muted">{p.online ? `${p.models} models` : "offline"}</span>
            {p.route && <span className="provider-route muted">{p.route}{p.error ? `. ${p.error}` : ""}</span>}
          </li>
        ))}
        {info && info.providers.length === 0 && <li className="muted">No providers yet. Add them in config.yaml.</li>}
      </ul>

      <h3>Registry</h3>
      <ul className="models">
        {models.map((m) => (
          <li key={m.id} className={m.online ? "" : "offline"}>
            <div className="model-top">
              <code>{m.id}</code>
              <span className="score" title="score">{m.score.toFixed(2)}</span>
            </div>
            <div className="model-tags">
              {m.roles.map((r) => <span key={r} className={`tag ${slotOf(m.id).includes(r) ? "tag-on" : ""}`}>{r}</span>)}
            </div>
            {m.usage?.enabled && m.usage.reason && <p className="model-problem">{m.usage.reason}</p>}
          </li>
        ))}
      </ul>
    </aside>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const onThisMachine = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.login(token.trim());
      setToken("");
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="login-card" onSubmit={(e) => void submit(e)}>
        <h1>Sign in</h1>
        {onThisMachine ? (
          <p className="muted">On this computer you don't need to type anything: run <code>annex open</code>, or use the desktop app, and you're in. A token from <code>annex token new</code> works here too.</p>
        ) : (
          <p className="muted">Paste your owner token, or a token made with <code>annex token new</code>. Run <code>annex token</code> on the computer the app runs on to see where the owner token file is.</p>
        )}
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Token"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-label="Token"
        />
        {error && <div className="login-error" role="alert">{error}</div>}
        <button type="submit" disabled={busy || !token.trim()}>{busy ? "Checking…" : "Sign in"}</button>
      </form>
    </main>
  );
}

/** Follows the address, so Back, a reload and links elsewhere in the app all land on the right side. */
export type Space = "personal" | "global";

export function App({ space }: { space: Space }) {
  const [needsLogin, setNeedsLogin] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [slots, setSlots] = useState<Slots | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selected, setSelected] = useState<Task | null>(null);
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [picker, setPicker] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"tasks" | "task" | "models">("task");
  const selectedId = useRef<string | null>(null);
  selectedId.current = selected?.id ?? null;

  const loadAll = useCallback(async () => {
    try {
      const [i, m, t] = await Promise.all([api.info(), api.models(), api.tasks()]);
      setInfo(i);
      setModels(m.models);
      setSlots(m.slots);
      setTasks(t.tasks);
      setError(null);
    } catch (e) {
      setError(`Can't reach the core service (${(e as Error).message}).`);
    }
  }, []);

  useEffect(() => onAuthRequired(() => setNeedsLogin(true)), []);

  useEffect(() => {
    if (needsLogin) return;
    void loadAll();
    return onTaskEvents((taskId, event) => {
      setTasks((list) => {
        const found = list.find((t) => t.id === taskId);
        if (!found) {
          void api.tasks().then((r) => setTasks(r.tasks));
          return list;
        }
        return list.map((t) =>
          t.id !== taskId ? t : {
            ...t,
            updatedAt: event.at,
            status: statusAfter(event, t.status, t.result !== null),
            skill: event.type === "routed" ? event.skill : t.skill,
            result: event.type === "done" ? event.result : t.result,
          },
        );
      });
      if (selectedId.current === taskId) {
        setSelected((t) => {
          if (!t) return t;
          if (t.events.some((x) => sameEvent(x, event))) return t;
          return {
            ...t,
            events: [...t.events, event],
            status: statusAfter(event, t.status, t.result !== null),
            skill: event.type === "routed" ? event.skill : t.skill,
            result: event.type === "done" ? event.result : t.result,
          };
        });
      }
    });
  }, [loadAll, needsLogin]);

  useEffect(() => {
    if (info) document.title = info.name;
  }, [info]);

  const queuedId = selected?.status === "queued" ? selected.id : null;
  useEffect(() => {
    if (!queuedId) return;
    const timer = setInterval(() => {
      api.task(queuedId).then((full) => setSelected((cur) => (cur?.id === full.id ? full : cur))).catch(() => {});
    }, QUEUE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [queuedId]);

  const open = async (id: string) => {
    try {
      setSelected(await api.task(id));
      setView("task");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = prompt.trim();
    if (!p || busy) return;
    setBusy(true);
    try {
      const t = await api.create(p, await uploadBodies(files));
      setPrompt("");
      setFiles([]);
      setPicker((n) => n + 1);
      setTasks((list) => [t, ...list.filter((x) => x.id !== t.id)]);
      setSelected(t);
      setView("task");
      // Events can arrive over the stream before this response; catch up once.
      api.task(t.id).then((full) => setSelected((cur) => (cur?.id === full.id && full.events.length > cur.events.length ? full : cur))).catch(() => {});
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await api.refreshModels();
      setModels(r.models);
      setSlots(r.slots);
      setInfo((i) => (i ? { ...i, providers: r.providers, slots: r.slots } : i));
    } finally {
      setRefreshing(false);
    }
  };

  const running = useMemo(() => tasks.filter((t) => isActive(t.status)).length, [tasks]);
  const waiting = useMemo(() => tasks.filter((t) => t.status === "awaiting_approval").length, [tasks]);

  const applyTask = (t: Task) => {
    const { events: _events, ...summary } = t;
    setTasks((list) => list.map((x) => (x.id === t.id ? summary : x)));
    setSelected((cur) => (cur?.id === t.id ? t : cur));
  };

  const act = (call: (id: string) => Promise<Task>) => async (id: string) => {
    try {
      applyTask(await call(id));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const answer = async (id: string, approvalId: string, decision: "once" | "always" | "deny") => {
    try {
      await api.answerApproval(id, approvalId, decision);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const actions: TaskActions = { stop: act(api.stop), cancel: act(api.cancel), approve: act(api.approve), reject: act(api.reject), answer: (id, approvalId, decision) => void answer(id, approvalId, decision) };

  const stopAll = async () => {
    try {
      (await api.stopAll()).stopped.forEach(applyTask);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const signOut = async () => {
    await api.logout().catch(() => {});
    setNeedsLogin(true);
  };

  if (needsLogin) return <Login onDone={() => { setError(null); setNeedsLogin(false); }} />;

  return (
    <div className={`app view-${view} space-${space}`}>
      <header className="topbar">
        <a className="brand" href="#" title="Back to chat">
          <span className="mark" aria-hidden />
          <span>{info?.name ?? "…"}</span>
        </a>
        <div className="space-switch" role="tablist" aria-label="This computer or Annex">
          <button role="tab" aria-selected={space === "personal"} className={space === "personal" ? "on" : ""} onClick={() => { location.hash = "tasks"; }}>Personal</button>
          <button role="tab" aria-selected={space === "global"} className={space === "global" ? "on" : ""} onClick={() => { location.hash = "annex"; }}>Annex</button>
        </div>
        <div className="top-status">
          {running > 0 ? <span className="live"><span className="spinner" /> {running} working</span> : <span className="muted">Idle</span>}
          {waiting > 0 && <span className="waiting">{waiting} waiting for approval</span>}
          {running > 0 && <button className="ghost danger" onClick={() => void stopAll()}>Stop all</button>}
          {info?.auth === "token" && <button className="ghost" onClick={() => void signOut()}>Sign out</button>}
        </div>
        <nav className="tabs">
          <button className={view === "tasks" ? "on" : ""} onClick={() => setView("tasks")}>Tasks</button>
          <button className={view === "task" ? "on" : ""} onClick={() => setView("task")}>Current</button>
          <button className={view === "models" ? "on" : ""} onClick={() => setView("models")}>Models</button>
        </nav>
      </header>

      {error && <div className="banner" role="alert">{error} <button className="ghost" onClick={() => void loadAll()}>Retry</button></div>}

      {space === "global" ? (
        <GlobalSpace name={info?.name ?? DEFAULT_NAME} />
      ) : (<>
      <nav className="sidebar">
        <button className="new" onClick={() => { setSelected(null); setView("task"); }}>New task</button>
        <ul className="tasklist">
          {tasks.map((t) => (
            <li key={t.id}>
              <button className={selected?.id === t.id ? "on" : ""} onClick={() => void open(t.id)}>
                <StatusDot status={t.status} />
                <span className="t-prompt">{t.prompt}</span>
                <span className="t-meta">{t.skill ? SKILL_LABEL[t.skill] + " · " : ""}{ago(t.createdAt)}</span>
              </button>
            </li>
          ))}
          {tasks.length === 0 && <li className="muted empty">No tasks yet.</li>}
        </ul>
      </nav>

      <main className="main">
        <div className="scroll">
          {selected ? (
            <TaskView key={selected.id} task={selected} actions={actions} />
          ) : (
            <div className="hello">
              <h1>What should the agents do?</h1>
              <p className="muted">A router model picks the kind of work, the best-scoring model does it, and an overseer reviews it. You'll see every step.</p>
            </div>
          )}
        </div>
        <form className="composer" onSubmit={(e) => void submit(e)}>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(e); } }}
            placeholder="Ask a question or hand off a job…"
            rows={2}
          />
          <label className="attach" title="Attach screenshots, logs or documents">
            {files.length ? `${files.length} file${files.length === 1 ? "" : "s"}` : "Attach"}
            <input key={picker} type="file" multiple accept={UPLOAD_ACCEPT} hidden onChange={(e) => setFiles([...(e.target.files ?? [])])} />
          </label>
          <button type="submit" disabled={busy || !prompt.trim()}>{busy ? "Sending…" : "Send"}</button>
        </form>
      </main>

      <ModelsPanel info={info} models={models} slots={slots} onRefresh={() => void refresh()} refreshing={refreshing} />
      </>)}
    </div>
  );
}
