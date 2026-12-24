import { defineConfig } from "vitest/config";
import { librarySources } from "../../library-sources.mjs";
import { testLimits } from "../../test-limits.mjs";

export default defineConfig({ resolve: { alias: librarySources }, test: testLimits });
