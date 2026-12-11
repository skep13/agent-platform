import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.ANNEX_CORE_URL ?? "http://127.0.0.1:4400" } },   // ANNEX_CORE_URL: a core on another port
  },
});
