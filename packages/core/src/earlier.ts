import { HARNESS_MARK, parseArgs } from "./agent.js";
import { SUMMARY_PREFIX } from "./context.js";
import type { AgentMessage } from "./llm.js";

/**
 * What a chat said before that part was summarised to save room. The model works on from the summary; this
 * is what the owner still reads, and what `search_chats` can find again. It is never sent to a model by itself.
 */

const MAX_CHARS = 300_000;
const TOOL_RESULT_CHARS = 1_500;
const ARGUMENT_CHARS = 300;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

function shortArguments(raw: string): string {
  if (raw.length <= ARGUMENT_CHARS) return raw;
  const parsed = parseArgs(raw);
  if ("error" in parsed) return "{}";
  return JSON.stringify(Object.fromEntries(Object.entries(parsed.args).map(([k, v]) => [k, typeof v === "string" ? clip(v, ARGUMENT_CHARS) : v])));
}

function slim(m: AgentMessage): AgentMessage {
  if (m.role === "tool") return { ...m, content: clip(m.content, TOOL_RESULT_CHARS) };
  const thought = "thought" in m && m.thought ? { thought: { ...m.thought, text: clip(m.thought.text, TOOL_RESULT_CHARS) } } : {};
  if (m.role === "assistant" && "toolCalls" in m) return { ...m, ...thought, toolCalls: m.toolCalls.map((c) => ({ ...c, arguments: shortArguments(c.arguments) })) };
  return { role: m.role, content: m.content ?? "", ...thought } as AgentMessage;
}

const sizeOf = (m: AgentMessage): number => (m.content?.length ?? 0) + ("thought" in m ? (m.thought?.text.length ?? 0) : 0) + ("toolCalls" in m ? m.toolCalls.reduce((n, c) => n + c.arguments.length, 0) : 0);

/** Adds what a summary just replaced. The oldest goes first once there is too much to keep. */
export function addEarlier(earlier: AgentMessage[], forgotten: AgentMessage[]): AgentMessage[] {
  const said = forgotten.filter((m) => m.role !== "system" && !(m.role === "user" && (m.content.startsWith(HARNESS_MARK) || (earlier.length > 0 && isSummary(m)))));
  const all = [...earlier, ...said.map(slim)];
  let size = all.reduce((n, m) => n + sizeOf(m), 0);
  let from = 0;
  while (from < all.length && (size > MAX_CHARS || (from > 0 && all[from]!.role === "tool"))) size -= sizeOf(all[from++]!);
  return all.slice(from);
}

const isSummary = (m: AgentMessage): boolean => m.role === "user" && m.content.startsWith(SUMMARY_PREFIX);

/** The whole chat, in order. The summary is left out where the messages it stands for are there. */
export function wholeChat(chat: { earlier?: AgentMessage[]; history: AgentMessage[] }): AgentMessage[] {
  return chat.earlier?.length ? [...chat.earlier, ...chat.history.filter((m) => !isSummary(m))] : chat.history;
}
