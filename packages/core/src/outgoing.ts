import { mayReceive, type DataLevel } from "./data-policy.js";
import type { AgentMessage, ChatMessage } from "./llm.js";
import { maskMessages } from "./mask.js";

interface Receiver {
  data: DataLevel;
}

function withNotesFor<M extends AgentMessage | ChatMessage>(receiver: Receiver, message: M): M {
  if (!("notes" in message) || !message.notes) return message;
  const { notes, ...rest } = message;
  if (!mayReceive(receiver.data, notes.level)) return rest as M;
  return { ...rest, content: `${message.content}\n\n${notes.text}` } as M;
}

export function outgoingMessages<M extends AgentMessage | ChatMessage>(receiver: Receiver, messages: M[]): M[] {
  const allowed = messages.map((message) => withNotesFor(receiver, message));
  return receiver.data === "local-only" ? allowed : maskMessages(allowed);
}
