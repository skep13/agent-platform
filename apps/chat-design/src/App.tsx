import { useEffect, useState } from "react";
import { GLOBAL, PERSONAL } from "./brand";
import { DesignLab, pages } from "./DesignLab";
import { Global } from "./Global";
import { Logos } from "./Logos";
import { Personal } from "./Personal";
import { SpaceSwitch } from "./parts";
import { AnnexSite, PersonalSite, Platform, RoomOfAIs, type Page } from "./Sites";
import { Links } from "./site-parts";
import { DesignContext, applyDesign, decided, presets, type Design } from "./theme";

const KEY = "annex-chat-design";

function load(): Design {
  try {
    return { ...decided, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return decided;
  }
}

const fromHash = (): Page => {
  const h = location.hash.slice(1);
  if (h === "global") return "annex";
  return (pages.some((p) => p.id === h) ? h : "roa") as Page;
};

export function App() {
  const [design, setDesign] = useState<Design>(load);
  const [page, setPage] = useState<Page>(fromHash);
  const [sidebar, setSidebar] = useState(true);
  const [lab, setLab] = useState(() => window.innerWidth >= 1400);

  useEffect(() => {
    applyDesign(design);
    localStorage.setItem(KEY, JSON.stringify(design));
  }, [design]);

  useEffect(() => {
    history.replaceState(null, "", `#${page}`);
    const name = pages.find((p) => p.id === page);
    document.title = name?.group === "Brand" ? `${name.name} · Design lab` : `${name?.name} ${name?.group === "Apps" ? "app" : "site"} · Design lab`;
  }, [page]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /INPUT|TEXTAREA/.test(e.target.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key === "b") { e.preventDefault(); setSidebar((s) => !s); }
      else if ((e.metaKey || e.ctrlKey) && e.key === ".") { e.preventDefault(); setLab((l) => !l); }
      else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const p = presets.find((x) => x.key === e.key);
        if (p) setDesign((d) => ({ ...d, ...p.look }));
        if (e.key === "g") setPage((s) => (s === "annex" ? "personal" : s === "personal" ? "annex" : s));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const switcher = (
    <SpaceSwitch value={page === "annex" ? "global" : "personal"} onChange={(v) => setPage(v === "global" ? "annex" : "personal")} labels={[PERSONAL, GLOBAL]} />
  );
  const props = { switcher, sidebarOpen: sidebar, toggleSidebar: () => setSidebar((s) => !s) };
  const go = (p: Page, section?: string) => {
    setPage(p);
    if (section) window.setTimeout(() => document.getElementById(section)?.scrollIntoView({ behavior: "smooth" }), 50);
  };

  return (
    <DesignContext.Provider value={design}>
      <Links.Provider value={{ href: (p, section) => (p === page && section ? `#${section}` : `#${p}`), go, root: "/" }}>
      <a href="#main" className="skip-link">Skip to content</a>
      <div className={`h-full bg-bg font-sans text-fg transition-[padding] duration-[calc(var(--m)*380ms)] ease-out-soft ${lab ? "pr-[20.75rem]" : ""}`}>
        <div id="main" key={page} className="h-full animate-fade-in" tabIndex={-1}>
          {page === "roa" && <RoomOfAIs />}
          {page === "platform" && <Platform />}
          {page === "annex-site" && <AnnexSite />}
          {page === "personal-site" && <PersonalSite />}
          {page === "personal" && <Personal {...props} />}
          {page === "annex" && <Global {...props} />}
          {page === "logos" && <Logos setDesign={setDesign} />}
        </div>
        <DesignLab design={design} setDesign={setDesign} open={lab} setOpen={setLab} page={page} setPage={setPage} />
      </div>
      </Links.Provider>
    </DesignContext.Provider>
  );
}
