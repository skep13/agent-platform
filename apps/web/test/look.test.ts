import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spelled, Wordmark } from "../src/chat-lib";
import { currentLook, Face, learnLook, Mark, placed, squared } from "../src/look";
import { Settings } from "../src/settings-panel";

vi.mock("../src/snow-switch", () => ({ SnowSwitch: () => null }));

const html = (part: Parameters<typeof createElement>[0], props = {}) => renderToStaticMarkup(createElement(part, props));

afterEach(() => learnLook({ name: "Oriel" }));

describe("the agent's own look", () => {
  it("is Oriel's until the core says otherwise, and again after a reset", () => {
    expect(html(Mark)).toContain("/mark.svg");
    learnLook({ name: "Wren", picture: "/api/look/picture?v=1", logo: "/look/logo?v=2" });
    expect(html(Mark)).toContain("/look/logo?v=2");
    expect(html(Face)).toContain("/api/look/picture?v=1");
    learnLook({ name: "Oriel", picture: null, logo: null });
    expect(currentLook()).toEqual({ name: "Oriel", picture: null, logo: null });
    expect(html(Face)).toContain("/mark.svg");
  });

  it("shows the logo beside messages when there is no picture", () => {
    learnLook({ name: "Wren", logo: "/look/logo?v=2" });
    expect(html(Face)).toContain("/look/logo?v=2");
  });

  it("has its place in the settings, under its own name", () => {
    learnLook({ name: "Wren" });
    expect(html(Settings, { online: 1, you: "", open: () => undefined, commands: () => undefined })).toContain("<b>Wren</b>");
  });
});

describe("the name in block letters", () => {
  it("is spelled without accents, and is plain text when it can't be spelled or is long", () => {
    expect(spelled("Zoë")).toEqual(spelled("ZOE"));
    expect(html(Wordmark, { name: "Wren" })).toContain("<svg");
    for (const name of ["さくら", "Wren 🐦", "A very long name indeed"]) {
      expect(spelled(name)).toBeNull();
      expect(html(Wordmark, { name })).toContain(name);
    }
  });
});

describe("making a chosen image square", () => {
  it("fills the square with a picture and shows a logo whole", () => {
    expect(placed(200, 100, true, 100)).toEqual([-50, 0, 200, 100]);
    expect(placed(200, 100, false, 100)).toEqual([0, 25, 100, 50]);
  });

  it("refuses a huge file before reading it", async () => {
    await expect(squared({ name: "big.png", size: 26 * 1024 * 1024 } as File, true)).rejects.toThrow("big.png is over 25 MB.");
  });
});
