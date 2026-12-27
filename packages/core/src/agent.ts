import { parseTextAction as parseAction, runAgent as runLoop, type AgentOptions as LoopOptions, type AgentResult } from "@agent-platform/agents";
import type { JobContainer } from "./containers.js";
import { TOOLS, type Tool } from "./tools.js";

export { AGENT_SYSTEM, HARNESS_MARK, Thinking, withoutThoughts, DEFAULT_MAX_TURNS, DEFAULT_MAX_MILLIS, DEFAULT_COMMAND_TIMEOUT_MS, parseArgs, type AgentStep, type StopReason, type AgentResult } from "@agent-platform/agents";

export interface AgentOptions extends Omit<LoopOptions<JobContainer>, "tools"> {
  tools?: Tool[];
}

export const parseTextAction = (given: string, known: Tool[] = TOOLS) => parseAction(given, known);

export const runAgent = (opts: AgentOptions): Promise<AgentResult> => runLoop({ ...opts, tools: opts.tools ?? TOOLS });
