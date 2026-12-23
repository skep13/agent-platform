import { describe, expect, it } from "vitest";
import { hiddenSecretNamed } from "../src/mask.js";
import { SecretMask } from "../src/secret-mask.js";

const VALUE = 'pl4in/V4lue+with"odd&chars=9Zq';
const MARK = hiddenSecretNamed("github");
const LONGEST_VALUE = 4096;

function masking(value = VALUE, name = "github") {
  const mask = new SecretMask();
  mask.add({ name, value });
  return mask.hide;
}

const everyCharAs = (form: (char: string) => string) => [...VALUE].map(form).join("");
const base64 = (text: string) => Buffer.from(text).toString("base64");
const html = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

const FORMS: Record<string, string> = {
  "as it is": VALUE,
  "in JSON": JSON.stringify(VALUE).slice(1, -1),
  "in JSON inside JSON": JSON.stringify(JSON.stringify(VALUE)).slice(3, -3),
  "in an address": encodeURIComponent(VALUE),
  "in an address in small letters": encodeURIComponent(VALUE).replace(/%../g, (code) => code.toLowerCase()),
  "with every letter as a percent code": everyCharAs((c) => `%${c.charCodeAt(0).toString(16)}`),
  "as unicode escapes": everyCharAs((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
  "as byte escapes": everyCharAs((c) => `\\x${c.charCodeAt(0).toString(16)}`),
  "in a web page": html(VALUE),
  "as number entities": everyCharAs((c) => `&#${c.charCodeAt(0)};`),
  "as hex entities": everyCharAs((c) => `&#x${c.charCodeAt(0).toString(16)};`),
  "as hex": Buffer.from(VALUE).toString("hex"),
  "as big hex": Buffer.from(VALUE).toString("hex").toUpperCase(),
};

describe("the mask for stored secrets", () => {
  for (const [form, text] of Object.entries(FORMS)) {
    it(`hides the value ${form}`, () => {
      expect(masking()(`before ${text} after`)).toBe(`before ${MARK} after`);
    });
  }

  it("hides it in base64 wherever it starts, plain and for addresses", () => {
    for (const before of ["", "u", "me", "joe:", "user:"]) {
      const encoded = base64(`${before}${VALUE}\n`);
      for (const text of [encoded, encoded.replaceAll("+", "-").replaceAll("/", "_")]) {
        const shown = masking()(`Basic ${text}`);
        expect(shown).toContain(MARK);
        const left = shown.replace("Basic ", "").replace(MARK, "").replace(/=+$/, "");
        expect(left.length, shown).toBeLessThan(base64(before).length + 6);
      }
    }
  });

  it("hides base64 that was broken into lines", () => {
    const wrapped = base64(VALUE).replace(/(.{20})/g, "$1\n");
    const shown = masking()(wrapped);
    expect(shown.replaceAll(MARK, "")).not.toMatch(/[A-Za-z0-9+/]{12}/);
  });

  it("hides what is left of it when the text was cut", () => {
    expect(masking()(`start ${VALUE.slice(0, 18)}`)).toBe(`start ${MARK}`);
    expect(masking()(`${VALUE.slice(9)} end`)).not.toContain(VALUE.slice(-12));
  });

  it.each(["correct-horse-battery-staple", "onlylettersinthisvalue"])("hides what is left of %s, which has no digits, when it was cut", (value) => {
    const hide = masking(value);
    for (const part of [value.slice(0, 16), value.slice(-14), value.slice(4, 18)]) expect(hide(`start ${part} end`)).toBe(`start ${MARK} end`);
    expect(hide(`"${encodeURIComponent(`${value.slice(0, 16)}\n`)}"`)).not.toContain(value.slice(0, 12));
  });

  it("hides a piece of it that was written another way", () => {
    const piece = VALUE.slice(5, 27);
    for (const text of [JSON.stringify(piece).slice(1, -1), encodeURIComponent(piece), html(piece)]) expect(masking()(`<${text}>`)).toBe(`<${MARK}>`);
  });

  it("hides letters outside ASCII however they are written", () => {
    const value = "pässwörd-für-ÄÖÜ-€";
    const hide = masking(value);
    const escaped = [...value].map((c) => (c > "~" ? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}` : c)).join("");
    for (const text of [value, encodeURIComponent(value), escaped]) expect(hide(`<${text}>`)).toBe(`<${MARK}>`);
  });

  it("keeps the public parts of an address with a sign-in readable", () => {
    const hide = masking("postgres://app:s3cr3t-pass@database.example.com/main");
    expect(hide("connected to database.example.com")).toBe("connected to database.example.com");
    expect(hide("app:s3cr3t-pass@data")).toBe(MARK);
  });

  it("hides the sign-in inside a value that is itself base64", () => {
    const hide = masking(base64("owner:hunter2-hunter2"));
    expect(hide("password hunter2-hunter2")).toBe(`password ${MARK}`);
  });

  it("hides each line of a key, also behind line numbers", () => {
    const lines = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "Zx81QmPq44LkRtYuIoP0aSdFgHjKl9Zx", "-----END PRIVATE KEY-----"];
    const hide = masking(lines.join("\n"), "deploy-key");
    const shown = hide(lines.map((line, i) => `${i + 1}\t${line}`).join("\n"));
    expect(shown).not.toContain("MIIEvQIBADAN");
    expect(shown).not.toContain("Zx81QmPq44Lk");
    expect(hide(lines[2]!)).toBe(hiddenSecretNamed("deploy-key"));
    expect(hide("-----BEGIN PRIVATE KEY-----")).toBe("-----BEGIN PRIVATE KEY-----");
  });

  it("leaves other text alone, and all text when nothing is stored", () => {
    const code = 'const lue = "V4lue"; // plain text & more';
    expect(masking()(code)).toBe(code);
    expect(masking("postgres://app:s3cr3t-pass@db.example.com/main")("postgres://localhost/main")).toBe("postgres://localhost/main");
    expect(new SecretMask().hide(VALUE)).toBe(VALUE);
  });

  it("goes through everything in an event", () => {
    const mask = new SecretMask();
    mask.add({ name: "github", value: VALUE });
    expect(mask.hideIn({ type: "diff", files: [VALUE], n: 1, inner: { patch: `+${VALUE}` }, none: null })).toEqual({ type: "diff", files: [MARK], n: 1, inner: { patch: `+${MARK}` }, none: null });
  });

  it("takes the longest value there may be, and a large text, without hanging", () => {
    const long = Array.from({ length: LONGEST_VALUE }, (_, i) => "aB3\\\"%x"[i % 7]).join("");
    const hide = masking(long);
    const started = Date.now();
    expect(hide(encodeURIComponent(long))).toBe(MARK);
    hide("\\".repeat(200_000) + "aB3".repeat(100_000));
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it.each([
    ["backslashes", "\\".repeat(24) + "aB3xYz"],
    ["many backslashes", "\\".repeat(2_000) + "aB3xYz"],
    ["percent signs", "%25".repeat(1_000)],
    ["one letter", "a".repeat(LONGEST_VALUE)],
    ["ampersands", "&#0".repeat(1_000)],
  ])("takes time in step with the text when a value holds %s", (_what, value) => {
    const hide = masking(value);
    const near = value.slice(0, -1);
    const started = Date.now();
    for (const text of [near.repeat(Math.ceil(400_000 / near.length)), "\\".repeat(400_000), "%25".repeat(130_000), "&#0".repeat(130_000), "\n ".repeat(200_000)]) hide(text);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(hide(`<${value}>`)).toContain(MARK);
  });
});
