import { dayOf, folderName, type Summary } from "./chat-lib";

/** The two sides of the app: Chat, for talking and the shared files, and Code, for working on a project. */
export type Side = "chat" | "code";

/** Where a chat works says which side it is on, so old chats need no marking. */
export const sideOf = (repo: string, sharedFolder: string): Side => (repo === sharedFolder ? "chat" : "code");

/** A side chat comes right after the chat that started it, when that one is in the list. */
function underTheirs(list: Summary[]): Summary[] {
  const has = new Set(list.map((c) => c.id));
  return list.filter((c) => !c.from || !has.has(c.from)).flatMap((c) => [c, ...list.filter((s) => s.from === c.id)]);
}

/** One side's chats: Chat by day, Code by project, each in the order given (newest first). */
export function groupsOf(chats: Summary[], side: Side, sharedFolder: string): [string, Summary[]][] {
  const out = new Map<string, { title: string; list: Summary[] }>();
  for (const chat of chats) {
    if (sideOf(chat.repo, sharedFolder) !== side) continue;
    const [key, title] = side === "chat" ? [dayOf(chat.updated), dayOf(chat.updated)] : [chat.repo, folderName(chat.repo)];
    const group = out.get(key) ?? { title, list: [] };
    group.list.push(chat);
    out.set(key, group);
  }
  return [...out.values()].map(({ title, list }) => [title, underTheirs(list)]);
}
