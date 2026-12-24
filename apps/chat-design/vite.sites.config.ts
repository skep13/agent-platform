import { resolve } from "node:path";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The websites, built from the lab's pages: npm run build:sites -> dist-sites/, with each page in the folder of its public address.
const root = resolve(import.meta.dirname, "sites");

/**
 * Writes each page's text and colours into its built file, so it shows at once, without scripts,
 * and to search engines and link previews. The browser then takes the same page over (site.tsx).
 */
function prerenderSites(): Plugin {
  const pages = { "": "roa", platform: "platform", "platform/annex": "annex-site", "platform/oriel": "personal-site" };
  return {
    name: "prerender-sites",
    apply: "build",
    async closeBundle() {
      const server = await createServer({ configFile: false, root, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error" });
      try {
        const { prerender } = await server.ssrLoadModule(resolve(root, "prerender.tsx"));
        // Fetch the two typefaces the top of each page uses straight away, so the headline isn't late.
        const fonts = readdirSync(resolve(import.meta.dirname, "dist-sites/assets")).filter((f) => /^(fraunces|jetbrains-mono)-latin-wght-normal.*\.woff2$/.test(f));
        if (fonts.length !== 2) throw new Error(`prerender: expected 2 fonts to preload, found ${fonts.length}`);
        const preload = (up: string) => fonts.map((f) => `<link rel="preload" href="${up}assets/${f}" as="font" type="font/woff2" crossorigin>`).join("");
        for (const [folder, site] of Object.entries(pages)) {
          const file = resolve(import.meta.dirname, "dist-sites", folder, "index.html");
          const { html, css, attributes, up } = prerender(site);
          const built = readFileSync(file, "utf8");
          const page = built
            .replace('<html lang="en">', () => `<html lang="en" ${attributes}>`)
            .replace("</head>", () => `${preload(up)}<style>${css}</style><noscript><style>.reveal{opacity:1!important;translate:none!important}</style></noscript></head>`)
            .replace('<div id="root"></div>', () => `<div id="root">${html}</div>`);
          if (!page.includes(html) || !page.includes(css) || !page.includes(attributes)) throw new Error(`prerender: ${folder || "."}/index.html has changed shape`);
          writeFileSync(file, page);
        }
      } finally {
        await server.close();
      }
    },
  };
}

export default defineConfig({
  root,
  base: "./",
  publicDir: resolve(root, "public"),
  plugins: [react(), tailwindcss(), prerenderSites()],
  server: { port: 5181, strictPort: true },
  build: {
    outDir: resolve(import.meta.dirname, "dist-sites"),
    emptyOutDir: true,
    rollupOptions: {
      input: ["", "platform", "platform/annex", "platform/oriel", "platform/annex/preview"].map((folder) => resolve(root, folder, "index.html")),
    },
  },
});
