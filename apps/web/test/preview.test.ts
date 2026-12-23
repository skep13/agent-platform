import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewPane, type Preview } from "../src/preview-pane";

const preview = (extra: Partial<Preview> = {}): Preview => ({ id: "x".repeat(22), kind: "site", title: "Shop", entry: "index.html", from: "site/index.html", created: "2026-12-19T00:00:00.000Z", ...extra });
const pane = (shown: Preview) => renderToStaticMarkup(createElement(PreviewPane, { previews: [shown], current: null, pick: () => undefined }));

it("the app frames only its own server, so a preview cannot replace itself with a page from elsewhere", () => {
  expect(readFileSync(new URL("../index.html", import.meta.url), "utf8")).toMatch(/http-equiv="Content-Security-Policy" content="frame-src 'self'"/);
});

describe("the preview pane", () => {
  it("offers a tab of its own for a preview, but not for a local-only one, whose page could leave it for another machine", () => {
    expect(pane(preview())).toContain("Open ↗");
    for (const entry of ["index.html", "drawing.svg", "photo.png", "notes.md"]) {
      const shown = pane(preview({ entry, offline: true }));
      expect(shown, entry).not.toContain("Open ↗");
      expect(shown, entry).not.toMatch(/<a [^>]*href="\/api\/previews\//);
    }
  });
});
