import type { AgentStep } from "@agent-platform/agents";

/**
 * Commands the owner wrote out, such as `python3 app/server.py`. A model likes to try its change in another way
 * (from another folder, say) and then reports that the owner's command works, which it never ran.
 */

const RUNS_SOMETHING = /^(\.\/[\w.-]|(python3?|node|npm|npx|pnpm|yarn|bun|deno|make|cargo|go|pytest|ruby|php|java|bash|sh)\s+\S)/;
const FORBIDDEN = /\b(never|not|avoid|without|instead of|stop|no longer)\b[^.!?\n]*$|n['’]t\b[^.!?\n]*$/i;
const CHANGES = new Set(["write_file", "edit_file"]);
const MOST = 3;

export function namedCommands(request: string): string[] {
  const found = [...request.matchAll(/(?<!`)`([^`\n]{3,200})`(?!`)/g)]
    .filter((m) => RUNS_SOMETHING.test(m[1]!.trim()) && !FORBIDDEN.test(request.slice(0, m.index)))
    .map((m) => m[1]!.trim());
  return [...new Set(found)].slice(0, MOST);
}

export class NamedCommands {
  private readonly left: Set<string>;
  private hasChanged = false;
  private readonly named: string[];

  constructor(request: string, private readonly root: string) {
    this.named = namedCommands(request);
    this.left = new Set(this.named);
  }

  note(step: AgentStep): void {
    if (step.ok && CHANGES.has(step.tool ?? "")) {
      this.hasChanged = true;
      for (const command of this.named) this.left.add(command);
    }
    if (step.tool !== "run_command") return;
    const ran = String(step.args?.command ?? "").replace(/["']/g, "").replaceAll(`cd ${this.root} &&`, "");
    for (const command of this.left) {
      const at = ran.indexOf(command.replace(/["']/g, ""));
      if (at >= 0 && !/(^|[\s;&|(])cd\s/.test(ran.slice(0, at))) this.left.delete(command);
    }
  }

  /** Said once for each command that was not run as written since the last change. */
  ask(): string | null {
    if (!this.hasChanged || !this.left.size) return null;
    const said = [...this.left].map((c) => `\`${c}\``).join(", ");
    for (const command of this.left) this.named.splice(this.named.indexOf(command), 1);
    this.left.clear();
    return `The owner wrote ${said}, and since your last change you have not run it exactly like that, from the project folder. Running it in another way or from another folder can hide a mistake. If it is meant to work now, run it as written and check everything the owner says about it. Then stop anything you started.`;
  }
}
