import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, onAuthRequired, onTaskEvents, type Info, type Task, type TaskSummary } from "./api";
import { Login, TaskView, type TaskActions } from "./App";
import { detailsToLoad, pendingApprovals, phoneRoute, type PendingApproval, type PhoneView } from "./phone-lib";
import { RunsView, WatchersView } from "./ops-panels";
import { inPhoneApp, noticesSince, phoneApp, seenIn, signInAgainOnce, type Seen } from "./phone-app";
import { canPush, disablePush, enablePush, pushEnabled } from "./pwa";
import "./phone.css";

const EVENT_SETTLE_MS = 400;
const BACKGROUND_REFRESH_MS = 15_000;
const MAX_NOTE_CHARS = 20_000;
const TABS: { view: PhoneView; hash: string; label: string }[] = [
  { view: "approvals", hash: "#phone", label: "Approvals" },
  { view: "ask", hash: "#phone/ask", label: "Ask" },
  { view: "follow", hash: "#phone/follow", label: "Follow" },
  { view: "runs", hash: "#phone/runs", label: "Runs" },
  { view: "watchers", hash: "#phone/watchers", label: "Watchers" },
];

type Answer = (taskId: string, approvalId: string, decision: "once" | "deny", note: string) => Promise<void>;

const taskLink = (id: string) => `#phone/task/${id}`;
const statusText = (status: TaskSummary["status"]) => status.replaceAll("_", " ");
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return hash;
}

function ApprovalItem({ item, answer }: { item: PendingApproval; answer: Answer }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const decide = async (decision: "once" | "deny") => {
    setBusy(true);
    setError("");
    try {
      await answer(item.task.id, item.approval.id, decision, note.trim());
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="phone-card">
      <a href={taskLink(item.task.id)}>{item.task.prompt}</a>
      <pre>{item.approval.command}</pre>
      <p className="muted">{item.approval.reason}</p>
      <label>
        Note (optional, kept on the timeline)
        <textarea value={note} maxLength={MAX_NOTE_CHARS} onChange={(e) => setNote(e.target.value)} rows={2} />
      </label>
      <div className="phone-actions">
        <button className="approve" disabled={busy} onClick={() => void decide("once")}>Approve once</button>
        <button className="ghost danger" disabled={busy} onClick={() => void decide("deny")}>Deny</button>
      </div>
      {error && <p className="phone-error" role="alert">{error}</p>}
    </article>
  );
}

function ApprovalsView({ approvals, reviews, answer }: { approvals: PendingApproval[]; reviews: TaskSummary[]; answer: Answer }) {
  return (
    <section>
      <h1>Approvals</h1>
      {approvals.length === 0 && reviews.length === 0 && <p className="muted">Nothing is waiting for you.</p>}
      {approvals.map((item) => <ApprovalItem key={`${item.task.id}:${item.approval.id}`} item={item} answer={answer} />)}
      {reviews.map((task) => (
        <a className="phone-card" key={task.id} href={taskLink(task.id)}>
          <strong>{task.prompt}</strong>
          <span>Finished, waiting for your review</span>
        </a>
      ))}
    </section>
  );
}

function AskView({ onStarted, onError }: { onStarted: (task: Task) => void; onError: (message: string) => void }) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setBusy(true);
    try {
      const task = await api.create(text);
      setPrompt("");
      onStarted(task);
    } catch (err) {
      onError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h1>Ask</h1>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          What should be done?
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} required />
        </label>
        <button type="submit" disabled={busy || !prompt.trim()}>{busy ? "Starting…" : "Start task"}</button>
      </form>
    </section>
  );
}

function FollowView({ tasks }: { tasks: TaskSummary[] }) {
  return (
    <section>
      <h1>Tasks</h1>
      {tasks.length === 0 && <p className="muted">No tasks yet.</p>}
      {tasks.map((task) => (
        <a className="phone-card" key={task.id} href={taskLink(task.id)}>
          <strong>{task.prompt}</strong>
          <span>{statusText(task.status)}</span>
        </a>
      ))}
    </section>
  );
}

const notificationsOn = (): Promise<boolean> => (inPhoneApp() ? phoneApp.notificationsOn() : pushEnabled());

