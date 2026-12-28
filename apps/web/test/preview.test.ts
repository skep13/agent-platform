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
    expect(pane(preview())).toContain('class="preview-open"');
    for (const entry of ["index.html", "drawing.svg", "photo.png", "notes.md"]) {
      const shown = pane(preview({ entry, offline: true }));
      expect(shown, entry).not.toContain('class="preview-open"');
      expect(shown, entry).not.toMatch(/<a [^>]*href="\/api\/previews\//);
    }
  });

  it("frames a page with no origin of its own and sends no referrer", () => {
    const frame = /<iframe [^>]*>/.exec(pane(preview()))![0];
    expect(/sandbox="([^"]*)"/.exec(frame)![1]!.split(" ")).toContain("allow-scripts");
    expect(frame).not.toContain("allow-same-origin");
    expect(frame).toMatch(/referrerPolicy="no-referrer"/i);
  });

  it("lets a page open windows, but not one from a local-only chat, which could carry its text out in the address", () => {
    const allowed = (shown: Preview) => /sandbox="([^"]*)"/.exec(pane(shown))![1]!.split(" ");
    expect(allowed(preview())).toEqual(["allow-scripts", "allow-popups", "allow-popups-to-escape-sandbox", "allow-forms"]);
    for (const entry of ["index.html", "drawing.svg"]) expect(allowed(preview({ entry, offline: true })), entry).toEqual(["allow-scripts", "allow-forms"]);
  });

  it("shows the links and sources of a local-only preview as text, and opens the others without handing over the opener", () => {
    loaded.text = "[the shop](https://shop.example/?q=secret), <https://bare.example/>, [below](#part)";
    const report = { kind: "report", entry: "report.md", sources: [{ title: "Heat", url: "https://source.example/?q=secret", read: true }] } as const;
    const local = pane(preview({ ...report, sources: [...report.sources], offline: true }));
    expect(local).not.toContain("<a ");
    for (const words of ["the shop (https://shop.example/?q=secret)", "<span>https://bare.example/</span>", "<span>below</span>", "Heat (https://source.example/?q=secret)"]) expect(local).toContain(words);
    const links = pane(preview({ ...report, sources: [...report.sources] })).match(/<a [^>]*>/g)!;
    expect(links).toHaveLength(5);
    for (const link of links) expect(link).toContain('rel="noopener noreferrer"');
  });

  it("shows a local-only document's pictures as text, so opening it loads nothing", () => {
    loaded.text = "![a chart](https://pictures.example/chart.png)";
    const local = pane(preview({ kind: "document", entry: "notes.md", offline: true }));
    expect(local).not.toMatch(/<(img|a) /);
    expect(local).toContain("a chart (https://pictures.example/chart.png)");
    expect(pane(preview({ kind: "document", entry: "notes.md" }))).toContain('<img src="https://pictures.example/chart.png"');
  });
});
