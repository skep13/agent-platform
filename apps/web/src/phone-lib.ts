import type { Task, TaskEvent, TaskStatus, TaskSummary } from "./api";

export type PhoneView = "approvals" | "ask" | "follow" | "runs" | "watchers";
export type PendingApproval = { task: Task; approval: Extract<TaskEvent, { type: "approval" }> };

const ACTIVE: TaskStatus[] = ["queued", "running"];
const TASK_LINK = /^#phone\/task\/([A-Za-z0-9-]{1,100})$/;
const VIEW_LINK: Record<string, PhoneView> = { "#phone": "approvals", "#phone/ask": "ask", "#phone/follow": "follow", "#phone/runs": "runs", "#phone/watchers": "watchers" };

const SIGN_IN_LINK = /^#login=([^&]+)(&view=phone)?$/;

export function signInLink(hash: string): { token: string; next: string } | null {
  const found = SIGN_IN_LINK.exec(hash);
  return found ? { token: decodeURIComponent(found[1]!), next: found[2] ? "#phone" : "" } : null;
}

export function takeSignInLink(page: { location: Pick<Location, "hash" | "pathname" | "search">; history: Pick<History, "replaceState"> }): string | null {
  const { hash, pathname, search } = page.location;
  const given = signInLink(hash);
  if (!given) return null;
  page.history.replaceState(null, "", pathname + search + given.next);
  return given.token;
}

export function reloadOnSignInLink(page: Pick<Window, "addEventListener"> & { location: Pick<Location, "hash" | "reload"> }): void {
  page.addEventListener("hashchange", () => {
    if (signInLink(page.location.hash) || PAIR_LINK.test(page.location.hash)) page.location.reload();
  });
}

const PAIR_LINK = /^#pair=([0-9A-Za-z-]{10,20})$/;
/** Ten letters and digits, however they were spaced. An owner token is far longer. */
export const isPairingCode = (typed: string): boolean => /^[0-9a-z]{10}$/i.test(typed.replace(/[\s-]/g, ""));

/** The code from a scanned link, taken out of the address so it isn't kept in the history. */
export function takePairLink(page: { location: Pick<Location, "hash" | "pathname" | "search">; history: Pick<History, "replaceState"> }): string | null {
  const code = PAIR_LINK.exec(page.location.hash)?.[1] ?? null;
  if (code) page.history.replaceState(null, "", page.location.pathname + page.location.search);
  return code;
}

export const isPhoneRoute = (hash: string): boolean => hash === "#phone" || hash.startsWith("#phone/");

export const isActive = (status: TaskStatus): boolean => ACTIVE.includes(status);

export function pendingApprovals(tasks: Task[]): PendingApproval[] {
  return tasks.flatMap((task) => {
    if (!isActive(task.status)) return [];
    const answered = new Set(task.events.flatMap((event) => (event.type === "approval_answer" ? [event.id] : [])));
    return task.events.flatMap((event) => (event.type === "approval" && !answered.has(event.id) ? [{ task, approval: event }] : []));
  });
}

export function phoneRoute(hash: string): { view: PhoneView; taskId: string | null } {
  const taskId = TASK_LINK.exec(hash)?.[1] ?? null;
  if (taskId) return { view: "follow", taskId };
  return { view: VIEW_LINK[hash] ?? "approvals", taskId: null };
}

export function detailsToLoad(tasks: TaskSummary[], followed: string | null): string[] {
  const active = tasks.filter((task) => isActive(task.status)).map((task) => task.id);
  return followed && tasks.some((task) => task.id === followed) && !active.includes(followed) ? [...active, followed] : active;
}

export function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
