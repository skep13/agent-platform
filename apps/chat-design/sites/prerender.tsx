import { renderToString } from "react-dom/server";
import { designVars, siteCss, siteDesign } from "../src/theme";
import { SitePage, upFrom, type SiteId } from "./pages";

/** The page as HTML with its colours, for vite.sites.config.ts to write into the built file. */
export function prerender(site: SiteId) {
  const { data } = designVars(siteDesign(false));
  return {
    html: renderToString(<SitePage site={site} light={false} go={() => undefined} />),
    css: siteCss(),
    up: upFrom(site),
    // surface and light depend on the visitor's system, so the script sets those.
    attributes: Object.entries(data).filter(([k]) => k !== "surface" && k !== "light").map(([k, v]) => `data-${k}="${v}"`).join(" "),
  };
}
