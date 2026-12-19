import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/fraunces";
import "./styles.css";
import { INSTALL } from "./links";
import { AnnexSite, PersonalSite, RoomOfAIs, type Page } from "./Sites";
import { DesignContext, applyDesign, decided, type Design } from "./theme";

/*
 * The real websites, built from the same pages as the design lab with the chosen look
 * (docs/DECISIONS.md). Each site is its own folder (roomofais/, annex/, oriel/), so links
 * between them are relative and the sites work under any path, such as /dev/.
 */
const site = document.body.dataset.site as "roa" | "annex-site" | "personal-site";

const where: Record<Page, string> = {
  roa: "../roomofais/",
  "annex-site": "../annex/",
  "personal-site": "../oriel/",
  annex: "../docs/app-preview.html", // Annex is planned: its preview is the app walkthrough
  personal: INSTALL, // Oriel installs from the repository
  logos: "../roomofais/",
};

const go = (p: Page) => {
  if (p === site) window.scrollTo({ top: 0, behavior: "smooth" });
  else window.location.href = where[p];
};

/** The Terminal look, or Paper when the visitor's system is in light mode. */
function look(): Design {
  const light = window.matchMedia("(prefers-color-scheme: light)").matches;
  return { ...decided, surface: light ? "paper" : decided.surface, detail: "full" };
}

function Site({ design }: { design: Design }) {
  return (
    <DesignContext.Provider value={design}>
      <a href="#main" className="skip-link">Skip to content</a>
      <main id="main" className="h-full bg-bg font-sans text-fg" tabIndex={-1}>
        {site === "roa" && <RoomOfAIs go={go} />}
        {site === "annex-site" && <AnnexSite go={go} />}
        {site === "personal-site" && <PersonalSite go={go} />}
      </main>
    </DesignContext.Provider>
  );
}

const root = createRoot(document.getElementById("root")!);
const render = () => {
  const design = look();
  applyDesign(design);
  root.render(<StrictMode><Site design={design} /></StrictMode>);
};
render();
window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", render);
