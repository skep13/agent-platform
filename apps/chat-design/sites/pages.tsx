import { GLOBAL } from "../src/brand";
import { AnnexSite, PersonalSite, RoomOfAIs } from "../src/Sites";
import { INSTALL } from "../src/links";
import { Links, type Go, type Page } from "../src/site-parts";
import { DesignContext, siteDesign } from "../src/theme";

export type SiteId = "roa" | "annex-site" | "personal-site";
const sites = { roa: RoomOfAIs, "annex-site": AnnexSite, "personal-site": PersonalSite };

/** Between the sites' folders; site.tsx swaps in the public subdomains when it runs on them. */
export const relative: Record<Page, string> = {
  roa: "../roomofais/",
  "annex-site": "../annex/",
  "personal-site": "../oriel/",
  annex: "../annex/preview/",
  personal: INSTALL,
  logos: "../roomofais/",
};

/** One website. Drawn in the browser by site.tsx and at build time by prerender.tsx, so keep it free of window. */
export function SitePage({ site, light, where, go }: { site: SiteId; light: boolean; where: Record<Page, string>; go: Go }) {
  const Site = sites[site];
  const href = (p: Page, section?: string) => (p === site ? (section ? `#${section}` : "#main") : where[p] + (section ? `#${section}` : ""));
  return (
    <DesignContext.Provider value={siteDesign(light)}>
      <Links.Provider value={{ href, go }}>
        <a href="#main" className="skip-link">Skip to content</a>
        <main id="main" className="h-full bg-bg font-sans text-fg" tabIndex={-1} aria-label={site === "annex-site" ? GLOBAL : undefined}>
          <Site />
        </main>
      </Links.Provider>
    </DesignContext.Provider>
  );
}
