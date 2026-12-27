import type { Turn, TurnFn } from "./llm.js";
import { adapterKindFor } from "./adapters.js";

const REPLIES_KEPT = 5;

/**
 * Whether a model thinks before it answers. No server says so when asked, so this goes by what its replies
 * held: a model that thought in one of its last few does. A step here and there without any changes nothing.
 */
export class ThinkingSeen {
  private readonly replies = new Map<string, boolean[]>();

  watch(turn: TurnFn): TurnFn {
    return async (req) => {
      const reply = await turn(req);
      this.note(`${req.provider.id}/${req.model}`, reply, adapterKindFor(req.provider, req.model) !== undefined);
      return reply;
    };
  }

  /** True or false once it has answered, undefined while nothing is known. */
  of(model: string): boolean | undefined {
    return this.replies.get(model)?.includes(true);
  }

  /** A cloud provider may think and not say so, so nothing seen there means nothing known. */
  private note(model: string, { thought }: Turn, mayHideIt: boolean): void {
    if (!thought && mayHideIt && !this.replies.has(model)) return;
    this.replies.set(model, [...(this.replies.get(model) ?? []), thought === true].slice(-REPLIES_KEPT));
  }
}
