import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Browser, findChrome, looksSecret, type FieldFacts } from "../src/browser.js";

const field = (facts: Partial<FieldFacts>): FieldFacts => ({ tag: "input", type: "text", wasPassword: false, inputMode: "", maxLength: 0, names: "", ...facts });

describe("secret fields", () => {
  it("are passwords now or before, and fields named for passwords, PINs, codes and cards", () => {
    expect(looksSecret(field({ type: "password" }))).toBe(true);
    expect(looksSecret(field({ wasPassword: true }))).toBe(true);
    for (const names of ["password", "user_passcode", "pin", "card-pin", "pincode", "enter your pin", "otp", "otpcode", "one-time-code", "cvc", "cvv", "card number", "cardnumber", "cc-number", "security code"]) {
      expect(looksSecret(field({ names })), names).toBe(true);
    }
    expect(looksSecret(field({ inputMode: "numeric", maxLength: 6 }))).toBe(true);
  });

  it("are not ordinary fields, buttons or links", () => {
    for (const names of ["email", "city", "spinner", "pinterest", "shipping", "footprint", "passenger name", "search"]) {
      expect(looksSecret(field({ names })), names).toBe(false);
    }
    expect(looksSecret(field({ inputMode: "numeric", maxLength: 0 }))).toBe(false);
    expect(looksSecret(field({ inputMode: "numeric", maxLength: 40 }))).toBe(false);
    expect(looksSecret(field({ tag: "button", names: "show password" }))).toBe(false);
    expect(looksSecret(field({ tag: "a", names: "forgot your password?" }))).toBe(false);
  });
});

describe.runIf(Boolean(findChrome()))("the browser with real Chrome", () => {
  it("talks to Chrome over a pipe, with no DevTools port open on this machine", async () => {
    const profile = mkdtempSync(join(tmpdir(), "annex-browser-"));
    const browser = new Browser(profile);
    try {
      const view = await browser.open("c1", `data:text/html,${encodeURIComponent("<title>piped</title>")}`);
      expect(view.title).toBe("piped");
      expect(existsSync(join(profile, "DevToolsActivePort"))).toBe(false);
    } finally {
      browser.stop();
    }
  }, 60_000);

  it("never reads back or types into a shown password, a PIN or a short numeric code", async () => {
    const browser = new Browser(mkdtempSync(join(tmpdir(), "annex-browser-")));
    const html = `<form>
      <label for=p>Password</label><input id=p name=password type=text value="hunter2-shown">
      <input name=pin value="4321">
      <input name=code inputmode=numeric maxlength=6 value="135790">
      <input id=s name=secret type=password value="was-hidden"><script>document.getElementById("s").type = "text"</script>
      <input name=city value="Leeds">
    </form>`;
    try {
      const view = await browser.open("c1", `data:text/html,${encodeURIComponent(html)}`);
      const labels = view.elements.map((e) => e.label).join("\n");
      for (const secret of ["hunter2-shown", "4321", "135790", "was-hidden"]) expect(labels).not.toContain(secret);
      expect(labels).toContain('has "Leeds"');
      const fields = view.elements.filter((e) => e.role.endsWith("field"));
      expect(fields).toHaveLength(5);
      for (const secret of fields.slice(0, 4)) await expect(browser.type("c1", secret.n, "agent-typed", false)).rejects.toThrow(/Only the owner/);
      await expect(browser.type("c1", fields[4]!.n, "York", false)).resolves.toBeDefined();
    } finally {
      browser.stop();
    }
  }, 60_000);
});
