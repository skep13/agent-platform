import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The three websites, built from the lab's pages: npm run build:sites -> dist-sites/{roomofais,annex,oriel}.
const root = resolve(import.meta.dirname, "sites");

/**
 * While previewing (npm run dev:sites), serve the start page that scripts/deploy-dev.py adds
 * around the sites, listing the three of them.
 */
function testSiteExtras(): Plugin {
  const start = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sites</title>
<style>body{margin:0;background:#09090a;color:#e4e4e4;font:16px/1.6 system-ui,sans-serif}main{max-width:640px;margin:0 auto;padding:56px 24px}h1{font-size:28px;margin:0 0 24px}ul{list-style:none;padding:0;margin:0}li{padding:14px 0;border-top:1px solid #222}a{color:#5fd6cc;font-weight:600;text-decoration:none}span{display:block;color:#86888c;font-size:14px}</style></head>
<body><main><h1>Sites</h1><ul><li><a href="/roomofais/">Room of AIs</a><span>The company site.</span></li><li><a href="/oriel/">Oriel</a><span>The personal agent.</span></li><li><a href="/annex/">Annex</a><span>The global network. Planned.</span></li><li><a href="/annex/preview/">Annex preview</a><span>The Annex app on sample data.</span></li></ul></main></body></html>`;
  return {
    name: "test-site-extras",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "/").split("?")[0];
        if (path === "/" || path === "/index.html") {
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end(start);
        } else next();
      });
    },
  };
}

export default defineConfig({
  root,
  base: "./",
  publicDir: resolve(root, "public"),
  plugins: [react(), tailwindcss(), testSiteExtras()],
  server: { port: 5181, strictPort: true },
  build: {
    outDir: resolve(import.meta.dirname, "dist-sites"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        roomofais: resolve(root, "roomofais/index.html"),
        annex: resolve(root, "annex/index.html"),
        oriel: resolve(root, "oriel/index.html"),
        annexPreview: resolve(root, "annex/preview/index.html"),
      },
    },
  },
});
