import { GLOBAL } from "../src/brand";
import { AnnexSite, PersonalSite, Platform, RoomOfAIs } from "../src/Sites";
import { INSTALL } from "../src/links";
import { Links, type Go, type Page } from "../src/site-parts";
import { DesignContext, siteDesign } from "../src/theme";

export type SiteId = "roa" | "platform" | "annex-site" | "personal-site";
const sites = { roa: RoomOfAIs, platform: Platform, "annex-site": AnnexSite, "personal-site": PersonalSite };

/** Each page's folder on roomofais.xyz. Links between them are relative, so the sites work under any path, such as /dev/. */
export const FOLDERS = { roa: "", platform: "platform/", "personal-site": "platform/oriel/", "annex-site": "platform/annex/", annex: "platform/annex/preview/" };

/** From a page back up to the top folder. */
export const upFrom = (page: keyof typeof FOLDERS) => "../".repeat(FOLDERS[page].split("/").length - 1) || "./";

/** One website. Drawn in the browser by site.tsx and at build time by prerender.tsx, so keep it free of window. */
export function SitePage({ site, light, go }: { site: SiteId; light: boolean; go: Go }) {
  const Site = sites[site];
  const root = upFrom(site);
  const href = (p: Page, section?: string) => {
    const hash = section ? `#${section}` : "";
    if (p === site) return hash || "#main";
    return (p === "personal" ? INSTALL : root + (p === "logos" ? "" : FOLDERS[p])) + hash;
  };
  return (
    <DesignContext.Provider value={siteDesign(light)}>
      <Links.Provider value={{ href, go, root }}>
        <a href="#main" className="skip-link">Skip to content</a>
        <main id="main" className="h-full bg-bg font-sans text-fg" tabIndex={-1} aria-label={site === "annex-site" ? GLOBAL : undefined}>
          <Site />
        </main>
      </Links.Provider>
    </DesignContext.Provider>
  );
}
