import type { DataLevel } from "./data-policy.js";
import type { ProviderConfig } from "./models.js";

export interface ImageInput {
  mediaType: string;
  base64: string;
}

export interface LevelledNotes {
  text: string;
  level: DataLevel;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: ImageInput[];
  notes?: LevelledNotes;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ChatRequest {
  onUsage?: (usage: Usage) => void;
  provider: ProviderConfig;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Ask for a JSON object (OpenAI response_format). Small models need this to stay on format. */
  json?: boolean;
}

/** Anything that can answer a chat request. Swapped for a fake in tests. */
export type ChatFn = (req: ChatRequest) => Promise<string>;
