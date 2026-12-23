import type { Share, ShareReach, ActionEntry, PullRequestStatus, QueueSnapshot, InnerEvent, Task, TaskDiff, TaskEvent, TaskSummary, TokenInfo, UploadInfo, Project } from "./types.js";

const uploadNote = (uploads: UploadInfo[] | undefined) => (uploads?.length ? ` (with ${uploads.map((u) => u.name).join(", ")})` : "");

const DRAFT_PREVIEW_LINES = 6;
const LIST_PROMPT_CHARS = 60;
const SHORT_ID_CHARS = 8;
const TIME_PAD = " ".repeat(10);
const NO_TIME = "--:--:--";
const UNKNOWN_DETAIL_CHARS = 200;

export const shortId = (id: string) => id.slice(0, SHORT_ID_CHARS);

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

export const shortRequest = (prompt: string) => cut(oneLine(prompt), LIST_PROMPT_CHARS);

export function formatTime(at: unknown): string {
  if (typeof at !== "string") return NO_TIME;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text.split("\n").map((line) => (line ? pad + line : line)).join("\n");
}

function preview(text: string): string {
  const lines = text.trimEnd().split("\n");
  if (lines.length <= DRAFT_PREVIEW_LINES) return lines.join("\n");
  const more = lines.length - DRAFT_PREVIEW_LINES;
  return `${lines.slice(0, DRAFT_PREVIEW_LINES).join("\n")}\n(${more} more ${more === 1 ? "line" : "lines"})`;
}

function describeUnknown(e: unknown): string {
  if (typeof e !== "object" || e === null) return `Unknown event ${cut(String(e), UNKNOWN_DETAIL_CHARS)}`;
  const { type, at, ...fields } = e as Record<string, unknown>;
  const detail = Object.keys(fields).length ? ` ${cut(JSON.stringify(fields), UNKNOWN_DETAIL_CHARS)}` : "";
  return `${typeof type === "string" ? type : "Unknown event"}${detail}`;
}

function describeInner(e: InnerEvent): string {
  switch (e.type) {
    case "assigned":
      return `${e.role === "worker" ? "Worker" : "Overseer"} ${e.model}`;
    case "output":
      return `Draft ${e.attempt} from ${e.model}\n${indent(preview(e.text), 2)}`;
    case "review":
      if (e.unread) return `${e.model}'s review could not be read, so the draft went ahead without one`;
      return e.verdict === "approve"
        ? `${e.model} approved the draft${e.notes ? `: ${oneLine(e.notes)}` : ""}`
        : `${e.model} asked for changes: ${oneLine(e.notes)}`;
    case "done":
      return `Finished\n${indent(preview(e.result), 2)}`;
    case "stopped":
      return "Stopped";
    case "skipped":
      return `${e.role === "worker" ? "Worker" : "Overseer"} ${e.model} skipped: ${oneLine(e.reason)}`;
    case "failed":
      return `Failed: ${e.error}`;
    default:
      return describeUnknown(e);
  }
}

function describe(e: TaskEvent): string {
  switch (e.type) {
    case "created":
      return `Request received: ${oneLine(e.prompt)}${uploadNote(e.uploads)}`;
    case "routed":
      return `Routed to ${e.skill}: ${e.reason} (${e.by ?? "keyword fallback"})`;
    case "plan":
      if (!e.split) return `Not split, one worker does it: ${e.reason}`;
      return `Split into ${e.subtasks.length} sub-tasks: ${e.reason}\n${indent(e.subtasks.map((s) => `${s.id}: ${s.title}`).join("\n"), 2)}`;
    case "subtask":
      return `  [${e.subtaskId}] ${describeInner(e.event)}`;
    case "combine":
      if (e.note) return `Combining fell back to the best draft available: ${e.note}`;
      return `Combining ${e.used.length} ${e.used.length === 1 ? "result" : "results"} by ${e.model}${e.failed.length ? ` (without ${e.failed.join(", ")}, which failed)` : ""}`;
    case "sandbox":
      return `Working in its own copy of the repository, on branch ${e.branch}`;
    case "tool": {
      const out = e.output.trim() ? `\n${indent(preview(e.output), 4)}` : "";
      return `  ${e.ok ? "ran" : "failed"}: ${e.call}${out}`;
    }
    case "diff":
      return e.files.length ? `Changes so far, ${e.files.length} ${e.files.length === 1 ? "file" : "files"}:\n${indent(e.files.join("\n"), 2)}` : "No files changed so far";
    case "preview":
      return `Showed a ${e.preview.kind}: ${oneLine(e.preview.title)} (on the task's page in the app)`;
    case "secret":
      return `Used the secret ${e.name}: ${oneLine(e.use)}`;
    case "browser":
      return e.phase === "page" ? `Browser: ${oneLine(e.title) || "a page"} at ${oneLine(e.address)}` : `The browser was closed: ${oneLine(e.reason)}`;
    case "approval":
      return `Needs your approval${e.tier === "publish" ? " (network or publish, asked every time)" : ""}: ${e.command}\n${indent(e.reason, 2)}`;
    case "approval_answer": {
      const who = e.by && e.by !== "owner" ? ` (${e.by})` : "";
      return (e.decision === "deny" ? "You said no to that command" : e.decision === "always" ? "You allowed that program for this task" : "You allowed that command once") + who;
    }
    case "applied":
      return describeApplied(e);
    case "requeued":
      return "The service restarted; the task is back in the queue";
    case "moved":
      return `Waited ${Math.max(1, Math.round(e.waitedSeconds / 60))} min for ${e.from}, so it moved to ${e.to}`;
    case "pull_request":
      return e.updated ? `Pushed ${e.branch} again to pull request #${e.number}: ${e.url}` : `Opened pull request #${e.number} on ${e.repo} (${e.branch} into ${e.base}): ${e.url}`;
    case "review_comments":
      return `Sent ${e.ids.length} review ${e.ids.length === 1 ? "comment" : "comments"} from GitHub to the worker`;
    case "container":
      return e.runtime
        ? `Commands run in a ${e.runtime} container of ${e.image} (network ${e.network ? "on" : "off"}, ${e.cpus} CPUs, ${e.memory} memory)`
        : e.notice ?? "No container runtime was found; commands run in the worktree only";
    case "subscription":
      return describeSubscription(e);
    case "budget":
      return describeBudget(e);
    case "message":
      return `You asked for changes: ${oneLine(e.note)}${uploadNote(e.uploads)}`;
    case "approved":
      return "Approved by you";
    case "rejected":
      return "Rejected by you";
    case "done":
      return "Finished, waiting for your approval";
    default:
      return describeInner(e);
  }
}

