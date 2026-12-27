import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { Face, Mark, useLook } from "./look";
import { LookPanel } from "./look-panel";
import { ModelMenu } from "./model-menu";
import { AccountsPanel } from "./accounts-panel";
import { keepWay, keptWay, ModeMenu, wayOf, type Way } from "./mode-menu";
import { ModelsPanel } from "./models-panel";
import { FolderPicker, PlaceMenu, recentFolders, rememberFolder } from "./place";
import { UpdatesPanel } from "./updates-panel";
import { initialOf, YouPanel } from "./you-panel";
import { Settings, SETTINGS_PANELS, type SettingsPanel } from "./settings-panel";
import { InsidePanel } from "./inside-panel";
import { groupsOf, sideOf, type Side } from "./sides";
import { blocksOf, doingNow, Steps } from "./steps";
import { Icon } from "./tool-look";
import { Working } from "./working";
import { api, type Info, type Model } from "./api";
import { Answer, call, dayOf, Diff, folderName, linkedChat, sidesLine, size, stepsLine, Unauthorized, Wordmark, type Ask, type Line, type Proof, type SharedFile, type SideChat, type Summary } from "./chat-lib";
import { DiscordSetup, Memory, Messaging, Schedules, SecondLook, Skills, SkillsStore } from "./panels";
import { RunsView, WatchersView } from "./ops-panels";
import { Secrets } from "./secrets-panel";
import { BrowserView } from "./browser-view";
import { PreviewPane, type Preview } from "./preview-pane";
import { ComputerPanel } from "./computer-panel";
import { PullPanel, pullLine } from "./pull-panel";
import { PairPhone } from "./pair-phone";
import { notify } from "./notify";
import "./chat.css";

type Panel = SettingsPanel | "settings" | "files" | "folder" | "changes" | "preview" | "pull" | null;
const TITLES = { pull: "Pull request", computer: "Its own computer", settings: "Settings", you: "Your profile", look: "Your agent", updates: "Updates", preview: "Preview", files: "Shared files", folder: "Open a folder", changes: "Changes", models: "Models", accounts: "Accounts", memory: "Memory", skills: "Skills", store: "Skills store", inside: "Everything it uses", schedules: "Scheduled jobs", runs: "Training runs", watchers: "Watchers", phone: "Phone", telegram: "Telegram", discord: "Discord", secrets: "Secrets" };
const LIST_MS = 15_000;
const AWAY_MS = 10_000;
/** This page is the second chat, shown inside another one. It has no list of its own. */
const IS_BESIDE = window.parent !== window && new URLSearchParams(location.search).has("beside");
const pairingFailed = () => sessionStorage.getItem("pairing") === "failed";
interface Command {
  name: string;
  hint: string;
  /** Only does something where there is a copy to change: in Code, or a shared folder that is a repository. */
  changes?: true;
  /** Changes how much it may do. */
  acts?: true;
  run: (arg: string) => void | Promise<void>;
}

const IDEAS = [
  ["Summarise my files", "Read the shared files and summarise what each one is."],
  ["Find a problem", "Look through the shared files and tell me about anything that looks wrong."],
  ["Look something up", "Search the web and tell me, with where it came from: "],
];

const CODE_IDEAS = [
  ["Fix a bug", "Find and fix this bug, and look for the same mistake elsewhere: "],
  ["Add something", "Add this to the project, with tests: "],
  ["Explain the project", "Read the project and explain how it is put together."],
];

/** What a new install shows until chat can work: what is ready, what is missing, and the lines to add. */
function Setup({ name, online, again }: { name: string; online: number; again: () => Promise<void> }) {
  return (
    <div className="setup">
      <Mark />
      <h1>Choose a folder for {name} to work in</h1>
      <p>Chat needs a git repository to work in. {name} edits a copy of it, and your own files change only when you apply the result.</p>
      <ol>
        <li className={online ? "done" : ""}>
          <b>{online ? `${online} ${online === 1 ? "model is" : "models are"} online` : "No model is online yet"}</b>
          {!online && <span>Start your model server, then connect it in <b>Settings</b>, under <b>Models</b>.</span>}
        </li>
        <li>
          <b>Add the folder to config.yaml</b>
          <pre>{"tasks:\n  workspace: ~/code/my-project"}</pre>
          <span>It must be a git repository with at least one commit.</span>
        </li>
        <li>
          <b>Restart {name}</b>
          <span>Stop the core and start it again, then check here.</span>
        </li>
      </ol>
      <div className="setup-actions">
        <button className="primary" onClick={() => void again()}>Check again</button>
        <a href="#tasks">Ask a one-off question instead</a>
      </div>
    </div>
  );
}