async function switchNotifications(wanted: boolean): Promise<void> {
  if (inPhoneApp()) await phoneApp.setNotifications(wanted);
  else if (wanted) await enablePush();
  else await disablePush();
}

function useAppNotices(summaries: TaskSummary[], details: Map<string, Task>, isLoaded: boolean) {
  const seen = useRef<Seen | null>(null);
  useEffect(() => {
    if (!isLoaded || !inPhoneApp()) return;
    const now = seenIn(summaries, [...details.values()]);
    const notices = seen.current ? noticesSince(seen.current, now) : [];
    seen.current = now;
    if (!document.hidden) return;
    for (const notice of notices) phoneApp.notify(notice).catch((e: unknown) => console.error("The app could not notify", e));
  }, [summaries, details, isLoaded]);
}

function SignedOutInApp() {
  const [problem, setProblem] = useState("");
  const [isTrying, setIsTrying] = useState(true);
  const attempt = (work: () => Promise<unknown>) => {
    setProblem("");
    work().catch((e: unknown) => setProblem(messageOf(e)));
  };
  useEffect(() => attempt(async () => setIsTrying(await signInAgainOnce())), []);
  return (
    <main className="phone-app">
      <h1>{isTrying ? "Signing in again…" : "Signed out"}</h1>
      {!isTrying && <p className="muted">The core ended this session again and again. Try once more, or sign out and pair this phone anew.</p>}
      {problem && <p className="phone-error" role="alert">{problem}</p>}
      <div className="phone-actions">
        <button onClick={() => attempt(phoneApp.signInAgain)}>Try again</button>
        <button className="ghost danger" onClick={() => attempt(phoneApp.signOut)}>Sign out and wipe this phone</button>
      </div>
    </main>
  );
}

function ShareLinkOpener({ onError }: { onError: (message: string) => void }) {
  const [link, setLink] = useState("");
  const open = (e: FormEvent) => {
    e.preventDefault();
    phoneApp.openShareLink(link).then(() => setLink(""), (error: unknown) => onError(messageOf(error)));
  };
  return (
    <form onSubmit={open}>
      <label>
        Open a share link
        <input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} value={link} onChange={(e) => setLink(e.target.value)} required />
      </label>
      <button type="submit" className="ghost">Open in the browser</button>
    </form>
  );
}

