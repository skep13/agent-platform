import { estimateTokens } from "./context.js";
import { ToolsUnsupportedError, type AgentMessage, type ToolSpec } from "./llm.js";
import { codeOf, statusOf } from "./provider-down.js";

const NEVER_REACHED = /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$/;
const REQUEST_TIMEOUT = 408;
const FIRST_CLIENT_ERROR = 400;
const FIRST_SERVER_ERROR = 500;
const CHARS_PER_TOKEN = 3.5;
const TOKENS_PER_IMAGE = 1_600;

interface SentRequest {
  messages: AgentMessage[];
  tools?: ToolSpec[];
  maxTokens?: number;
}

export interface EstimatedUse {
  inputTokens: number;
  outputTokens: number;
}

const wasTurnedAway = (error: unknown, status: number | undefined): boolean =>
  error instanceof ToolsUnsupportedError || (status !== undefined && status >= FIRST_CLIENT_ERROR && status < FIRST_SERVER_ERROR && status !== REQUEST_TIMEOUT);

function inputOf({ messages, tools }: SentRequest): number {
  const images = messages.reduce((sum, m) => sum + ("images" in m ? (m.images?.length ?? 0) : 0), 0);
  const toolChars = tools?.length ? JSON.stringify(tools).length : 0;
  return estimateTokens(messages) + images * TOKENS_PER_IMAGE + Math.ceil(toolChars / CHARS_PER_TOKEN);
}

export function estimateFailedCall(error: unknown, sent: SentRequest, defaultMaxTokens: number): EstimatedUse | null {
  const status = error instanceof Error ? statusOf(error) : undefined;
  const isUnsent = error instanceof Error && NEVER_REACHED.test(codeOf(error));
  if (isUnsent || wasTurnedAway(error, status)) return null;
  const mayHaveAnswered = status === undefined || status === REQUEST_TIMEOUT;
  return { inputTokens: inputOf(sent), outputTokens: mayHaveAnswered ? (sent.maxTokens ?? defaultMaxTokens) : 0 };
}