export function Chat() {
  const [signedOut, setSignedOut] = useState(false);
  const [token, setToken] = useState("");
  const [chats, setChats] = useState<Summary[]>([]);
  const [files, setFiles] = useState<SharedFile[]>([]);
  const [folder, setFolder] = useState("");
  const folderRef = useRef(folder);
  const [you, setYou] = useState<{ name: string; callMe: string } | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [info, setInfo] = useState<Info | null>(null);
  /** What the owner calls the agent. */
  const { name } = useLook();
  // Notifications fire from the event stream, which is set up once, so they read the name through a ref.
  const nameRef = useRef(name);
  nameRef.current = name;
  // The name is fetched on its own too, so it shows even when the chats can't load.
  useEffect(() => {
    api.info().then(setInfo).catch(() => undefined);
  }, []);
  const [open, setOpen] = useState<Summary | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [changed, setChanged] = useState<string[]>([]);
  const [patch, setPatch] = useState("");
  const [proof, setProof] = useState<Proof | null>(null);
  const [text, setText] = useState(() => sessionStorage.getItem("draft") ?? ""); // a question carried over from the Help page
  useEffect(() => sessionStorage.removeItem("draft"), []);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [ways, setWays] = useState(() => ({ chat: keptWay("chat"), code: keptWay("code") }));
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState(false);
  /** The chat next to this one. */
  const [beside, setBeside] = useState<string | null>(null);
  const [palette, setPalette] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [newModel, setNewModel] = useState("");
  const [newEffort, setNewEffort] = useState<string | null>(null);
  /** Where the next chat works: "" is the shared folder, otherwise a folder's path. Remembered in this browser. */
  const [place, setPlace] = useState(() => localStorage.getItem("place") ?? "");
  const [repos, setRepos] = useState<{ name: string; path: string }[]>([]);
  const [folders, setFolders] = useState(recentFolders);
  /** Whether folders outside the list can be opened: only on the computer the core runs on. */
  const [canOpen, setCanOpen] = useState(false);
  /** Chat works on the shared files, Code on a project. Remembered in this browser. */
  const [side, setSide] = useState<Side>(() => (localStorage.getItem("side") === "code" ? "code" : "chat"));
  const picked = repos.some((r) => r.path === place) || (canOpen && folders.includes(place)) ? place : "";
  const chosen = side === "code" ? picked : "";
  const [page, setPage] = useState<{ url: string; title: string } | null>(null);
  const [browserWait, setBrowserWait] = useState<string | null>(null);
  /** The agent's own computer, once this chat uses it. */
  const [computer, setComputer] = useState<{ host: string; wait: string | null } | null>(null);
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const stream = useRef<EventSource | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stuck = useRef(true);
  /** Counts the chats opened, so a slow answer about one never lands on another opened since. */
  const opening = useRef(0);
  const sending = useRef(false);
  const working = useRef(false);
  working.current = open !== null && open.status !== "idle";

  const fail = useCallback((e: unknown) => {
    if (e instanceof Unauthorized) setSignedOut(true);
    else setNotice(e instanceof Error ? e.message : String(e));
  }, []);

  const refresh = useCallback(async () => {
    const [m, i] = await Promise.all([api.models(), api.info()]);
    setModels(m.models);
    setInfo(i);
    setSignedOut(false);
    // Chats need a project folder (tasks.workspace). Without one the core has no chat routes to call.
    if (i.chat === false) return;
    void call<{ name: string; callMe: string }>("/api/you").then(setYou, () => {});
    const [c, f] = await Promise.all([call<{ chats: Summary[] }>("/api/chats"), call<{ folder: string; files: SharedFile[] }>("/api/files")]);
    // A core that has no list of repositories still chats, on the shared folder.
    const r = await call<{ repos: { name: string; path: string }[]; folders?: boolean }>("/api/repos").catch(() => ({ repos: [], folders: false }));
    setRepos(r.repos);
    setCanOpen(r.folders === true);
    setChats(c.chats);
    setFiles(f.files);
    setFolder(f.folder);
    folderRef.current = f.folder;
  }, []);

  useEffect(() => {
    const linked = linkedChat(location.hash);
    refresh().then(() => (linked ? showLinked.current(linked) : undefined)).catch(fail);
    return () => stream.current?.close();
  }, [refresh, fail]);

  const showLinked = useRef<(id: string) => Promise<void> | undefined>(() => undefined);
  // Chats can be started and carried on from another device, so keep the list current while this page is in view.
  const showing = useRef<() => void>(() => undefined);
  useEffect(() => {
    let left = 0;
    const list = () => document.visibilityState === "visible" && void call<{ chats: Summary[] }>("/api/chats").then((c) => setChats(c.chats), () => undefined);
    const turned = () => {
      if (document.visibilityState !== "visible") return void (left = Date.now());
      list();
      // A phone cuts a hidden page's connection without telling it, so what came meanwhile is fetched again.
      if (left && Date.now() - left > AWAY_MS && matchMedia("(pointer: coarse)").matches) showing.current();
    };
    const every = setInterval(list, LIST_MS);
    document.addEventListener("visibilitychange", turned);
    return () => (clearInterval(every), document.removeEventListener("visibilitychange", turned));
  }, []);

  useEffect(() => {
    // Follow the answer only while the reader is at the bottom.
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [lines, ask]);

  useEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
  }, [text]);

  const loadDiff = useCallback(
    (id: string) =>
      call<{ files: string[]; patch: string; proof?: Proof | null }>(`/api/chats/${id}/diff`).then((d) => {
        setChanged(d.files);
        setPatch(d.patch);
        setProof(d.proof ?? null);
      }, fail),
    [fail],
  );

  const linesOf = (messages: { role: string; text: string; output?: string }[]) =>
    messages.map((m): Line => (m.role === "tool" ? { kind: "tool", text: m.text, output: m.output } : { kind: m.role === "user" ? "you" : "agent", text: m.text }));

  const keepSide = (to: Side) => {
    setSide(to);
    if (!IS_BESIDE) localStorage.setItem("side", to);
  };
  const turnTo = (to: Side) => {
    if (to === side) return;
    if (open) blank();
    keepSide(to);
  };

  const show = async (id: string) => {
    const mine = ++opening.current;
    stream.current?.close();
    setNotice("");
    setAsk(null);
    setChanged([]);
    setPatch("");
    setProof(null);
    setMenu(false);
    stuck.current = true;
    const view = await call<{ chat: Summary; messages: { role: string; text: string; output?: string }[]; since: number; previews?: Preview[] }>(`/api/chats/${id}`);
    if (mine !== opening.current) return;
    setOpen(view.chat);
    keepSide(sideOf(view.chat.repo, folderRef.current));
    setPreviews(view.previews ?? []);
    setPreviewId(null);
    setPanel((p) => (p === "preview" ? null : p));
    setLines(linesOf(view.messages));
    if (view.chat.branch) void loadDiff(id);
    setPage(null);
    setComputer(null);
    call<{ host: string; waiting: boolean }>(`/api/chats/${id}/computer`).then((c) => mine === opening.current && c.waiting && setComputer({ host: c.host, wait: "The agent is waiting for you on its computer." }), () => undefined);
    setBrowserWait(null);
    call<{ url: string; title: string; waiting: boolean }>(`/api/chats/${id}/browser`)
      .then((b) => mine !== opening.current ? undefined : (b.url && b.url !== "about:blank" ? setPage({ url: b.url, title: b.title }) : undefined, b.waiting ? setBrowserWait("The agent is waiting for you in the browser.") : undefined))
      .catch(() => undefined);
    const es = new EventSource(`/api/chats/${id}/events?since=${view.since}`);
    stream.current = es;
    let dropped = false;
    es.onerror = () => {
      dropped = true;
      // The browser tries again by itself after a lost connection, but not after a refusal: a restarted core has signed everyone out.
      if (es.readyState === EventSource.CLOSED) setTimeout(() => mine === opening.current && void show(id).catch(lost), 1000);
    };
    // Back after a drop: if the core restarted meanwhile, the work it was doing is over and nobody will say so.
    es.onopen = () => {
      if (!dropped) return;
      dropped = false;
      if (!working.current) return;
      call<{ chat: Summary; messages: { role: string; text: string; output?: string }[] }>(`/api/chats/${id}`).then((v) => {
        if (mine !== opening.current || v.chat.status !== "idle") return;
        setOpen(v.chat);
        setAsk(null);
        setLines(linesOf(v.messages));
      }, fail);
    };
    es.addEventListener("chat", (raw) => {
      const e = JSON.parse((raw as MessageEvent<string>).data);
      const add = (line: Line) => setLines((all) => [...all, line]);
      const patchOpen = (p: Partial<Summary>) => setOpen((o) => (o ? { ...o, ...p } : o));
      if (e.type === "user") (add({ kind: "you", text: e.text }), patchOpen({ last: null }));
      else if (e.type === "text")
        setLines((all) => (all.at(-1)?.kind === "agent" ? [...all.slice(0, -1), { kind: "agent", text: all.at(-1)!.text + e.delta }] : [...all, { kind: "agent", text: e.delta }]));
      else if (e.type === "step_start") add({ kind: "tool", text: e.call, running: true });
      else if (e.type === "step")
        setLines((all) => {
          // Finish the row that started this step, so it turns from "doing" to "done" in place.
          const i = all.findLastIndex((l) => l.kind === "tool" && l.running && l.text === e.call);
          const line: Line = { kind: "tool", text: e.call, output: e.output, ok: e.ok };
          return i === -1 ? [...all, line] : [...all.slice(0, i), line, ...all.slice(i + 1)];
        });
      else if (e.type === "browser") setPage({ url: e.url, title: e.title });
      else if (e.type === "browser_wait") (setBrowserWait(e.reason), setPage((p) => p ?? { url: "", title: "" }), void notify(`${nameRef.current} needs you in the browser`, e.reason));
      else if (e.type === "browser_back") setBrowserWait(null);
      else if (e.type === "computer") setComputer((c) => ({ host: e.host, wait: c?.wait ?? null }));
      else if (e.type === "computer_wait") (setComputer((c) => ({ host: c?.host ?? "", wait: e.reason })), void notify(`${nameRef.current} needs you on its computer`, e.reason));
      else if (e.type === "computer_back") setComputer((c) => c && { ...c, wait: null });
      else if (e.type === "approval") (setAsk(e), void notify(`${nameRef.current} is asking`, e.reason || e.command));
      else if (e.type === "approval_answer") setAsk(null);
      else if (e.type === "changes") void loadDiff(id);
      else if (e.type === "todo") patchOpen({ todos: e.items });
      else if (e.type === "preview") (setPreviews((all) => [...all.filter((p) => p.id !== e.preview.id), e.preview]), setPreviewId(e.preview.id), setPanel("preview"));
      else if (e.type === "secret") add({ kind: "note", text: `Used the secret ${e.name}: ${e.use}` });
      else if (e.type === "side") {
        const now: SideChat = { id: e.id, title: e.title, status: e.status };
        setOpen((o) => (o ? { ...o, sides: (o.sides ?? []).some((s) => s.id === now.id) ? o.sides!.map((s) => (s.id === now.id ? now : s)) : [...(o.sides ?? []), now] } : o));
        if (now.status === "waiting") void notify(`${now.title} needs you`, "A side chat is waiting for your answer.");
        refresh().catch(fail);
      } else if (e.type === "pull") patchOpen({ pull: e.pull ?? undefined });
      else if (e.type === "handoff") add({ kind: "note", text: `Handed off to job ${String(e.task).slice(0, 8)}: ${e.request}` });
      else if (e.type === "compact") add({ kind: "note", text: `Older messages summarised (about ${e.before} to ${e.after} tokens).` });
      else if (e.type === "error") (add({ kind: "note", text: e.message }), patchOpen({ last: e.facts ?? null }));
      else if (e.type === "notice") add({ kind: "note", text: e.text });
      else if (e.type === "done") {
        setLines((all) => all.map((l) => (l.kind === "tool" && l.running ? { ...l, running: false, ok: false } : l)));
        void notify(`${nameRef.current} finished`, e.summary || "Your answer is ready.");
        setLines((all) => (e.summary && all.at(-1)?.kind !== "agent" ? [...all, { kind: "agent", text: e.summary }] : all));
        if (e.stopReason === "stuck") add({ kind: "note", text: "Stopped because it kept repeating the same step." });
        if (e.stopReason === "max_turns") add({ kind: "note", text: 'Stopped after many steps. Say "continue" to go on.' });
        patchOpen({ last: e.facts ?? null });
        void loadDiff(id);
        call<{ chat: Summary }>(`/api/chats/${id}`).then((v) => patchOpen({ contextPct: v.chat.contextPct, title: v.chat.title }), fail);
        refresh().catch(fail);
      } else if (e.type === "status") patchOpen({ status: e.status });
      else if (e.type === "mode") patchOpen({ mode: e.mode, auto: e.auto === true });
      else if (e.type === "model") patchOpen({ model: e.model });
      else if (e.type === "effort") patchOpen({ effort: e.effort });
    });
  };

  showLinked.current = show;
  showing.current = () => open && void show(open.id).catch(lost);

  /** An open chat that is no longer there is closed, not left looking busy. */
  const lost = (e: unknown) => {
    if (!(e instanceof Unauthorized)) blank();
    fail(e);
  };

  const start = async (repo?: string) => {
    const newWay = ways[side];
    const made = await call<Summary>("/api/chats", { ...(repo ? { repo } : {}), ...(newModel ? { model: newModel } : {}) });
    let refused = "";
    if (newModel && newEffort) await call(`/api/chats/${made.id}/effort`, { effort: newEffort });
    if (made.canAct && newWay !== wayOf(made))
      await call(`/api/chats/${made.id}/mode`, { mode: newWay }).catch(async (e) => {
        // Only the owner may use Auto. Allow asks more, so it is safe to go on with. Read only is never skipped.
        if (newWay !== "auto") throw e;
        keepWay(side, "build");
        setWays({ ...ways, [side]: "build" });
        await call(`/api/chats/${made.id}/mode`, { mode: "build" });
        refused = `This session is in Allow: ${e instanceof Error ? e.message : String(e)}`;
      });
    await refresh();
    await show(made.id);
    if (refused) setNotice(refused);
    input.current?.focus();
    return made.id;
  };

  const blank = () => {
    opening.current++;
    stream.current?.close();
    setOpen(null);
    setLines([]);
    setAsk(null);
    setChanged([]);
    setNotice("");
    setMenu(false);
    input.current?.focus();
  };

  /** A chat stays where it started, so choosing another place begins a new one there. */
  const workIn = (path: string) => {
    if (open) blank();
    keepSide(path ? "code" : "chat");
    setPlace(path);
    localStorage.setItem("place", path);
    input.current?.focus();
  };
  const openFolder = (path: string) => {
    if (!repos.some((r) => r.path === path)) setFolders(rememberFolder(path));
    setPanel(null);
    workIn(path);
  };
  const browse = () => (canOpen ? setPanel("folder") : setNotice(`Folders can only be opened on the computer ${name} runs on.`));

  /** Asks the core again first: the proof on the page may be older than the files. */
  const apply = async () => {
    if (!open) return setNotice("Start a chat first.");
    try {
      const { proof: now } = await call<{ proof?: Proof | null }>(`/api/chats/${open.id}/diff`);
      if (now?.ask && !confirm(`${now.lines.join("\n")}\n\nApply anyway?`)) return;
    } catch (e) {
      return fail(e);
    }
    await act("apply", {}, "Applied.");
  };

  const act = async (action: string, body: unknown = {}, said = "") => {
    if (!open) return setNotice("Start a chat first.");
    try {
      setNotice("");
      await call(`/api/chats/${open.id}/${action}`, body);
      if (said) setNotice(said);
    } catch (e) {
      fail(e);
    }
  };

  const setWay = (way: Way) => {
    keepWay(side, way);
    setWays({ ...ways, [side]: way });
    if (open) void act("mode", { mode: way });
  };

  const setEffort = (effort: string | null) => (open ? act("effort", { effort }) : setNewEffort(effort));
  const setModel = (id: string) => (open ? act("model", { model: id }) : setNewModel(id));

  const remove = async (c: Summary) => {
    if (!confirm(`Delete "${c.title}" and its working copy? This cannot be undone.`)) return;
    await call(`/api/chats/${c.id}`, undefined, "DELETE").catch(fail);
    if (open?.id === c.id) blank();
    if (beside === c.id) setBeside(null);
    await refresh().catch(fail);
  };

  const all: Command[] = [
    { name: "new", hint: "Start a new chat", run: blank },
    { name: "code", hint: "New session on the project", run: () => start(chosen || undefined).then(() => undefined, fail) },
    { name: "plan", acts: true, hint: "Read only: no edits or commands", run: () => setWay("plan") },
    { name: "allow", acts: true, hint: "You approve each step that matters", run: () => setWay("build") },
    { name: "build", acts: true, hint: "The same as /allow", run: () => setWay("build") },
    { name: "auto", acts: true, hint: "Works alone for as long as it needs", run: () => setWay("auto") },
    { name: "model", hint: "Choose a model", run: (arg) => (arg ? setModel(arg) : setPanel("models")) },
    { name: "folder", hint: "Open a folder to work in", run: browse },
    { name: "files", hint: "Show shared files", run: () => setPanel("files") },
    { name: "diff", changes: true, hint: "Review changes", run: () => setPanel("changes") },
    { name: "apply", changes: true, hint: "Merge the changes", run: apply },
    { name: "watch", changes: true, hint: "Follow a pull request and fix failed checks", run: (arg) => (arg ? act("pull", { url: arg, fixes: true }) : setPanel("pull")) },
    { name: "undo", changes: true, hint: "Undo the last change", run: () => act("undo", {}, "Undone.") },
    { name: "discard", changes: true, hint: "Throw the changes away", run: () => (confirm("Throw away this chat's changes?") ? act("discard", {}, "Discarded.") : undefined) },
    { name: "compact", hint: "Summarise older messages", run: () => act("compact") },
    { name: "preview", hint: "Show what the agent made", run: () => setPanel("preview") },
    { name: "job", hint: "Hand this off to a queued job", run: (arg) => act("handoff", arg ? { request: arg } : {}, "Handed off to a job.") },
    { name: "learn", hint: "Keep how this was done as a skill", run: (arg) => act("messages", { text: `/learn ${arg}`.trim() }) },
    { name: "stop", hint: "Stop the agent", run: () => act("stop") },
    { name: "memory", hint: "What the agent remembers", run: () => setPanel("memory") },
    { name: "skills", hint: "Written how-tos", run: () => setPanel("skills") },
    { name: "schedule", hint: "Scheduled jobs", run: () => setPanel("schedules") },
    { name: "runs", hint: "Training runs", run: () => setPanel("runs") },
    { name: "watchers", hint: "Watchers and their alerts", run: () => setPanel("watchers") },
    { name: "secrets", hint: "Keys the agent can use but never see", run: () => setPanel("secrets") },
    { name: "telegram", hint: "Message the agent from your phone", run: () => setPanel("telegram") },
    { name: "discord", hint: "Approvals and results on Discord", run: () => setPanel("discord") },
    { name: "uses", hint: "What each chat is told, projects, connectors and keys", run: () => setPanel("inside") },
    { name: "store", hint: "More how-tos to add", run: () => setPanel("store") },
    { name: "phone", hint: "Approvals and tasks, laid out for a phone", run: () => void (location.hash = "phone") },
    { name: "pair", hint: "Use it from your phone", run: () => setPanel("phone") },
    { name: "accounts", hint: "Claude, ChatGPT and GitHub", run: () => setPanel("accounts") },
    { name: "profile", hint: "Your name, and how it should answer", run: () => setPanel("you") },
    { name: "look", hint: "Its name, picture and logo", run: () => setPanel("look") },
    { name: "update", hint: "Your version, and updating by itself", run: () => setPanel("updates") },
    { name: "settings", hint: "Models, memory, messages and the rest", run: () => setPanel("settings") },
    { name: "help", hint: "How to use everything", run: () => void (location.hash = "help") },
    { name: "tasks", hint: "Task board", run: () => void (location.hash = "tasks") },
  ];

  const canChange = open ? open.branch !== "" : side === "code";
  const needsProject = side === "code" && !open && !chosen;
  const canAct = open ? open.canAct : !needsProject;
  const commands = all.filter((c) => (canChange || !c.changes) && (canAct || !c.acts));

  const run = (c: Command, arg = "") => {
    setText("");
    setPalette(null);
    void c.run(arg);
  };

  const slash = /^\/(\S*)$/.exec(text);
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(text);
  const suggestions = slash
    ? commands.filter((c) => c.name.startsWith(slash[1]!)).map((c) => ({ key: `/${c.name}`, hint: c.hint, choose: () => run(c) }))
    : mention
      ? files
          .filter((f) => f.name.toLowerCase().includes(mention[1]!.toLowerCase()))
          .slice(0, 8)
          .map((f) => ({ key: `@${f.name}`, hint: size(f.size), choose: () => setText((t) => t.replace(/@[^\s@]*$/, `@${f.name} `)) }))
      : [];
  useEffect(() => setPick(0), [text]);

  const busy = open !== null && open.status !== "idle";
  /** The core runs but has no folder to chat in yet (tasks.workspace is not set). */
  const needsSetup = info?.chat === false;

  const send = async () => {
    const message = text.trim();
    if (!message || needsSetup || needsProject) return;
    const typed = /^\/(\S+)\s*(.*)$/.exec(message);
    if (typed && busy) return setNotice("Commands wait until it has finished. Plain messages reach it while it works.");
    if (typed) {
      const c = commands.find((x) => x.name === typed[1]);
      if (c) return run(c, typed[2]);
      return setNotice(all.some((x) => x.name === typed[1]) ? `/${typed[1]} is for changes to a project. Turn to Code for that.` : `No command /${typed[1]}. Type / to see them.`);
    }
    if (sending.current) return; // a second Enter before the first is through would send it twice
    sending.current = true;
    try {
      setNotice("");
      setText("");
      stuck.current = true;
      const id = open?.id ?? (await start(chosen || "shared"));
      await call(`/api/chats/${id}/messages`, { text: message, ...(busy ? { during: true } : {}) });
      sending.current = false;
      await refresh();
    } catch (e) {
      if (sending.current) setText((now) => (now ? `${message}\n${now}` : message));
      fail(e);
    } finally {
      sending.current = false;
    }
  };

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setPick((p) => (p + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        suggestions[pick]?.choose();
        return;
      }
      if (e.key === "Escape") return setText("");
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  useEffect(() => {
    const press = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPick(0);
        setPalette((p) => (p === null ? "" : null));
      } else if (e.key === "Escape") {
        setPalette(null);
        setPanel(null);
        setMenu(false);
      }
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  const upload = async (list: FileList) => {
    try {
      setNotice("");
      for (const file of Array.from(list)) {
        const res = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        if (res.status === 401) throw new Unauthorized();
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not add ${file.name}.`);
      }
      await refresh();
      setPanel("files");
    } catch (e) {
      fail(e);
    }
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    // A browser won't say where a dropped folder is, so it is chosen by hand. Uploading it would only make a copy.
    if ([...e.dataTransfer.items].some((i) => i.webkitGetAsEntry()?.isDirectory)) return browse();
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  };

  const groups = useMemo(() => {
    const found = chats.filter((c) => `${c.title} ${folderName(c.repo)}`.toLowerCase().includes(search.toLowerCase()));
    return groupsOf(found, side, folder);
  }, [chats, search, side, folder]);
  /** Work under way on the side that is not shown, so it isn't missed. */
  const busyElsewhere = chats.some((c) => c.status !== "idle" && sideOf(c.repo, folder) !== side);
  /** Code needs a project before anything can be asked. */

  if (signedOut)
    return (
      <form
        className="annex signin"
        onSubmit={(e) => {
          e.preventDefault();
          setNotice("");
          api.signIn(token.trim()).then(() => setToken("")).then(refresh).then(() => (open ? show(open.id).catch(lost) : undefined)).catch((err) => setNotice(err instanceof Error ? err.message : String(err)));
        }}
      >
        <Mark />
        <Wordmark name={name} />
        {["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) ? (
          <p>
            No need to type anything on this computer: run <code>annex open</code> in a terminal, or use the desktop app. Or paste your owner token.
          </p>
        ) : (
          <p>{pairingFailed() ? "That code has ended or was used. Make a new one" : "Enter the code"} from <b>Settings</b>, <b>Phone</b> on your computer, or your owner token.</p>
        )}
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus aria-label="Code or owner token" />
        <button type="submit" className="primary">Sign in</button>
        {notice && <p className="notice">{notice}</p>}
      </form>
    );

  const online = models.filter((m) => m.online);
  const current = open?.model ?? newModel;
  /** The shared folder has a path of its own, but it is shown by name. */
  const at = !open ? chosen : open.repo === folder ? "" : open.repo;
  const matches = commands.filter((c) => `${c.name} ${c.hint}`.toLowerCase().includes((palette ?? "").toLowerCase()));

  return (
    <div
      className={`annex app-chat ${panel ? "with-panel" : ""} ${panel === "preview" ? "with-preview" : ""} ${beside ? "with-beside" : ""} ${IS_BESIDE ? "is-beside" : ""} ${menu ? "menu-open" : ""} ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={drop}
    >
      <aside className="rail">
        <div className="rail-brand">
          <Mark /> <span>{name}</span>
        </div>
        <div className="sides" role="group" aria-label="Chat or Code">
          {(["chat", "code"] as const).map((s) => (
            <button key={s} aria-pressed={side === s} className={side === s ? "tc-on" : ""} onClick={() => turnTo(s)}>
              {s === "chat" ? "Chat" : "Code"}
              {busyElsewhere && side !== s && <span className="tool-dot tc-live" title="Working" />}
            </button>
          ))}
        </div>
        <button className="primary" onClick={blank}>＋ {side === "code" ? "New session" : "New chat"}</button>
        <input className="search" placeholder={side === "code" ? "Search sessions" : "Search chats"} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search chats" />
        <nav className="history">
          {groups.map(([day, list]) => (
            <section key={`${day} ${list[0]!.repo}`}>
              <h2>{day}</h2>
              {list.map((c) => (
                <div key={c.id} className={`row ${open?.id === c.id || beside === c.id ? "tc-on" : ""} ${c.from && list.some((p) => p.id === c.from) ? "of-other" : ""}`}>
                  <button className="row-open" onClick={() => show(c.id).catch(fail)}>
                    {c.status !== "idle" && <span className="tool-dot tc-live" />}
                    <span>{c.title}</span>
                    {side === "code" && <small>{dayOf(c.updated)}</small>}
                  </button>
                  {open && open.id !== c.id && (
                    <button className="row-delete row-beside" onClick={() => setBeside(beside === c.id ? null : c.id)} aria-label={`Show ${c.title} beside this one`} title="Show beside this one">◫</button>
                  )}
                  <button className="row-delete" onClick={() => void remove(c)} aria-label={`Delete ${c.title}`}>✕</button>
                </div>
              ))}
            </section>
          ))}
          {!groups.length && <p className="dim">{search ? "No match." : side === "code" ? "No sessions yet." : "No chats yet."}</p>}
        </nav>
        <div className="rail-links">
          <a href="#tasks"><Icon name="list" size={18} /> Tasks</a>
          <button onClick={() => (setPanel("files"), setMenu(false))}><Icon name="folder" size={18} /> Files <em>{files.length || ""}</em></button>
          <button onClick={() => (setPanel("settings"), setMenu(false))}>{initialOf(you) ? <span className="me-mark" aria-hidden="true">{initialOf(you)}</span> : <Icon name="settings" size={18} />} Settings</button>
        </div>
      </aside>

      <main className="tc-main">
        <header className="head">
          <button className="menu-button" onClick={() => setMenu(!menu)} aria-label="Chats">☰</button>
          <div className="head-title">
            <strong>{open?.title ?? (side === "code" ? "New session" : "New chat")}</strong>
            {open && <small>{folderName(open.repo)}{open.branch ? ` · ${open.branch}` : open.mode === "plan" ? " · read only" : ""}</small>}
          </div>
          {open && previews.length > 0 && panel !== "preview" && (
            <button className="chip" onClick={() => setPanel("preview")}>Preview{previews.length > 1 ? ` · ${previews.length}` : ""}</button>
          )}
          {open?.pull && panel !== "pull" && (
            <button className={`chip ${open.pull.state === "open" && open.pull.ci === "failing" ? "warm" : ""}`} onClick={() => setPanel("pull")}>{pullLine(open.pull)}</button>
          )}
          {open && changed.length > 0 && (
            <button className="chip warm" onClick={() => setPanel("changes")}>{changed.length} changed</button>
          )}
        </header>

        <div
          className="tc-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className="column">
            {!lines.length && needsSetup && <Setup name={name} online={online.length} again={() => refresh().catch(fail)} />}
            {!lines.length && !needsSetup && (
              <div className="tc-hello">
                <Mark />
                <Wordmark name={name} />
                {info && !online.length && (
                  <div className="found">
                    <span><b>No model is online</b><small>Connect one and you can start.</small></span>
                    <button className="primary" onClick={() => setPanel("models")}>Connect a model</button>
                  </div>
                )}
                {side === "code" ? (
                  <p>{chosen ? <>Working on <b>{folderName(chosen)}</b>. {name} edits a copy and shows what was tested before you apply it.</> : "Which project should we work on?"}</p>
                ) : (
                  <p>Drop files anywhere, then ask. Type <kbd>/</kbd> for commands and <kbd>@</kbd> to point at a file.</p>
                )}
                {needsProject && (
                  <div className="ideas projects">
                    {[...repos.filter((r) => r.path !== folder).map((r) => [r.path, r.name] as const), ...(canOpen ? folders.filter((f) => !repos.some((r) => r.path === f)).map((f) => [f, folderName(f)] as const) : [])].map(([path, title]) => (
                      <button key={path} onClick={() => workIn(path)}>
                        <b>{title}</b>
                        <small>{path}</small>
                      </button>
                    ))}
                    {canOpen && (
                      <button onClick={browse}>
                        <b>Open a folder…</b>
                        <small>It is used where it is. Editing needs a git repository.</small>
                      </button>
                    )}
                    {!canOpen && !repos.some((r) => r.path !== folder) && <p>Open a project on the computer {name} runs on, and it shows here.</p>}
                  </div>
                )}
                <div className="ideas" hidden={needsProject}>
                  {(side === "code" ? CODE_IDEAS : IDEAS).map(([title, prompt]) => (
                    <button key={title} onClick={() => (setText(prompt!), input.current?.focus())}>
                      <b>{title}</b>
                      <small>{prompt}</small>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {blocksOf(lines).map((b) =>
              "steps" in b ? (
                <Steps key={b.at} steps={b.steps} />
              ) : b.line.kind === "agent" ? (
                <div key={b.at} className="agent">
                  <Face />
                  <Answer text={b.line.text} />
                </div>
              ) : (
                <div key={b.at} className={b.line.kind === "note" && b.line.good ? "note good" : b.line.kind}>{b.line.text}</div>
              ),
            )}
            {ask && (
              <div className="ask">
                <h3>
                  {/^search /.test(ask.command) ? "The agent wants to search the web" : /^fetch /.test(ask.command) ? "The agent wants to read a web page" : /^open /.test(ask.command) ? "The agent wants to open a site in its browser" : /^schedule /.test(ask.command) ? "The agent wants to set up a job" : /^start chat:/.test(ask.command) ? "The agent wants to start another chat" : /^computer:/.test(ask.command) ? "The agent wants to use its own computer" : /^watch https:/.test(ask.command) ? "The agent wants to follow a pull request" : /^annex:/.test(ask.command) ? "The agent wants to send this to Annex" : "The agent wants to run a command"}
                </h3>
                <pre>{ask.command}</pre>
                <p className="dim">{ask.reason}</p>
                <button className="primary" onClick={() => act(`approvals/${ask.id}`, { decision: "once" })}>Allow once</button>
                {!/^(schedule |annex:|start chat:|watch https:|computer:)/.test(ask.command) && <button onClick={() => act(`approvals/${ask.id}`, { decision: "always" })}>Always allow</button>}
                <button className="tc-danger" onClick={() => act(`approvals/${ask.id}`, { decision: "deny" })}>Deny</button>
              </div>
            )}
            {!busy && open?.last && <p className={`turn-facts${open.last.isOpen ? " open" : ""}`}>{open.last.parts.join(" · ")}</p>}
            {busy && !ask && (
              <Working key={`${open.id} ${lines.length} ${lines.at(-1)?.text.length ?? 0}`} doing={doingNow(lines)} />
            )}
          </div>
        </div>

        <div className="dock">
          <div className="column">
            {notice && (
              <p className="notice" role="status" onClick={() => setNotice("")}>{notice}</p>
            )}
            {open && computer && <BrowserView of="computer" key={`${open.id}-computer`} chat={open.id} page={{ url: "", title: `Its own computer, ${computer.host}` }} waiting={computer.wait} onClose={() => setComputer(null)} fail={fail} />}
            {open && page && <BrowserView chat={open.id} page={page} waiting={browserWait} onClose={() => setPage(null)} fail={fail} />}
            {open && (open.sides?.length ?? 0) > 0 && (
              <details className="todos" open={open.sides!.some((s) => s.status !== "idle")}>
                <summary>{sidesLine(open.sides!)}</summary>
                <ul className="side-chats">
                  {open.sides!.map((s) => (
                    <li key={s.id}>
                      <button onClick={() => (IS_BESIDE || matchMedia("(max-width: 1000px)").matches ? void show(s.id).catch(fail) : setBeside(s.id))}>
                        {s.status !== "idle" && <span className="tool-dot tc-live" />}
                        {s.title} <small>{{ idle: "done", running: "working", waiting: "needs you" }[s.status]}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {open && open.todos.length > 0 && (
              <details className="todos" open={busy}>
                <summary>{stepsLine(open.todos)}</summary>
                <ul>
                  {open.todos.map((t, i) => (
                    <li key={i} className={t.status}>{t.text}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="tc-composer">
              {suggestions.length > 0 && (
                <ul className="suggest">
                  {suggestions.map((s, i) => (
                    <li key={s.key}>
                      <button className={i === pick ? "tc-on" : ""} onMouseDown={(e) => (e.preventDefault(), s.choose())}>
                        <b>{s.key}</b> <span>{s.hint}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <textarea ref={input} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys} placeholder={needsSetup ? "Chat starts once a folder is set" : needsProject ? "Choose a project first" : busy ? `Add something while ${name} works` : `Message ${name}`} disabled={needsSetup || needsProject} aria-label="Message" />
              <div className="composer-row">
                <label className="chip">
                  ＋<span className="wide-only"> Files</span>
                  <input type="file" aria-label="Add files" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
                </label>
                {side === "code" && <PlaceMenu place={at} repos={repos} folders={folders} canOpen={canOpen} disabled={busy || needsSetup} pick={workIn} browse={browse} />}
                <ModelMenu models={online} current={current} pct={open?.contextPct} automatic={!open} disabled={busy} effort={(open ? open.effort : newEffort) ?? null} setEffort={(e) => void setEffort(e)} pick={(id) => void setModel(id)} manage={() => setPanel("models")} />
                {(open ? open.canAct : !needsProject) && <ModeMenu way={open ? wayOf(open) : ways[side]} disabled={busy} pick={setWay} />}
                <span className="spacer" />
                {busy && text.trim() && (
                  <button className="send" onClick={() => void send()} aria-label="Send while it works">↑</button>
                )}
                {busy ? (
                  <button className="send stop" onClick={() => act("stop")} aria-label="Stop">■</button>
                ) : (
                  <button className="send" disabled={!text.trim()} onClick={() => void send()} aria-label="Send">↑</button>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {beside && (
        <section className="beside" aria-label="Second chat">
          <iframe key={beside} src={`/?beside#chat/${beside}`} title="Second chat" />
          <button className="beside-close" onClick={() => setBeside(null)} aria-label="Close the second chat">✕</button>
        </section>
      )}
      {panel && (
        <aside className="drawer">
          <header>
            {(SETTINGS_PANELS as readonly string[]).includes(panel) && <button className="back" onClick={() => setPanel("settings")}>‹ Settings</button>}
            <h2>{TITLES[panel]}</h2>
            <button onClick={() => setPanel(null)} aria-label="Close">✕</button>
          </header>
          {panel === "settings" && <Settings online={online.length} you={you?.callMe || you?.name || ""} open={setPanel} commands={() => setPalette("")} secondLook={<SecondLook fail={fail} />} />}
          {panel === "you" && <YouPanel fail={fail} saved={setYou} />}
          {panel === "look" && <LookPanel fail={fail} />}
          {panel === "updates" && <UpdatesPanel fail={fail} />}
          {panel === "preview" && <PreviewPane previews={previews} current={previewId} pick={setPreviewId} />}
          {panel === "memory" && <Memory fail={fail} />}
          {panel === "skills" && <Skills fail={fail} use={(name) => (setText(`Use the ${name} skill. `), setPanel(null), input.current?.focus())} />}
          {panel === "store" && <SkillsStore fail={fail} />}
          {panel === "inside" && <InsidePanel open={setPanel} fail={fail} />}
          {panel === "schedules" && <Schedules fail={fail} show={(id) => (setPanel(null), void refresh().then(() => show(id)).catch(fail))} />}
          {panel === "runs" && <RunsView skin="desktop" fail={fail} />}
          {panel === "watchers" && <WatchersView skin="desktop" fail={fail} />}
          {panel === "secrets" && <Secrets />}
          {panel === "phone" && <PairPhone />}
          {panel === "telegram" && <Messaging fail={fail} />}
          {panel === "discord" && <DiscordSetup fail={fail} />}
          {panel === "files" && (
            <>
              <label className="drop">
                Drop files here or choose them
                <input type="file" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
              </label>
              <ul>
                {files.map((f) => (
                  <li key={f.name}>
                    <button onClick={() => (setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${f.name} `), input.current?.focus())}>
                      <span>{f.name}</span>
                      <small>{size(f.size)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {panel === "pull" && <PullPanel pull={open?.pull} name={name} set={(body) => void act("pull", body)} />}
          {panel === "folder" && <FolderPicker from={at} open={openFolder} fail={fail} />}
          {panel === "changes" &&
            (changed.length ? (
              <>
                <div className="actions">
                  <button className="primary" disabled={busy} onClick={() => void apply()}>{open?.from ? "Apply to main chat" : "Apply"}</button>
                  <button disabled={busy} onClick={() => act("undo", {}, "Undone.")}>Undo last</button>
                  <button className="tc-danger" disabled={busy} onClick={() => confirm("Throw away this chat's changes?") && void act("discard", {}, "Discarded.")}>Discard</button>
                </div>
                {proof && (
                  <ul className={`proof${proof.ask ? " open" : ""}`}>
                    {proof.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
                <ul className="changed">
                  {changed.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                <Diff patch={patch} />
              </>
            ) : (
              <p className="dim">No changes in this chat. Your project is only touched when you apply.</p>
            ))}
          {panel === "computer" && <ComputerPanel name={name} fail={fail} />}
          {panel === "accounts" && <AccountsPanel here={canOpen} changed={() => void refresh().catch(fail)} fail={fail} />}
          {panel === "models" && <ModelsPanel models={online} current={current} busy={busy} pick={(id) => void setModel(id)} accounts={() => setPanel("accounts")} changed={() => void refresh().catch(fail)} fail={fail} />}
        </aside>
      )}

      {palette !== null && (
        <div className="scrim" onClick={() => setPalette(null)}>
          <div className="palette" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Commands">
            <input
              autoFocus
              placeholder="Search commands"
              value={palette}
              onChange={(e) => (setPalette(e.target.value), setPick(0))}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setPick((p) => (p + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % Math.max(1, matches.length));
                } else if (e.key === "Enter" && matches[pick]) run(matches[pick]);
              }}
            />
            {matches.map((c, i) => (
              <button key={c.name} className={i === pick ? "tc-on" : ""} onClick={() => run(c)}>
                <b>/{c.name}</b> <span>{c.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
