import { useEffect, useState } from "react";
import { DesignLab } from "./DesignLab";
import { Global } from "./Global";
import { Personal } from "./Personal";
import { SpaceSwitch } from "./parts";
import { applyDesign, decided, presets, type Design } from "./theme";

const KEY = "annex-chat-design";

function load(): Design {
  try {
    return { ...decided, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return decided;
  }
}

export function App() {
  const [design, setDesign] = useState<Design>(load);
  const [space, setSpace] = useState<"personal" | "global">(() => (location.hash === "#global" ? "global" : "personal"));
  const [sidebar, setSidebar] = useState(true);
  const [lab, setLab] = useState(() => window.innerWidth >= 1400);

  useEffect(() => {
    applyDesign(design);
    localStorage.setItem(KEY, JSON.stringify(design));
  }, [design]);

  useEffect(() => {
    history.replaceState(null, "", space === "global" ? "#global" : "#personal");
  }, [space]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /INPUT|TEXTAREA/.test(e.target.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key === "b") { e.preventDefault(); setSidebar((s) => !s); }
      else if ((e.metaKey || e.ctrlKey) && e.key === ".") { e.preventDefault(); setLab((l) => !l); }
      else if (!typing && !e.metaKey && !e.ctrlKey) {
        const p = presets.find((x) => x.key === e.key);
        if (p) setDesign(p.design);
        if (e.key === "g") setSpace((s) => (s === "global" ? "personal" : "global"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const switcher = <SpaceSwitch value={space} onChange={setSpace} />;
  const props = { switcher, sidebarOpen: sidebar, toggleSidebar: () => setSidebar((s) => !s) };

  return (
    <div className={`h-full bg-bg font-sans text-fg transition-[padding] duration-[calc(var(--m)*380ms)] ease-out-soft ${lab ? "pr-[332px]" : ""}`}>
      <div key={space} className="h-full animate-fade-in">
        {space === "personal" ? <Personal {...props} /> : <Global {...props} />}
      </div>
      <DesignLab design={design} setDesign={setDesign} open={lab} setOpen={setLab} />
    </div>
  );
}
