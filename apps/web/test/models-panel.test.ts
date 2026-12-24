import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Model } from "../src/api";
import { ModelsPanel } from "../src/App";

const REASON = "subscriptions.opencode.args must have --standalone after run";
const worker = (enabled: boolean): Model => ({ id: "subscription/opencode", provider: "subscription", name: "opencode", roles: ["worker"], skills: ["code"], score: 0.5, scores: {}, online: false, usage: { enabled, reason: REASON } });
const panel = (model: Model) => renderToStaticMarkup(createElement(ModelsPanel, { info: null, models: [model], slots: null, onRefresh: vi.fn(), refreshing: false }));

it("says why a worker that is switched on cannot take work, and nothing about one that is off", () => {
  expect(panel(worker(true))).toContain(REASON);
  expect(panel(worker(false))).not.toContain(REASON);
});
