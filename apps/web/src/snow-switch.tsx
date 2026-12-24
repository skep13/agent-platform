import { useSyncExternalStore } from "react";

const watch = (changed: () => void) => {
  addEventListener("snow", changed);
  return () => removeEventListener("snow", changed);
};

/** Turns the snow theme (brand/snow) on or off for this browser. */
export function SnowSwitch() {
  const on = useSyncExternalStore(watch, () => document.documentElement.classList.contains("snow"));
  return <button aria-pressed={on} onClick={() => window.setSnow?.(!on)}>Snow <em>{on ? "on" : "off"}</em></button>;
}
