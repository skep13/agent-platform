import type { Model } from "./api";
import { ChipMenu, Choice } from "./chip-menu";
import { Icon } from "./tool-look";

export const tokens = (n: number): string => (n < 1000 ? String(n) : `${Math.round(n / 1000)}K`);

/** Going by the model's last few replies: nothing tells Oriel how its server is set. */
export const thinkingText = (thinks: boolean | undefined): string => (thinks === undefined ? "Shown after a reply" : thinks ? "On" : "Not used");

interface Props {
  models: Model[];
  /** The chosen model's id, or "" while Oriel picks. */
  current: string;
  /** How full the open chat is. Missing when there is none. */
  pct?: number;
  /** A chat that has started has a model of its own, so "Automatic" is only for a new one. */
  automatic: boolean;
  disabled: boolean;
  pick: (id: string) => void;
  manage: () => void;
}

/** The model that answers, what it is like, and the others to choose from. */
export function ModelMenu({ models, current, pct, automatic, disabled, pick, manage }: Props) {
  const now = models.find((m) => m.id === current);
  const size = now?.contextTokens ? tokens(now.contextTokens) : undefined;
  return (
    <ChipMenu name={`Model: ${current || "automatic"}`} label={<><Icon name="brain" size={14} /><span>{current || "Automatic"}</span>{pct !== undefined && <small>{pct}%</small>}</>}>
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
                <div>
                  <dt>Thinking</dt>
                  <dd>{thinkingText(now.thinks)}</dd>
                </div>
              </dl>
            )}
            <div className="choices">
              {automatic && <Choice on={!current} title="Automatic" choose={() => choose("")} />}
              {models.map((m) => (
                <Choice key={m.id} on={m.id === current} title={m.id} hint={m.contextTokens ? tokens(m.contextTokens) : undefined} choose={() => (disabled ? close() : choose(m.id))} />
              ))}
            </div>
            <div className="choices"><Choice title="Manage models" choose={() => (close(), manage())} /></div>
          </>
        );
      }}
    </ChipMenu>
  );
}
