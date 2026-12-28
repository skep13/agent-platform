import type { AgentMessage } from "./turns.js";

/** What a model said to itself before a reply, as far as its server passes it on. For the owner to read: it never goes back to a model. */
export interface Thought {
  text: string;
  seconds: number;
}

const MAX_CHARS = 30_000;
const EVERY_MS = 400;

/** Gathers a model's thinking as it arrives, and passes it on in whole words, a few times a second. */
export class Thinking {
  private text = "";
  private held = "";
  private startedAt = 0;
  private heardAt = 0;
  private saidAt = 0;
  private ms = 0;

  constructor(
    private readonly onDelta?: (delta: string) => void,
    private readonly onEnd?: (thought: Thought) => void,
    /** Takes stored secrets out, before anything is shown or kept. */
    private readonly hide: (text: string) => string = (text) => text,
  ) {}

  /** An empty piece only says that it thinks: some models send no more than that, or say what they thought at the end. */
  hear(delta: string): void {
    const now = Date.now();
    this.startedAt ||= now;
    this.heardAt = now;
    if (!delta || this.text.length + this.held.length >= MAX_CHARS) return;
    this.held += this.text || this.held ? delta : delta.trimStart();
    if (now - this.saidAt >= EVERY_MS) this.say(this.held.search(/\s\S*$/) + 1);
  }

  /** It began to answer, or to do something. */
  end(): void {
    if (!this.startedAt) return;
    this.say(this.held.length);
    this.ms += this.heardAt - this.startedAt;
    this.startedAt = 0;
    if (!this.text.trim()) return;
    this.onEnd?.({ text: this.text, seconds: this.seconds });
    // What it thinks next is a new paragraph.
    if (!this.text.endsWith("\n\n")) this.text = `${this.text.trimEnd()}\n\n`;
  }

  /** Everything so far, for the message it belongs to. */
  all(): { thought?: Thought } {
    this.end();
    const text = this.hide(this.text.trim());
    return text ? { thought: { text, seconds: this.seconds } } : {};
  }

  private get seconds(): number {
    return Math.max(1, Math.round(this.ms / 1000));
  }

  private say(upTo: number): void {
    if (upTo <= 0) return;
    const delta = this.hide(this.held.slice(0, upTo));
    this.held = this.held.slice(upTo);
    this.text += delta;
    this.saidAt = Date.now();
    this.onDelta?.(delta);
  }
}

/** The messages as a model may get them. */
export function withoutThoughts(messages: AgentMessage[]): AgentMessage[] {
  if (!messages.some((m) => "thought" in m)) return messages;
  return messages.map((m) => {
    if (!("thought" in m)) return m;
    const { thought: _, ...rest } = m;
    return rest as AgentMessage;
  });
}
