import { useSyncExternalStore } from "react";
import { Icon } from "./tool-look";

const watch = (changed: () => void) => {
  addEventListener("snow", changed);
  return () => removeEventListener("snow", changed);
};

/** Turns the snow theme (brand/snow) on or off for this browser. */
export function SnowSwitch() {
  const on = useSyncExternalStore(watch, () => document.documentElement.classList.contains("snow"));
  return <button aria-pressed={on} onClick={() => window.setSnow?.(!on)}>
    <Icon name="snow" size={18} />
    <span><b>Snow</b><small>Flakes behind the page. On by itself in winter</small></span>
    <em>{on ? "on" : "off"}</em>
  </button>;
}
