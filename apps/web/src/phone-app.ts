import { pendingApprovals } from "./phone-lib";
import type { Task, TaskSummary } from "./api";

type Invoke = (command: string, given?: Record<string, unknown>) => Promise<unknown>;
export type Notice = "approval" | "finished" | "failed";

const invoke = (): Invoke | undefined => (window as unknown as { __TAURI__?: { core?: { invoke: Invoke } } }).__TAURI__?.core?.invoke;

const phoneAppPage = (): { key: () => Promise<string> } | undefined => (window as unknown as { __ANNEX_PHONE_APP__?: { key: () => Promise<string> } }).__ANNEX_PHONE_APP__;

export const inPhoneApp = (): boolean => phoneAppPage() !== undefined && invoke() !== undefined;

const NO_PLAIN_HTTP = "default-src 'self' https: data: blob: ipc: http://ipc.localhost 'unsafe-inline'";

export function refusePlainHttpElsewhere(page: Pick<Document, "createElement"> & { head: Pick<HTMLHeadElement, "append"> }): void {
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = NO_PLAIN_HTTP;
  page.head.append(policy);
}

async function ask<T>(command: string, given?: Record<string, unknown>): Promise<T> {
  const call = invoke();
  const page = phoneAppPage();
  if (!call || !page) throw new Error("This works only in the phone app.");
  try {
    return (await call(command, { page: await page.key(), ...given })) as T;
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

export const phoneApp = {
  signOut: () => ask<unknown>("sign_out"),
  signInAgain: () => ask<unknown>("sign_in_again"),
  openShareLink: (link: string) => ask<unknown>("open_share_link", { link }),
  notificationsOn: () => ask<boolean>("notifications_on"),
  setNotifications: (wanted: boolean) => ask<unknown>("set_notifications", { wanted }),
  notify: (notice: Notice) => ask<unknown>("notify_task", { notice }),
};

const SIGN_IN_PAUSE_MS = 30_000;
const LAST_SIGN_IN = "annex-phone-signed-in-again";

export const maySignInAgain = (last: string | null, now: number): boolean => last === null || now - Number(last) >= SIGN_IN_PAUSE_MS;

export async function signInAgainOnce(): Promise<boolean> {
  if (!maySignInAgain(sessionStorage.getItem(LAST_SIGN_IN), Date.now())) return false;
  sessionStorage.setItem(LAST_SIGN_IN, String(Date.now()));
  await phoneApp.signInAgain();
  return true;
}

export interface Seen {
  approvals: Set<string>;
  statuses: Map<string, TaskSummary["status"]>;
}

export function seenIn(summaries: TaskSummary[], details: Task[]): Seen {
  return {
    approvals: new Set(pendingApprovals(details).map(({ task, approval }) => `${task.id}:${approval.id}`)),
    statuses: new Map(summaries.map((task) => [task.id, task.status])),
  };
}

export function noticesSince(before: Seen, now: Seen): Notice[] {
  const approvals = [...now.approvals].filter((key) => !before.approvals.has(key)).map((): Notice => "approval");
  const ended = [...now.statuses].flatMap(([id, status]): Notice[] => {
    if (before.statuses.get(id) === status) return [];
    if (status === "awaiting_approval" || status === "done") return ["finished"];
    return status === "failed" ? ["failed"] : [];
  });
  return [...approvals, ...ended];
}
