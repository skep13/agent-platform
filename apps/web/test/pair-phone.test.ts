import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { hostIn, PhoneCodeView, qrPath } from "../src/pair-phone";
import { isPairingCode, takePairLink } from "../src/phone-lib";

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

describe("a phone's browser opening the code", () => {
  const page = (hash: string) => ({ location: { hash, pathname: "/", search: "" }, history: { replaceState: vi.fn() } });

  it("takes the code out of the address before using it", () => {
    const opened = page("#pair=ABCDE-FGHJK");
    expect(takePairLink(opened)).toBe("ABCDE-FGHJK");
    expect(opened.history.replaceState).toHaveBeenCalledWith(null, "", "/");
    for (const hash of ["", "#phone", "#pair=", "#pair=abc", "#pair=<script>x</script>"]) {
      const other = page(hash);
      expect(takePairLink(other)).toBeNull();
      expect(other.history.replaceState).not.toHaveBeenCalled();
    }
  });

  it("tells a typed code from an owner token", () => {
    expect(["ABCDE-FGHJK", "abcde fghjk", "ABCDEFGHJK"].every(isPairingCode)).toBe(true);
    expect(["", "ABCDE", "x".repeat(43)].some(isPairingCode)).toBe(false);
  });

  it("finds the computer's name in a pasted address", () => {
    expect(["https://Mac.tail1.ts.net/", " mac.tail1.ts.net ", "http://mac.tail1.ts.net/#x"].map(hostIn)).toEqual(Array(3).fill("mac.tail1.ts.net"));
  });
});
