/** Friendly names for the model picker. Unknown models show their id. */
const NAMES: Record<string, [string, string]> = {
  "marina/marina": ["Marina", "Her persona, memory and voice"],
  "lab3/qwen4": ["Qwen4", "Bare model with tools, best for tasks and code"],
  "lab3/qwen4-heretic": ["Qwen4 Heretic", "Bare abliterated model with tools"],
  "claude/sonnet": ["Claude Sonnet", "Your Claude subscription"],
  "claude/opus": ["Claude Opus", "Your Claude subscription"],
  "claude/haiku": ["Claude Haiku", "Your Claude subscription"],
};

export const modelLabel = (id: string): string => NAMES[id]?.[0] ?? id;
export const modelNote = (id: string): string | undefined => NAMES[id]?.[1];
