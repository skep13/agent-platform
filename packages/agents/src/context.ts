import { withoutOtherWork } from "./outgoing.js";
import type { AgentMessage } from "./turns.js";

/** A rough token count: about 3.5 characters a token for English and code. Good enough to decide when to compact. */
export function estimateTokens(messages: AgentMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content ?? "").length + 16;
    if ("notes" in m && m.notes) chars += m.notes.text.length;
    if (m.role === "assistant" && "toolCalls" in m) for (const c of m.toolCalls) chars += c.name.length + c.arguments.length;
  }
  return Math.ceil(chars / 3.5);
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function transcript(messages: AgentMessage[]): string {
  return messages
    .map((m) => {
      if (m.role === "tool") return `[tool result] ${clip(m.content, 400)}`;
      if (m.role === "assistant" && "toolCalls" in m) {
        const calls = m.toolCalls.map((c) => `${c.name}(${clip(c.arguments, 200)})`).join("; ");
        return `[assistant] ${clip(m.content ?? "", 600)} ${calls ? `calls: ${calls}` : ""}`.trim();
      }
      return `[${m.role}] ${clip(m.content ?? "", 1200)}`;
    })
    .join("\n");
}

export const SUMMARY_PREFIX = "[Summary of the earlier conversation, kept to save space]\n";

/**
 * Replaces the older part of a conversation with a summary written by the model. The system
 * message and the most recent turns stay as they are. Returns null when there is nothing worth
 * summarising. A cut never lands between a tool call and its result.
 */
export async function compactMessages(
  messages: AgentMessage[],
  summarize: (transcript: string) => Promise<string>,
  keepRecent = 8,
  /** Said again after the summary, word for word: what must not be lost in the retelling. */
  pinned = "",
): Promise<AgentMessage[] | null> {
  let cut = messages.length - keepRecent;
  while (cut > 1 && messages[cut]?.role === "tool") cut--;
  if (cut <= 1) return null;
  const middle = messages.slice(1, cut);
  const summary = (await summarize(transcript(withoutOtherWork(middle)))).trim();
  if (!summary) return null;
  return [messages[0]!, { role: "user", content: `${SUMMARY_PREFIX}${summary}${pinned ? `\n\n${pinned}` : ""}` }, ...messages.slice(cut)];
}

export const SUMMARY_INSTRUCTION =
  "Summarise this working session so it can continue from the summary alone. Keep: the goal, decisions made, files read or changed (with paths), commands run and their outcome, what is done, and what remains. Be specific and brief (under 300 words). Reply with the summary only.";
