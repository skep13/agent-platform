import { defineConfig } from "vitest/config";
import { testLimits } from "../../test-limits.mjs";

export default defineConfig({ test: testLimits });
