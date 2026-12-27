import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const SHELL_PLACEHOLDER = "const SHELL = [];";
const VERSION_PLACEHOLDER = "phone-shell-development";
const STATIC_SHELL = ["/", "/index.html", "/icon.svg", "/icon-192.png", "/icon-512.png"];
const BUILT_SHELL = /^assets\/.+\.(js|css)$/;

function phoneShell(): Plugin {
  return {
    name: "phone-shell",
    apply: "build",
    generateBundle(_options, bundle) {
      const template = readFileSync(new URL("./public/sw.js", import.meta.url), "utf8");
      if (!template.includes(SHELL_PLACEHOLDER) || !template.includes(VERSION_PLACEHOLDER)) this.error("public/sw.js lost its shell or version placeholder");
      const built = Object.keys(bundle).filter((file) => BUILT_SHELL.test(file)).sort().map((file) => `/${file}`);
      const digest = createHash("sha256").update(template);
      for (const file of Object.values(bundle)) digest.update(file.type === "chunk" ? file.code : file.source);
      const source = template
        .replace(SHELL_PLACEHOLDER, `const SHELL = ${JSON.stringify([...STATIC_SHELL, ...built])};`)
        .replace(VERSION_PLACEHOLDER, `phone-shell-${digest.digest("hex").slice(0, 16)}`);
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), phoneShell()],
  server: {
    port: 5173,
    // ANNEX_CORE_URL: a core on another port
    proxy: Object.fromEntries(["/api", "/look/"].map((path) => [path, { target: process.env.ANNEX_CORE_URL ?? "http://127.0.0.1:4400" }])),
  },
});
