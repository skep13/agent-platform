import { describe, expect, it } from "vitest";
import type { SendingRequest } from "../src/job-browser-gate.js";
import type { FormSend } from "../src/job-browser-page.js";
import { digestOf, opensAsShown, passwordDigest, sendsAsShown, withoutSecrets } from "../src/job-browser-sends.js";
import { withoutPasswords } from "../src/job-browser-words.js";

const FORM_TYPE = "application/x-www-form-urlencoded";
const ADDRESS = "https://shop.example/buy?from=1";
const shown: FormSend = withoutSecrets({
  role: "button", words: "Buy", named: "", secret: false, does: "acts",
  sends: { method: "POST", address: `${ADDRESS}#top`, fields: [{ name: "note", value: "a\nb c", isSecret: false }, { name: "p", value: "hunter2", isSecret: true }] },
}).sends!;
const BODY = "note=a%0D%0Ab+c&p=hunter2";
const sent = (over: Partial<SendingRequest> = {}): SendingRequest => ({ method: "POST", address: ADDRESS, type: FORM_TYPE, headers: [], body: BODY, digest: digestOf(over.body ?? BODY), ...over });

describe("the form the owner was shown", () => {
  it("keeps no password, only a digest that says nothing about it", () => {
    expect(JSON.stringify(shown)).not.toContain("hunter2");
    expect(shown.fields[1]).toEqual({ name: "p", value: null, digest: passwordDigest("hunter2") });
  });

  it("may be sent without a second question, exactly as it was shown", () => {
    expect(sendsAsShown(shown, sent())).toBe(true);
  });

  it.each<[string, Partial<SendingRequest>]>([
    ["goes to another path", { address: "https://shop.example/sell?from=1" }],
    ["goes to another query", { address: "https://shop.example/buy?from=2" }],
    ["goes to another site", { address: "https://shop.example.net/buy?from=1" }],
    ["is of another method", { method: "PUT" }],
    ["is of another type", { type: "text/plain" }],
    ["hides something in its type", { type: `${FORM_TYPE};note=project` }],
    ["has a header the page added", { headers: ["x-note"] }],
    ["has another value", { body: "note=a%0D%0Ab+d&p=hunter2" }],
    ["has another name", { body: "nite=a%0D%0Ab+c&p=hunter2" }],
    ["has another password", { body: "note=a%0D%0Ab+c&p=hunter3" }],
    ["has a field more", { body: `${BODY}&x=1` }],
    ["has a field less", { body: "note=a%0D%0Ab+c" }],
    ["has its fields in another order", { body: "p=hunter2&note=a%0D%0Ab+c" }],
    ["is written another way", { body: "note=a%0D%0Ab%20c&p=hunter2" }],
  ])("is asked about again when it %s", (_what, over) => {
    expect(sendsAsShown(shown, sent(over))).toBe(false);
  });

  it("is asked about again when it is of another method, also with no fields at all", () => {
    const empty: FormSend = { method: "POST", address: "https://shop.example/go", fields: [] };
    expect(sendsAsShown(empty, sent({ address: empty.address, body: "" }))).toBe(true);
    expect(sendsAsShown(empty, sent({ method: "PUT", address: empty.address, body: "" }))).toBe(false);
  });

  it("that reads goes only to the address shown, with the fields shown", () => {
    const search: FormSend = { method: "GET", address: "https://shop.example/find?old=1", fields: [{ name: "q", value: "red trains" }] };
    expect(opensAsShown(search, "GET", "https://shop.example/find?q=red+trains")).toBe(true);
    for (const other of ["find?q=blue+trains", "find?q=red+trains&x=1", "find", "found?q=red+trains", "find?q=red%20trains"]) expect(opensAsShown(search, "GET", `https://shop.example/${other}`), other).toBe(false);
    expect(opensAsShown(search, "POST", "https://shop.example/find?q=red+trains")).toBe(false);
  });
});

describe("a password in what is sent", () => {
  const isKnown = (password: string) => password === "hun ter\"2";
  const OTHER = "(a password, but not one the page held when you were asked";
  it("is named as one, and as another one when it is not what the page held", () => {
    const words = (body: string) => withoutPasswords(body, isKnown);
    expect(words("q=1&password=hun+ter%222")).toBe("q=1&password=(a password)");
    expect(words("password=my+project+notes&q=1")).toBe(`password=${OTHER}: 16 characters)&q=1`);
    expect(words('{"password": "hun ter\\"2", "pin": 1234}')).toBe(`{"password": (a password), "pin": ${OTHER}: 4 characters)}`);
    const part = (value: string) => `--b\r\nContent-Disposition: form-data; name="password"\r\n\r\n${value}\r\n--b--`;
    expect(words(part('hun ter"2'))).toBe(part("(a password)"));
    expect(words(part("notes"))).toBe(part(`${OTHER}: 5 characters)`));
  });

  it("cannot pass for a known one by holding the words that say it is another", () => {
    const other = `${OTHER}: 5 characters)`;
    expect(withoutPasswords('{"password":"&password=notes&"}', (password) => password === `&password=${other}&`)).toContain(OTHER);
  });
});
