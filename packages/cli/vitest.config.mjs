import { defineConfig } from "vitest/config";

// GitHub's Windows machines are slow at git and process start-up, so tests that make worktrees there get longer.
const onWindows = process.platform === "win32";
export default defineConfig({ test: { testTimeout: onWindows ? 90_000 : 5_000, hookTimeout: onWindows ? 90_000 : 10_000 } });