function NotificationsToggle({ onError }: { onError: (message: string) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    notificationsOn().then(setEnabled, (e) => onError(messageOf(e)));
  }, [onError]);
  if (!inPhoneApp() && !canPush()) return <span className="muted">Notifications need HTTPS and the installed app</span>;
  const toggle = async () => {
    setBusy(true);
    try {
      await switchNotifications(!enabled);
      setEnabled(await notificationsOn());
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return <button className="ghost" disabled={busy} onClick={() => void toggle()}>{enabled ? "Turn notifications off" : "Turn notifications on"}</button>;
}

function usePhoneData(followed: string | null, paused: boolean) {
  const [info, setInfo] = useState<Info | null>(null);
  const [summaries, setSummaries] = useState<TaskSummary[]>([]);
  const [details, setDetails] = useState<Map<string, Task>>(new Map());
  const [error, setError] = useState("");
  const running = useRef(false);
  const again = useRef(false);
  const followedRef = useRef(followed);
  followedRef.current = followed;

  const load = useCallback(async () => {
    again.current = true;
    if (running.current) return;
    running.current = true;
    try {
      while (again.current) {
        again.current = false;
        const [nextInfo, list] = await Promise.all([api.info(), api.tasks()]);
        const full = await Promise.all(detailsToLoad(list.tasks, followedRef.current).map((id) => api.task(id)));
        setInfo(nextInfo);
        setSummaries(list.tasks);
        setDetails(new Map(full.map((task) => [task.id, task])));
        setError("");
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    void load();
  }, [followed, paused, load]);

  useEffect(() => {
    if (paused) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), EVENT_SETTLE_MS);
    };
    const whenVisible = () => {
      if (!document.hidden) void load();
    };
    const stopEvents = onTaskEvents(soon);
    const poll = setInterval(whenVisible, BACKGROUND_REFRESH_MS);
    addEventListener("online", whenVisible);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      stopEvents();
      clearTimeout(timer);
      clearInterval(poll);
      removeEventListener("online", whenVisible);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [paused, load]);

  return { info, summaries, details, error, setError, load };
}

export function Phone() {
  const route = phoneRoute(useHash());
  const [needsLogin, setNeedsLogin] = useState(false);
  const { info, summaries, details, error, setError, load } = usePhoneData(route.taskId, needsLogin);

  useAppNotices(summaries, details, info !== null);
  useEffect(() => onAuthRequired(() => setNeedsLogin(true)), []);
  useEffect(() => {
    if (info) document.title = info.name;
  }, [info]);

  const showError = useCallback((message: string) => setError(message), [setError]);
  const failView = useCallback((e: unknown) => setError(messageOf(e)), [setError]);
  const run = (work: () => Promise<unknown>) => {
    work().then(() => load(), (e) => setError(messageOf(e)));
  };
  const answer: Answer = async (taskId, approvalId, decision, note) => {
    await api.answerApproval(taskId, approvalId, decision, note);
    await load();
  };
  const actions: TaskActions = {
    stop: (id) => run(() => api.stop(id)),
    cancel: (id) => run(() => api.cancel(id)),
    approve: (id) => run(() => api.approve(id)),
    reject: (id) => run(() => api.reject(id)),
    answer: (id, approvalId, decision) => run(() => api.answerApproval(id, approvalId, decision)),
  };
  const signOut = async () => {
    try {
      if (inPhoneApp()) return void (await phoneApp.signOut());
      await api.logout();
      setNeedsLogin(true);
    } catch (e) {
      setError(messageOf(e));
    }
  };

  if (needsLogin && inPhoneApp()) return <SignedOutInApp />;
  if (needsLogin) return <Login onDone={() => { setError(""); setNeedsLogin(false); }} />;

  const approvals = pendingApprovals([...details.values()]);
  const reviews = summaries.filter((task) => task.status === "awaiting_approval");
  const followedTask = route.taskId ? details.get(route.taskId) : undefined;
  const waiting = approvals.length + reviews.length;

  return (
    <div className="phone-app">
      <header className="phone-header">
        <a className="phone-brand" href="#phone"><img src="/icon.svg" width="28" height="28" alt="" />{info?.name ?? ""}</a>
        <div className="phone-actions">
          <NotificationsToggle onError={showError} />
          {info?.auth === "token" && <button className="ghost" onClick={() => void signOut()}>Sign out</button>}
        </div>
      </header>
      <nav className="phone-tabs" aria-label="Phone views">
        {TABS.map((tab) => (
          <a key={tab.view} href={tab.hash} aria-current={route.view === tab.view && !route.taskId ? "page" : undefined}>
            {tab.label}{tab.view === "approvals" && waiting > 0 ? ` (${waiting})` : ""}
          </a>
        ))}
      </nav>
      {error && <p className="phone-error" role="alert">{error} <button className="ghost" onClick={() => void load()}>Retry</button></p>}
      <main className="phone-main">
        {route.taskId ? (
          <>
            <a href="#phone/follow">Back to tasks</a>
            {followedTask ? <TaskView key={followedTask.id} task={followedTask} actions={actions} /> : <p className="muted">Loading the task…</p>}
          </>
        ) : route.view === "ask" ? (
          <AskView onStarted={(task) => { location.hash = taskLink(task.id); }} onError={showError} />
        ) : route.view === "follow" ? (
          <FollowView tasks={summaries} />
        ) : route.view === "runs" ? (
          <section><h1>Runs</h1><RunsView skin="phone" fail={failView} /></section>
        ) : route.view === "watchers" ? (
          <section><h1>Watchers</h1><WatchersView skin="phone" fail={failView} /></section>
        ) : (
          <ApprovalsView approvals={approvals} reviews={reviews} answer={answer} />
        )}
      </main>
      <footer className="phone-footer">{inPhoneApp() ? <ShareLinkOpener onError={showError} /> : <a href="#">Desktop view</a>}</footer>
    </div>
  );
}
