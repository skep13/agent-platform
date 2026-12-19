import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The three websites, built from the lab's pages: npm run build:sites -> dist-sites/{roomofais,annex,oriel}.
const root = resolve(import.meta.dirname, "sites");

export default defineConfig({
  root,
  base: "./",
  publicDir: resolve(root, "public"),
  plugins: [react(), tailwindcss()],
  server: { port: 5181, strictPort: true },
  build: {
    outDir: resolve(import.meta.dirname, "dist-sites"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        roomofais: resolve(root, "roomofais/index.html"),
        annex: resolve(root, "annex/index.html"),
        oriel: resolve(root, "oriel/index.html"),
      },
    },
  },
});
