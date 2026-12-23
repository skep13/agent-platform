import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewPane, type Preview } from "../src/preview-pane";

const loaded = vi.hoisted(() => ({ text: null as string | null }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => (initial === null && loaded.text !== null ? [loaded.text, () => undefined] : react.useState(initial)) };
});
afterEach(() => void (loaded.text = null));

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

  it("frames a page with no origin of its own and sends no referrer", () => {
    const frame = /<iframe [^>]*>/.exec(pane(preview()))![0];
    expect(/sandbox="([^"]*)"/.exec(frame)![1]!.split(" ")).toContain("allow-scripts");
    expect(frame).not.toContain("allow-same-origin");
    expect(frame).toMatch(/referrerPolicy="no-referrer"/i);
  });

  it("shows a local-only document's pictures as links, so opening it loads nothing", () => {
    loaded.text = "![a chart](https://pictures.example/chart.png)";
    const local = pane(preview({ kind: "document", entry: "notes.md", offline: true }));
    expect(local).not.toContain("<img");
    expect(local).toMatch(/<a href="https:\/\/pictures\.example\/chart\.png"[^>]*>a chart<\/a>/);
    expect(pane(preview({ kind: "document", entry: "notes.md" }))).toContain('<img src="https://pictures.example/chart.png"');
  });
});
