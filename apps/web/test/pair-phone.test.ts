import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PhoneCodeView, qrPath } from "../src/pair-phone";

describe("the pairing code in the web app", () => {
  const made = { name: "phone", address: "https://annex.example.com", code: "ABCDE-FGHJK", expires: "2026-12-23T12:00:00.000Z", link: "annex://pair", qr: ["101", "000", "011"] };

  it("draws every dark square and leaves the border", () => {
    expect(qrPath(made.qr)).toBe("M4 4h1v1h-1zM6 4h1v1h-1zM5 6h2v1h-2z");
    expect(renderToStaticMarkup(createElement(PhoneCodeView, { made }))).toContain('viewBox="0 0 11 11"');
  });

  it("warns about an address that is not encrypted", () => {
    const view = (address: string) => renderToStaticMarkup(createElement(PhoneCodeView, { made: { ...made, address } }));
    expect(view("http://192.168.1.20:4400")).toContain("not encrypted");
    expect(view(made.address)).not.toContain("not encrypted");
  });
});
