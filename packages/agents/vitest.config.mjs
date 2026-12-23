import { defineConfig } from "vitest/config";
import { librarySources } from "../../library-sources.mjs";

export default defineConfig({ resolve: { alias: librarySources } });
