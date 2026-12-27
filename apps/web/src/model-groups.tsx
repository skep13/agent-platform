import { useState } from "react";
import { Choice } from "./chip-menu";

interface Listed {
  id: string;
}

/** Where a model comes from, by the first part of its id. Anything else is a server of your own. */
const NAMES: Record<string, string> = { chatgpt: "ChatGPT", claude: "Claude", openai: "OpenAI", anthropic: "Anthropic", openrouter: "OpenRouter", gemini: "Google Gemini" };
const LOCAL = "Local";
const FIRST = ["ChatGPT", "Claude", LOCAL];
const CLAUDE = ["opus", "sonnet", "haiku"];

const sourceOf = (id: string): string => NAMES[id.split("/")[0]!] ?? LOCAL;
/** In a group of its own the first part says nothing new. Your own servers keep it: two can have the same model. */
export const shortName = (id: string): string => {
  if (sourceOf(id) === LOCAL) return id;
  const name = id.slice(id.indexOf("/") + 1);
  return CLAUDE.includes(name) ? name[0]!.toUpperCase() + name.slice(1) : name;
};

const place = (name: string): number => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length);

export function groupModels<M extends Listed>(models: M[]): { name: string; models: M[] }[] {
  const groups = new Map<string, M[]>();
  for (const m of models) groups.set(sourceOf(m.id), [...(groups.get(sourceOf(m.id)) ?? []), m]);
  const rank = (m: M) => CLAUDE.indexOf(m.id.split("/")[1] ?? "");
  // The newest ChatGPT model has the highest number.
  groups.get("ChatGPT")?.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
  groups.get("Claude")?.sort((a, b) => rank(a) - rank(b));
  return [...groups].map(([name, list]) => ({ name, models: list })).sort((a, b) => place(a.name) - place(b.name) || a.name.localeCompare(b.name));
}

/** ChatGPT, Claude, Local: each opens into its models. One group alone needs no opening. */
export function ModelGroups<M extends Listed>({ models, current, hint, disabled, pick }: { models: M[]; current: string | null | undefined; hint: (m: M) => string | undefined; disabled?: boolean; pick: (id: string) => void }) {
  const [open, setOpen] = useState("");
  const groups = groupModels(models);
  const list = (of: M[]) => of.map((m) => <Choice key={m.id} on={m.id === current} title={shortName(m.id)} hint={hint(m)} choose={() => !disabled && pick(m.id)} />);
  if (groups.length < 2) return <div className="choices">{list(groups[0]?.models ?? [])}</div>;
  return (
    <div className="choices groups">
      {groups.map((g) => {
        const isOpen = open === g.name;
        const chosen = g.models.find((m) => m.id === current);
        return (
          <div key={g.name}>
            <button type="button" className="choice group" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? "" : g.name)}>
              <b>{g.name}</b>
              <small>{chosen && !isOpen ? shortName(chosen.id) : `${g.models.length} ${g.models.length === 1 ? "model" : "models"}`}</small>
              <i aria-hidden="true">›</i>
            </button>
            {isOpen && <div className="group-models">{list(g.models)}</div>}
          </div>
        );
      })}
    </div>
  );
}
