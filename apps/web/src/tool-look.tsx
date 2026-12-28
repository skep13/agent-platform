import type { ReactNode } from "react";

/** Line icons drawn on a 24-unit grid, 1.8 stroke, in the current text colour. */
const paths: Record<string, ReactNode> = {
  person: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6" /></>,
  refresh: <><path d="M4.5 10a8 8 0 0 1 14-3L20 9M20 4v5h-5" /><path d="M19.5 14a8 8 0 0 1-14 3L4 15M4 20v-5h5" /></>,
  settings: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.6" /><circle cx="8" cy="17" r="2.6" /></>,
  snow: <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5" />,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  pencil: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M12 15h5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.6 2.8 2.6 15.2 0 18M12 3c-2.6 2.8-2.6 15.2 0 18" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3" /></>,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" /></>,
  brain: <><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1z" /><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1" /></>,
  eraser: <><path d="M16 4l4 4-10 10H6l-2-2z" /><path d="M12 8l4 4M10 20h10" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19a2 2 0 0 1 2-2h13" /></>,
  spark: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  history: <><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7" /><path d="M4 4v4.7h4.7M12 8v4l3 2" /></>,
  plug: <><path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0z" /><path d="M12 16v5" /></>,
  compass: <><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></>,
  pointer: <path d="M6 3l12 7-5 1.5L10 17z" />,
  keyboard: <><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></>,
  hand: <><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11V6.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3 14.5a1.6 1.6 0 0 1 2.6-1.8L8 15" /></>,
  scroll: <><path d="M12 4v16M8 16l4 4 4-4M8 8l4-4 4 4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  beside: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></>,
  left: <path d="M15 5l-7 7 7 7" />,
  right: <path d="M9 5l7 7-7 7" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  shrink: <path d="M5 9l7 7 7-7" />,
  grow: <path d="M5 15l7-7 7 7" />,
  out: <path d="M8 16L18 6M10 6h8v8" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  again: <path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7M4 4v4.7h4.7" />,
  branch: <><circle cx="7" cy="6" r="2.2" /><circle cx="7" cy="18" r="2.2" /><circle cx="17" cy="8" r="2.2" /><path d="M7 8.2v7.6M17 10.2c0 3.4-4 3.3-7.6 4.9" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M4 7l8 6 8-6" /></>,
  picture: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M4 17l5-5 4 4 3-3 4 4" /><circle cx="15.5" cy="8.5" r="1.3" /></>,
  flag: <path d="M6 21V4M6 5h11l-2.5 4L17 13H6" />,
  eye: <><path d="M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  inbox: <><path d="M4 13l2.5-8h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M4 13h4.5l1.5 2.5h4l1.5-2.5H20" /></>,
  tool: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.5-.5-.5-2.5z" />,
};

export function Icon({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? paths.tool}
    </svg>
  );
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

type Look = { icon: string; doing: string; done: string };

