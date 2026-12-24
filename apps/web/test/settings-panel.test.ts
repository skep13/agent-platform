import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Settings } from "../src/settings-panel";
import { Icon } from "../src/tool-look";

vi.mock("../src/snow-switch", () => ({ SnowSwitch: () => null }));

const drawn = (name: string) => renderToStaticMarkup(createElement(Icon, { name, size: 18 }));

describe("the settings page", () => {
  const page = renderToStaticMarkup(createElement(Settings, { online: 1, you: "", open: () => undefined, commands: () => undefined }));

  it("leads to the secrets and the phone app", () => {
    expect(page).toContain("<b>Secrets</b>");
    expect(page).toContain("<b>Phone app</b>");
  });

  it("has a drawing of its own for each entry, not the one for an unknown name", () => {
    expect(page).not.toContain(drawn("no such icon"));
  });
});
