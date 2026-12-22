import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the app frames only its own server, so a preview cannot replace itself with a page from elsewhere", () => {
  expect(readFileSync(new URL("../index.html", import.meta.url), "utf8")).toMatch(/http-equiv="Content-Security-Policy" content="frame-src 'self'"/);
});
