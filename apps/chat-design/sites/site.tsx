import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/fraunces";
import "../src/styles.css";
import { HOSTS, INSTALL } from "../src/links";
import { Global } from "../src/Global";
import { AnnexSite, PersonalSite, RoomOfAIs, type Page } from "../src/Sites";
import { DesignContext, applyDesign, decided, type Design } from "../src/theme";

/*
 * The real websites, built from the same pages as the design lab with the chosen look
 * (docs/DECISIONS.md). Each site is its own folder (roomofais/, annex/, oriel/), so links
 * between them are relative and the sites work under any path, such as /dev/. On their own
 * public subdomains (links.ts HOSTS) the links go between those addresses instead.
 */
const site = document.body.dataset.site as "roa" | "annex-site" | "personal-site" | "annex-app";
/** Links are written for a site's top folder; the Annex preview sits one folder deeper. */
const up = site === "annex-app" ? "../../" : "../";

const live = [...Object.values(HOSTS), "www.roomofais.xyz", "about.roomofais.xyz"].includes(location.hostname);
const at = (host: string, path = "") => `https://${host}/${path}`;

const where: Record<Page, string> = live
  ? {
      roa: at(HOSTS.roa),
      "annex-site": at(HOSTS.annexSite),
      "personal-site": at(HOSTS.oriel),
      annex: at(HOSTS.annexSite, "preview/"),
      personal: INSTALL,
      logos: at(HOSTS.roa),
    }
  : {
      roa: `${up}roomofais/`,
      "annex-site": `${up}annex/`,
      "personal-site": `${up}oriel/`,
      annex: `${up}annex/preview/`, // Annex is planned: the preview runs on sample data
      personal: INSTALL, // Oriel installs from the repository
      logos: `${up}roomofais/`,
    };

const go = (p: Page, section?: string) => {
  if (p === site) {
    const target = section ? document.getElementById(section) : null;
    if (target) target.scrollIntoView({ behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
  } else window.location.href = where[p] + (section && !/^https?:/.test(where[p]) ? `#${section}` : "");
};

/** The Terminal look, or Paper when the visitor's system is in light mode. */
function look(): Design {
  const light = window.matchMedia("(prefers-color-scheme: light)").matches;
  return { ...decided, surface: light ? "paper" : decided.surface, detail: "full" };
}

/** The Annex app on sample data, with a way back to the Annex site. */
function AnnexPreview() {
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 768);
  const back = (
    <span className="flex items-center gap-2 text-small text-muted">
      <span className="hidden rounded-full border border-line px-2 py-0.5 sm:inline">Preview · sample data</span>
      <a href={where["annex-site"]} className="focus-ring rounded-ui-sm px-2 py-1 text-fg/80 transition hover:bg-raised hover:text-fg">Back to the site</a>
    </span>
  );
  return <Global switcher={back} sidebarOpen={sidebar} toggleSidebar={() => setSidebar((s) => !s)} />;
}

function Site({ design }: { design: Design }) {
  return (
    <DesignContext.Provider value={design}>
      <a href="#main" className="skip-link">Skip to content</a>
      <main id="main" className="h-full bg-bg font-sans text-fg" tabIndex={-1}>
        {site === "roa" && <RoomOfAIs go={go} />}
        {site === "annex-site" && <AnnexSite go={go} />}
        {site === "personal-site" && <PersonalSite go={go} />}
        {site === "annex-app" && <AnnexPreview />}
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
// Arriving with #about and the like: the sections exist only once the page has drawn, so scroll then.
if (window.location.hash.length > 1) {
  const id = decodeURIComponent(window.location.hash.slice(1));
  const started = Date.now();
  const tryScroll = () => {
    const target = document.getElementById(id);
    if (target) void document.fonts.ready.then(() => requestAnimationFrame(() => target.scrollIntoView({ behavior: "instant" })));
    else if (Date.now() - started < 3000) window.setTimeout(tryScroll, 50);
  };
  tryScroll();
}
window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", render);
