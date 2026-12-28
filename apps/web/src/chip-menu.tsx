import { Icon } from "./tool-look";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/** A small button under the message box that opens a list above it. `close` puts the list away. */
export function ChipMenu({ label, name, disabled, children }: { label: ReactNode; name: string; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(box.current?.querySelectorAll<HTMLButtonElement>(".chip-list button") ?? [])];

  useEffect(() => {
    if (!open) return;
    (items().find((b) => b.getAttribute("aria-pressed") === "true") ?? items()[0])?.focus();
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => (setOpen(false), button.current?.focus());
  const keys = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") return e.stopPropagation(), close();
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return (
    <div className="chip-menu" ref={box} onKeyDown={keys} onBlur={(e) => e.relatedTarget && !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button type="button" ref={button} className="chip" disabled={disabled} aria-expanded={open} aria-label={name} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && <div className="chip-list" role="group" aria-label={name}>{children(close)}</div>}
    </div>
  );
}

export function Choice({ on, title, hint, choose }: { on?: boolean; title: string; hint?: string; choose: () => void }) {
  return (
    <button type="button" className="choice" {...(on === undefined ? {} : { "aria-pressed": on })} onClick={choose}>
      <span>{title}</span>
      {hint && <small>{hint}</small>}
      <i aria-hidden="true">{on && <Icon name="check" size={13} />}</i>
    </button>
  );
}
