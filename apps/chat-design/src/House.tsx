import { useEffect, useRef, useState, type ReactNode } from "react";
import { useShot } from "./site-parts";
import { GLOBAL, PERSONAL } from "./brand";
import { ExtensionMark, Icon, PersonalMark } from "./parts";

/*
 * The front page's example: the Lit windows mark as a house of four rooms. Oriel's light is on. Annex's
 * comes on only if the visitor agrees to send the file, which is how the products really work
 * (packages/core/src/annex-tools.ts asks before anything leaves). The pictures are from a real session
 * on the shared desktop. Built pages show the question, so it makes sense without scripts too.
 */

type Choice = "ask" | "sent" | "kept";
const steps = ["open index.html", 'type "Food" into "What for"', 'type "212.40" into "Amount"', 'click "Add"', 'click "Export CSV"'];
const files: [name: string, note: string][] = [["index.html", "the page"], ["notes.md", "not needed"], [".env", "never sent"]];

function Room({ lit, className = "", children, label }: { lit?: boolean; className?: string; children: ReactNode; label: string }) {
  return (
    <div role="group" aria-label={label} className={`relative flex min-w-0 flex-col rounded-[1.75rem] border p-5 transition-colors duration-[calc(var(--m)*500ms)] ${lit ? "border-accent bg-accent/10" : "border-transparent bg-panel"} ${className}`}>
      {children}
    </div>
  );
}

const Title = ({ mark, children, note }: { mark: ReactNode; children: ReactNode; note: ReactNode }) => (
  <p className="mb-3 flex items-center gap-2 text-small font-semibold">{mark}{children}<span className="ml-auto font-normal text-muted">{note}</span></p>
);

export function House() {
  const shot = useShot();
  const [choice, setChoice] = useState<Choice>("ask");
  const [step, setStep] = useState(0);
  const timer = useRef(0);
  const again = useRef<HTMLButtonElement>(null);
  const allow = useRef<HTMLButtonElement>(null);
  const last = steps.length - 1;
  const done = choice === "kept" || (choice === "sent" && step === last);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The button that was pressed goes away, so keep the keyboard where the person is.
  const pressed = useRef(false);
  useEffect(() => {
    if (pressed.current) (choice === "ask" ? allow : again).current?.focus({ preventScroll: true });
  }, [choice]);

  const choose = (c: Choice) => {
    clearTimeout(timer.current);
    setChoice(c);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setStep(c === "sent" && still ? last : 0);
    const next = (i: number) => { setStep(i); if (i < last) timer.current = window.setTimeout(() => next(i + 1), 1100); };
    if (c === "sent" && !still) timer.current = window.setTimeout(() => next(1), 1300);
    pressed.current = true;
  };
  const button = "focus-ring min-h-10 rounded-full px-4.5 text-ui font-medium transition";

  return (
    <figure className="min-w-0">
      <div className="grid grid-cols-2 gap-3 sm:auto-rows-[minmax(16rem,auto)]">
        <Room label={PERSONAL} lit className="col-span-2 sm:order-2 sm:col-span-1">
          <Title mark={<PersonalMark className="size-5" />} note="on your machine">{PERSONAL}</Title>
          <div className="space-y-2.5 text-ui leading-snug" aria-live="polite">
            <p className="ml-auto w-fit max-w-[92%] rounded-ui-lg rounded-br-ui-sm bg-accent-strong px-4 py-2.5 text-accent-ink">Can I add a row to my budget page?</p>
            {choice === "ask" && <p>I read the page. To be sure, I'd like to open it and click through it on {GLOBAL}'s desktop.</p>}
            {choice === "sent" && !done && <p className="animate-msg-in">Checking it on {GLOBAL}'s desktop…</p>}
            {choice === "sent" && done && <p className="animate-msg-in">Yes. I added Food, and the total changed to 880.40.</p>}
            {choice === "kept" && <p className="animate-msg-in">Nothing was sent. The code looks right, but I haven't tried it.</p>}
          </div>
        </Room>

        <Room label="You" className={`col-span-2 sm:order-3 sm:col-span-1 ${choice === "ask" ? "border-fg/50" : ""}`}>
          <Title mark={<Icon name="lock" className="size-5 text-muted" />} note={null}>You</Title>
          {choice === "ask" ? (
            <>
              <p className="text-ui leading-snug">Send <code className="font-mono text-small">index.html</code> to {GLOBAL}?</p>
              <p className="mt-1.5 text-small leading-snug text-muted">Oriel asks this every time.</p>
              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <button ref={allow} onClick={() => choose("sent")} className={`${button} bg-accent-strong text-accent-ink hover:brightness-110`}>Allow once</button>
                <button onClick={() => choose("kept")} className={`${button} bg-raised hover:bg-line`}>Keep it here</button>
              </div>
            </>
          ) : (
            <>
              <p className="text-ui leading-snug">{choice === "sent" ? <>You sent one file, <code className="font-mono text-small">index.html</code>.</> : "You kept everything on your machine."}</p>
              <p className="mt-1.5 text-small leading-snug text-muted">{choice === "sent" ? "The desktop wipes it afterwards. Its pictures are kept for 30 days." : "Oriel carries on with what it has."}</p>
              <div className="mt-auto pt-4"><button ref={again} onClick={() => choose("ask")} className={`${button} bg-raised hover:bg-line`}>{choice === "sent" ? "Start again" : "Change my mind"}</button></div>
            </>
          )}
        </Room>

        <Room label="Your files" className="max-sm:hidden sm:order-1">
          <Title mark={<Icon name="folder" className="size-5 text-muted" />} note={null}>Your files</Title>
          <ul className="space-y-1 font-mono text-small">
            {files.map(([name, note], i) => {
              const out = i === 0 && choice === "sent";
              return (
                <li key={name} className={`flex items-baseline justify-between gap-2 rounded-ui border px-3 py-2.5 transition-colors duration-[calc(var(--m)*500ms)] ${out ? "border-accent text-fg" : "border-transparent bg-raised"}`}>
                  {name}<span className="font-sans text-caption text-muted">{out ? "copy sent" : note}</span>
                </li>
              );
            })}
          </ul>
        </Room>

        <Room label={GLOBAL} lit={choice === "sent"} className="col-span-2 max-sm:min-h-24 sm:order-4 sm:col-span-1">
          <Title mark={<ExtensionMark className="size-5" />} note={choice === "sent" ? "shared desktop" : "light off"}>{GLOBAL}</Title>
          {choice === "sent" ? (
            <div className="animate-fade-in">
              <div className="relative aspect-[16/10] overflow-hidden rounded-ui border border-line bg-raised">
                {steps.map((s, i) => (
                  <img key={s} src={shot(`desktop-${i + 1}`)} width="1280" height="800" alt={i === step ? `The desktop after: ${s}` : ""} aria-hidden={i !== step}
                    className={`absolute inset-0 size-full transition-opacity duration-[calc(var(--m)*300ms)] ${i <= step ? "opacity-100" : "opacity-0"}`} />
                ))}
              </div>
              <p className="mt-2 truncate font-mono text-caption text-muted">{steps[step]}</p>
            </div>
          ) : (
            <p className="grid flex-1 place-items-center rounded-ui border border-dashed border-line p-4 text-center text-ui leading-snug text-muted">It has nothing of yours.</p>
          )}
        </Room>
      </div>
      <figcaption className="mt-3 text-small text-muted">An example you can try. The desktop pictures are from a real session.</figcaption>
    </figure>
  );
}
