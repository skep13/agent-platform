import { StrictMode, useEffect, useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/fraunces";
import "../src/styles.css";
import "../../../brand/choices/choices.js";
import "../../../brand/snow/snow.js";
import { HOSTS, INSTALL } from "../src/links";
import { Global } from "../src/Global";
import type { Go, Page } from "../src/site-parts";
import { DesignContext, applyDesign, siteDesign } from "../src/theme";
import { relative, SitePage, type SiteId } from "./pages";

/*
 * The real websites, built from the same pages as the design lab with the chosen look
 * (docs/DECISIONS.md). Each site is its own folder (roomofais/, annex/, oriel/), so links
 * between them are relative and the sites work under any path, such as /dev/. On their own
 * public subdomains (links.ts HOSTS) the links go between those addresses instead.
 */
const site = document.body.dataset.site as SiteId | "annex-app";

const live = [...Object.values(HOSTS), "www.roomofais.xyz", "about.roomofais.xyz"].includes(location.hostname);
const at = (host: string, path = "") => `https://${host}/${path}`;
const publicly: Record<Page, string> = {
  roa: at(HOSTS.roa),
  "annex-site": at(HOSTS.annexSite),
  "personal-site": at(HOSTS.oriel),
  annex: at(HOSTS.annexSite, "preview/"),
  personal: INSTALL,
  logos: at(HOSTS.roa),
};
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
const light = window.matchMedia("(prefers-color-scheme: light)");

const goFrom = (where: Record<Page, string>): Go => (p, section) => {
  const behavior = calm.matches ? "instant" : "smooth";
  if (p !== site) return window.location.assign(where[p] + (section ? `#${section}` : ""));
  history.replaceState(null, "", section ? `#${section}` : location.pathname + location.search);
  if (section) document.getElementById(section)?.scrollIntoView({ behavior });
  else window.scrollTo({ top: 0, behavior });
};

const useLight = () => {
  const [on, setOn] = useState(light.matches);
  useEffect(() => {
    const changed = () => { applyDesign(siteDesign(light.matches)); setOn(light.matches); };
    light.addEventListener("change", changed);
    return () => light.removeEventListener("change", changed);
  }, []);
  return on;
};

function LiveSite({ site }: { site: SiteId }) {
  // The first drawing must match the built HTML, which has relative links; then the public addresses.
  const [where, setWhere] = useState(relative);
  useEffect(() => { if (live) setWhere(publicly); }, []);
  return <SitePage site={site} light={useLight()} where={where} go={goFrom(where)} />;
}

/** An early design of the Annex app on sample data, with a way back to the Annex site. */
function AnnexPreview() {
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 768);
  const back = (
    <span className="flex items-center gap-2 text-small text-muted">
      <span className="hidden rounded-full border border-line px-2 py-0.5 sm:inline">Early design, sample data</span>
      <a href={live ? publicly["annex-site"] : "../../annex/"} className="focus-ring rounded-ui-sm px-2 py-1 text-fg/80 transition hover:bg-raised hover:text-fg">Back to the site</a>
    </span>
  );
  return (
    <DesignContext.Provider value={siteDesign(useLight())}>
      <main className="h-full bg-bg font-sans text-fg"><Global switcher={back} sidebarOpen={sidebar} toggleSidebar={() => setSidebar((s) => !s)} /></main>
    </DesignContext.Provider>
  );
}

applyDesign(siteDesign(light.matches));
const root = document.getElementById("root")!;
const app = <StrictMode>{site === "annex-app" ? <AnnexPreview /> : <LiveSite site={site} />}</StrictMode>;
// Built pages arrive already drawn (prerender.tsx); the dev server's are empty.
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