const BUDGET_LIMITS = { monthly: "monthly budget", daily: "daily budget", monthlyTokens: "monthly token limit", dailyTokens: "daily token limit", taskSpend: "spend budget", taskTokens: "token budget" } as const;

function describeBudget(e: Extract<TaskEvent, { type: "budget" }>): string {
  const isSpend = e.limit === "monthly" || e.limit === "daily" || e.limit === "taskSpend";
  const shown = (n: number) => (isSpend ? n.toFixed(2) : String(n));
  const what = `the ${BUDGET_LIMITS[e.limit]} for ${e.scope}: ${shown(e.used)} of ${shown(e.of)} used`;
  return e.phase === "reached" ? `Budget reached, ${what}; models it covers are stopped` : `Budget warning, ${what}`;
}

const ISOLATION_PLACE = { container: "a container", jail: "the jail", unsandboxed: "no sandbox" } as const;

function describeSubscription(e: Extract<TaskEvent, { type: "subscription" }>): string {
  const route = `${e.model} (${oneLine(e.routeLabel)})`;
  const usage = `${e.usage.hour} of ${e.usage.runsPerHour} runs this hour, ${e.usage.day} of ${e.usage.runsPerDay} today`;
  if (e.phase === "refused" || e.phase === "failed") return `${route} ${e.phase}: ${oneLine(e.reason ?? "no reason given")}`;
  const place = e.phase === "started" && e.isolation ? ` in ${ISOLATION_PLACE[e.isolation]}` : "";
  return `${route} ${e.phase}${place}: ${usage}`;
}

function describeApplied(e: Extract<TaskEvent, { type: "applied" }>): string {
  if (e.mode === "patch") return `Made a patch of ${e.branch}; the branch is kept`;
  if (!e.merged) return "Nothing to merge";
  if (e.mode === "ff") return `Fast-forwarded ${e.target ?? "the checked-out branch"} to ${e.branch}`;
  return `Merged ${e.branch} into ${e.target ?? "the repository"}`;
}

export function renderDiff(diff: TaskDiff): string {
  const base = diff.base ? ` against ${diff.base.slice(0, 12)}` : "";
  const when = diff.live ? "" : " (as last recorded on the timeline)";
  if (!diff.files.length) return `No changes on ${diff.branch}${base}${when}.`;
  const count = `${diff.files.length} ${diff.files.length === 1 ? "file" : "files"}`;
  return [`${count} changed on ${diff.branch}${base}${when}:`, ...diff.files.map((f) => `  ${f}`), "", diff.patch.trimEnd()].join("\n");
}

const CHECK_MARK: Record<PullRequestStatus["checks"][number]["state"], string> = { passing: "ok", failing: "FAILED", pending: "waiting", skipped: "skipped" };

export function renderPullRequest(pr: PullRequestStatus): string {
  const head = `Pull request #${pr.number} is ${pr.state}${pr.draft ? " (draft)" : ""}: ${pr.url}`;
  const ci = pr.ci === "none" ? "No CI checks yet." : `CI ${pr.ci}:`;
  const rows = pr.checks.map((c) => `  ${CHECK_MARK[c.state].padEnd(8)}${c.name}${c.url ? `  ${c.url}` : ""}`);
  return [head, ci, ...rows].join("\n");
}

const SECONDS_PER_MINUTE = 60;

function waitText(seconds: number | null): string {
  if (seconds === null) return "wait unknown";
  return seconds < SECONDS_PER_MINUTE ? `about ${seconds}s` : `about ${Math.round(seconds / SECONDS_PER_MINUTE)} min`;
}

