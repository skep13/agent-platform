import { mayReceive, type ChatMessage, type DataLevel } from "@agent-platform/registry";
import { maskMessages } from "./mask.js";
import type { AgentMessage } from "./turns.js";

interface Receiver {
  data: DataLevel;
}

export const OTHER_WORK_LEFT_OUT = "[Left out: this came from the owner's other chats, notes or scheduled jobs, which stay on their machine.]";

const READS_OTHER_WORK = new Set(["search_chats", "list_jobs", "forget", "remember"]);
const RESULT_AS_TEXT = /^Result of ([\w.-]+) \((?:ok|error)\):\n/;

export function withoutOtherWork<M extends AgentMessage | ChatMessage>(messages: M[]): M[] {
  const toolOfCall = new Map<string, string>();
  return messages.map((message) => {
    if ("toolCalls" in message) for (const call of message.toolCalls) toolOfCall.set(call.id, call.name);
    const toolCallId = "toolCallId" in message ? message.toolCallId : undefined;
    const asText = message.role === "user" ? RESULT_AS_TEXT.exec(message.content) : null;
    const tool = toolCallId === undefined ? asText?.[1] : toolOfCall.get(toolCallId);
    return tool !== undefined && READS_OTHER_WORK.has(tool) ? { ...message, content: `${asText?.[0] ?? ""}${OTHER_WORK_LEFT_OUT}` } : message;
  });
}

function withNotesFor<M extends AgentMessage | ChatMessage>(receiver: Receiver, message: M): M {
  if (!("notes" in message) || !message.notes) return message;
  const { notes, ...rest } = message;
  if (!mayReceive(receiver.data, notes.level)) return rest as M;
  return { ...rest, content: `${message.content}\n\n${notes.text}` } as M;
}

export function outgoingMessages<M extends AgentMessage | ChatMessage>(receiver: Receiver, jobLevel: DataLevel, messages: M[]): M[] {
  const ofThisJob = mayReceive(receiver.data, jobLevel) ? messages : withoutOtherWork(messages);
  const allowed = ofThisJob.map((message) => withNotesFor(receiver, message));
  return receiver.data === "local-only" ? allowed : maskMessages(allowed);
}
