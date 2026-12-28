import { useState } from "react";
import type { Model } from "./api";
import { ChipMenu, Choice } from "./chip-menu";
import { modelName, ModelGroups, shortName } from "./model-groups";
import { Icon } from "./tool-look";

export const tokens = (n: number): string => (n < 1000 ? String(n) : `${Math.round(n / 1000)}K`);

/** Going by the model's last few replies: nothing tells Oriel how its server is set. */
export const thinkingText = (thinks: boolean | undefined): string => (thinks === undefined ? "Shown after a reply" : thinks ? "On" : "Not used");

const EFFORT_NAMES: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Very high", max: "Maximum" };
export const effortName = (effort: string | null | undefined): string => (effort ? (EFFORT_NAMES[effort] ?? effort) : "Automatic");

/** How hard the chosen model thinks. More takes longer, and uses more of a plan. */
export function EffortChoice({ efforts, current, pick }: { efforts: string[]; current: string | null; pick: (effort: string | null) => void }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="choices groups">
      <button type="button" className="choice group" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <b>Thinking</b>
        <small>{effortName(current)}</small>
        <i aria-hidden="true"><Icon name="right" size={12} /></i>
      </button>
      {isOpen && (
        <div className="group-models">
          {[null, ...efforts].map((e) => (
            <Choice key={e ?? "auto"} on={e === current} title={effortName(e)} hint={e === null ? "The model's usual" : e === efforts.at(-1) ? "Slowest, uses most" : undefined} choose={() => pick(e)} />
          ))}
        </div>
      )}
    </div>
  );
}

interface Props {
  models: Model[];
  /** The chosen model's id, or "" while Oriel picks. */
  current: string;
  /** How full the open chat is. Missing when there is none. */
  pct?: number;
  /** A chat that has started has a model of its own, so "Automatic" is only for a new one. */
  automatic: boolean;
  disabled: boolean;
  effort: string | null;
  setEffort: (effort: string | null) => void;
  pick: (id: string) => void;
  manage: () => void;
}

/** The model that answers, what it is like, and the others to choose from. */
export function ModelMenu({ models, current, pct, automatic, disabled, effort, setEffort, pick, manage }: Props) {
  const now = models.find((m) => m.id === current);
  // A level the model doesn't have is kept for the next one, and not used here.
  const used = effort && now?.efforts?.includes(effort) ? effort : null;
  const size = now?.contextTokens ? tokens(now.contextTokens) : undefined;
  return (
    <ChipMenu name={`Model: ${current || "automatic"}`} label={<><Icon name="brain" size={14} /><span>{now ? modelName(now) : current ? shortName(current) : "Automatic"}</span>{used && <small>{effortName(used)}</small>}{pct !== undefined && <small>{pct}%</small>}</>}>
      {(close) => {
        const choose = (id: string) => (close(), id !== current && pick(id));
        return (
          <>
            {now && (
              <dl className="model-facts">
                <div>
                  <dt>Context</dt>
                  <dd>{pct === undefined ? size : `${pct}%${size ? ` of ${size}` : ""}`}</dd>
                  {pct !== undefined && <progress max={100} value={pct} aria-label="Context used" />}
                </div>
                {!now.efforts && (
                  <div>
                    <dt>Thinking</dt>
                    <dd>{thinkingText(now.thinks)}</dd>
                  </div>
                )}
              </dl>
            )}
            {now?.efforts && <EffortChoice efforts={now.efforts} current={used} pick={(e) => (close(), !disabled && e !== used && setEffort(e))} />}
            {automatic && <div className="choices"><Choice on={!current} title="Automatic" choose={() => choose("")} /></div>}
            <ModelGroups models={models} current={current} hint={(m) => (m.contextTokens ? tokens(m.contextTokens) : undefined)} pick={(id) => (disabled ? close() : choose(id))} />
            <div className="choices"><Choice title="Manage models" choose={() => (close(), manage())} /></div>
          </>
        );
      }}
    </ChipMenu>
  );
}