function statusText(task: TaskSummary): string {
  const place = task.queue;
  if (task.status !== "queued" || !place || place.position === null) return task.status;
  return `queued, #${place.position} for ${place.model}, ${waitText(place.estimatedWaitSeconds)}`;
}

export function renderQueue(queue: QueueSnapshot): string {
  if (!queue.slots.length) return "Nothing is running or waiting.";
  const slots = queue.slots.map((s) => `${s.model}: ${s.running.length} of ${s.limit} slots in use${s.running.length ? ` (${s.running.map(shortId).join(", ")})` : ""}`);
  const waiting = queue.waiting.map((w) => `  #${w.position} ${shortId(w.id)} for ${w.model}, ${w.priority} priority, ${waitText(w.estimatedWaitSeconds)}`);
  return [...slots, ...(waiting.length ? ["Waiting:", ...waiting] : ["Nothing waiting."])].join("\n");
}

export function renderActions(actions: ActionEntry[]): string {
  if (!actions.length) return "Nothing in the log yet.";
  const rows = actions.map((a) => [`${a.at.slice(0, 10)} ${formatTime(a.at)}`, a.who, a.tier ?? "-", a.action, cut(oneLine(a.detail), LIST_PROMPT_CHARS), oneLine(a.result)]);
  const header = ["WHEN", "WHO", "TIER", "ACTION", "DETAIL", "RESULT"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

export function renderEvent(e: TaskEvent): string {
  const known = typeof e === "object" && e !== null;
  const lines = (known ? describe(e) : describeUnknown(e)).split("\n");
  const [first, ...rest] = lines;
  return [`${formatTime(known ? e.at : undefined)}  ${first}`, ...rest.map((l) => (l ? TIME_PAD + l : l))].join("\n");
}

export function renderResult(result: string): string {
  return `Result:\n${indent(result.trimEnd(), 2)}`;
}

export function renderList(tasks: TaskSummary[]): string {
  if (!tasks.length) return "No tasks.";
  const rows = tasks.map((t) => [shortId(t.id), statusText(t), t.skill ?? "-", `${t.createdAt.slice(0, 10)} ${formatTime(t.createdAt)}`, shortRequest(t.prompt)]);
  const header = ["ID", "STATUS", "SKILL", "CREATED", "REQUEST"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

export function renderProjects(projects: Project[]): string {
  if (!projects.length) return 'No projects. Make one with "annex project new <id>".';
  const rows = projects.map((p) => [p.id, p.data ?? "install", p.repo ?? "-", p.name]);
  const header = ["ID", "DATA", "REPO", "NAME"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

export function renderProject(project: Project): string {
  const rules = Object.entries(project.approvals).map(([action, who]) => `${action} ${who === "owner" ? "owner only" : "owner and granted tokens"}`);
  const budget = project.budget ? Object.entries(project.budget).map(([key, value]) => `${key} ${value}`).join(", ") : "";
  return [
    `Project ${project.id}: ${project.name}`,
    `Repository: ${project.repo ?? "any on the server's list"}`,
    `Data level: ${project.data ?? "the install's"}`,
    `Approvals: ${rules.join("; ")}`,
    ...(budget ? [`Budget: ${budget}`] : []),
    ...(project.tokens ? [`Granted tokens: ${project.tokens.length ? project.tokens.join(", ") : "none"}`] : []),
    ...(project.memory ? [`Notes folder: ${project.memory}`] : []),
  ].join("\n");
}

export function renderTokens(tokens: TokenInfo[]): string {
  const rows = tokens.map((t) => [t.name, `${t.createdAt.slice(0, 10)} ${formatTime(t.createdAt)}`]);
  const header = ["NAME", "CREATED"];
  const nameWidth = Math.max(header[0]!.length, ...rows.map((r) => r[0]!.length));
  return [header, ...rows].map(([name, created]) => `${name!.padEnd(nameWidth)}  ${created}`).join("\n");
}

export function renderTask(task: Task): string {
  const head = [
    `Task ${task.id}`,
    `Status: ${statusText(task)}${task.skill ? `, skill: ${task.skill}` : ""}`,
    `Request: ${oneLine(task.prompt)}`,
    "",
    ...task.events.map(renderEvent),
  ];
  return [...head, ...renderOutcome(task)].join("\n");
}

export function renderOutcome(task: Task): string[] {
  const lines = task.result === null ? [] : ["", renderResult(task.result)];
  return task.status === "awaiting_approval" ? [...lines, "", waitingHint(task.id)] : lines;
}

const waitingHint = (id: string) =>
  `Waiting for your approval. Run "annex approve ${shortId(id)}", or send a note with: annex message ${shortId(id)} "<note>"`;

export function renderShares(shares: Share[], reach: ShareReach): string {
  if (!shares.length) return "No share links.";
  const rows = shares.map(({ id, of, title, expires }) => `${id}  ends ${expires.slice(0, 10)}  ${"task" in of ? `task ${shortId(of.task)}` : `preview ${of.preview}`}  ${oneLine(title)}`);
  return [...rows, reach.note].join("\n");
}
