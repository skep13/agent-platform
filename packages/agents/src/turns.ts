import type { ChatMessage, ProviderConfig, Usage } from "@agent-platform/registry";
import type { Thought } from "./thought.js";

/** The model server answered with an error status. */
export class ModelHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ModelHttpError";
  }
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** The arguments as the model wrote them: a JSON string, not yet checked. */
  arguments: string;
}

export type AgentMessage =
  | (ChatMessage & { thought?: Thought })
  | { role: "assistant"; content: string | null; toolCalls: ToolCall[]; thought?: Thought }
  | { role: "tool"; toolCallId: string; content: string };

export interface TurnRequest {
  onUsage?: (usage: Usage) => void;
  provider: ProviderConfig;
  model: string;
  messages: AgentMessage[];
  /** Left out when the model can't take tools; the agent then asks for JSON actions in text. */
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** When set, the reply is streamed and each piece of visible text goes here as it arrives. */
  onText?: (delta: string) => void;
  /** With `onText`: what the model says to itself first, where the server sends it. */
  onThinking?: (delta: string) => void;
}

export interface Turn {
  usage?: Usage;
  /** The reply hit the token limit, so its end is missing. */
  cut?: boolean;
  /** The model reasoned before this reply. */
  thought?: boolean;
  content: string;
  toolCalls: ToolCall[];
}

/** One model turn that may ask for tools. Swapped for a fake in tests. */
export type TurnFn = (req: TurnRequest) => Promise<Turn>;

/** The provider or model refused the `tools` field. The agent falls back to JSON actions. */
export class ToolsUnsupportedError extends Error {
  constructor(detail: string) {
    super(`This model does not accept tool calls: ${detail}`);
    this.name = "ToolsUnsupportedError";
  }
}
