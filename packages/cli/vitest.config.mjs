import { defineConfig } from "vitest/config";

// GitHub's Windows machines are slow at git and process start-up, so tests that make worktrees there get longer.
export default defineConfig({ test: { testTimeout: process.platform === "win32" ? 30_000 : 5_000 } });
