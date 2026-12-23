import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertSwitchFields } from "../src/ops-panels";

const MIN_TOUCH_PX = 44;
const styles = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const narrowPart = (css: string) => /@media \(max-width: 720px\) \{\n([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
const ruleOf = (css: string, selector: string) => css.split("\n").find((line) => line.trimStart().startsWith(`${selector} {`)) ?? "";

describe("the phone alert switches", () => {
  it("puts every switch in its own label, in the group the phone styles name", () => {
    const html = renderToStaticMarkup(createElement(AlertSwitchFields, { skin: "phone", switches: { runs: true, watchers: false, bottlenecks: true }, set: () => undefined }));
    expect(html).toContain('<fieldset class="phone-card alert-switches">');
    expect(html.match(/<label><input type="checkbox"[^>]*\/> [^<]+<\/label>/g)).toHaveLength(3);
  });

  it.each([
    ["the phone page", styles("phone.css"), ".phone-app .alert-switches label"],
    ["the chat page on a narrow screen", narrowPart(styles("chat.css")), ".annex .alert-switches label"],
  ])("gives each one a full line that is high enough for a thumb on %s", (_page, css, selector) => {
    const label = ruleOf(css, selector);
    expect(label).toMatch(/display: flex;/);
    expect(Number(/min-height: (\d+)px/.exec(label)?.[1])).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  });
});