/** The part of a step's input worth reading: the path in {"path":"src/queue.ts"}. The input may be cut short. */
export function plainArg(arg: string): string {
  if (!arg.trimStart().startsWith("{")) return arg;
  const keys = ["path", "command", "query", "url", "name", "pattern", "text", "file"];
  try {
    const input = JSON.parse(arg) as Record<string, unknown>;
    const value = keys.map((k) => input[k]).find((v) => typeof v === "string" && v) ?? Object.values(input).find((v) => typeof v === "string" && v);
    return typeof value === "string" ? value : "";
  } catch {
    const cut = new RegExp(`"(?:${keys.join("|")})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(arg);
    return cut?.[1]?.replace(/\\(["\\/])/g, "$1") ?? "";
  }
}

/** How a step reads in the chat: an icon, what it is doing, and what it did. */
export function toolLook(name: string, input: string): Look {
  if (name === "second" && input.startsWith("look: ")) {
    const [, tool = "", rest = ""] = /^look: (\S+)\s?([\s\S]*)$/.exec(input) ?? [];
    const look = toolLook(tool, rest);
    return { icon: look.icon, doing: `Second look: ${look.doing}`, done: `Second look: ${look.done}` };
  }
  const arg = plainArg(input);
  const a = arg ? ` ${arg}` : "";
  const q = arg ? ` "${arg}"` : "";
  switch (name) {
    case "read_file":
      return { icon: "file", doing: `Reading${a}`, done: `Read${a}` };
    case "list_files":
      return { icon: "folder", doing: `Looking in ${arg || "the folder"}`, done: `Looked in ${arg || "the folder"}` };
    case "write_file":
      return { icon: "pencil", doing: `Writing${a}`, done: `Wrote${a}` };
    case "edit_file":
      return { icon: "pencil", doing: `Editing${a}`, done: `Edited${a}` };
    case "run_command":
      return { icon: "terminal", doing: `Running${a}`, done: `Ran${a}` };
    case "check_command":
      return { icon: "terminal", doing: "Looking at a command in the background", done: "Looked at a command in the background" };
    case "search_text":
      return { icon: "search", doing: `Searching files for${q}`, done: `Searched files for${q}` };
    case "find_files":
      return { icon: "search", doing: `Finding files${a}`, done: `Found files${a}` };
    case "web_search":
      return { icon: "globe", doing: `Searching the web for${q}`, done: `Searched the web for${q}` };
    case "web_fetch":
      return { icon: "link", doing: `Reading ${host(arg)}`, done: `Read ${host(arg)}` };
    case "annex_tool":
      return arg ? { icon: "globe", doing: `Using Annex tool${a}`, done: `Used Annex tool${a}` } : { icon: "globe", doing: "Looking at Annex's tools", done: "Looked at Annex's tools" };
    case "annex_sandbox":
      return { icon: "terminal", doing: "Running it in Annex's sandbox", done: "Ran it in Annex's sandbox" };
    case "annex_desktop":
      return { icon: "globe", doing: "Checking it on Annex's desktop", done: "Checked it on Annex's desktop" };
    case "read_guide":
      return { icon: "book", doing: "Looking in the guide", done: "Looked in the guide" };
    case "todo_write":
      return { icon: "list", doing: "Updating the plan", done: "Updated the plan" };
    case "start_chat":
      return { icon: "spark", doing: `Starting a side chat${q}`, done: `Started a side chat${q}` };
    case "side_chats":
      return { icon: "history", doing: "Looking at its side chats", done: "Looked at its side chats" };
    case "watch_pull_request":
      return { icon: "link", doing: "Following a pull request", done: "Followed a pull request" };
    case "remember":
      return { icon: "brain", doing: "Remembering", done: `Remembered${q}` };
    case "forget":
      return { icon: "eraser", doing: "Forgetting", done: `Forgot notes with${q}` };
    case "search_chats":
      if (/^[a-z0-9]{4,}#\d+$/.test(input)) return { icon: "history", doing: "Opening an earlier chat", done: "Opened an earlier chat" };
      return arg ? { icon: "history", doing: `Searching earlier chats for${q}`, done: `Searched earlier chats for${q}` } : { icon: "history", doing: "Looking at the latest chats", done: "Looked at the latest chats" };
    case "use_skill":
      return { icon: "book", doing: `Loading skill${a}`, done: `Used skill${a}` };
    case "propose_skill":
      return { icon: "spark", doing: "Proposing a skill", done: `Proposed skill${a}` };
    case "improve_skill":
      return { icon: "spark", doing: "Suggesting a change to a skill", done: `Suggested a change to skill${a}` };
    case "schedule_job":
      return { icon: "clock", doing: "Setting up a job", done: `Set up job${q}` };
    case "list_jobs":
      return { icon: "clock", doing: "Checking jobs", done: "Checked jobs" };
    case "cancel_job":
      return { icon: "clock", doing: "Deleting a job", done: "Deleted a job" };
    case "browser_open":
      return { icon: "compass", doing: `Opening ${host(arg)}`, done: `Opened ${host(arg)}` };
    case "browser_read":
      return { icon: "file", doing: "Reading the page", done: "Read the page" };
    case "browser_click":
      return { icon: "pointer", doing: "Clicking", done: `Clicked${a}` };
    case "browser_type":
      return { icon: "keyboard", doing: "Typing", done: "Typed" };
    case "browser_scroll":
      return { icon: "scroll", doing: "Scrolling", done: "Scrolled" };
    case "browser_ask_owner":
      return { icon: "hand", doing: "Waiting for you in the browser", done: "You finished in the browser" };
    default:
      if (name.startsWith("mcp_")) return { icon: "plug", doing: `Using ${name.slice(4)}`, done: `Used ${name.slice(4)}` };
      return { icon: "tool", doing: `Using ${name}${a}`, done: `Used ${name}${a}` };
  }
}
