import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { normalizeConfig } from "../src/config.js";
import { Registry } from "../src/registry.js";
import { createApp } from "../src/server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore } from "../src/tasks.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const isAppPage = (path: unknown) => /apps[\\/]web[\\/]dist[\\/]index\.html$/.test(String(path));
  return {
    ...fs,
    existsSync: (path: string) => isAppPage(path) || fs.existsSync(path),
    readFileSync: ((path: string, options?: BufferEncoding) => (isAppPage(path) ? "<title>app</title>" : fs.readFileSync(path, options))) as typeof fs.readFileSync,
  };
});

it("the app's page keeps a window opened by a framed preview from reaching back to it", async () => {
  const cfg = normalizeConfig({ server: { auth: "off" } });
  const reg = new Registry(cfg, async () => []);
  const tasks = new TaskStore(reg, async () => "", mkdtempSync(join(tmpdir(), "annex-app-page-")), DEFAULT_MAX_REVISIONS, { enabled: false, maxSubtasks: 1, maxConcurrency: 1 });
  const page = await createApp(cfg, reg, tasks).request("/");
  expect(await page.text()).toBe("<title>app</title>");
  expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
});
