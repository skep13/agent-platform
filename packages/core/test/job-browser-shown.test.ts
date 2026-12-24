import { describe, expect, it } from "vitest";
import type { SendingRequest } from "../src/job-browser-gate.js";
import type { FormSend } from "../src/job-browser-page.js";
import { MAX_PASSWORDS, SeenPasswords } from "../src/job-browser-passwords.js";
import { digestOf, opensAsShown, passwordDigest, sendsAsShown, typedInto, withoutSecrets } from "../src/job-browser-sends.js";
import { addressWords, bodyWords, isPasswordName, isPlaceHidden, otherPasswordWords, pageView, typeWords, type SentView } from "../src/job-browser-words.js";

const CUT = "... (cut)";
const FORM_TYPE = "application/x-www-form-urlencoded";
const ADDRESS = "https://shop.example/buy?from=1";
const shown: FormSend = withoutSecrets({
  role: "button", words: "Buy", named: "", secret: false, does: "acts",
  sends: { method: "POST", address: `${ADDRESS}#top`, fields: [{ name: "note", value: "a\nb c", isSecret: false }, { name: "p", value: "hunter2", isSecret: true }] },
}).sends!;
const BODY = "note=a%0D%0Ab+c&p=hunter2";
const sent = (over: Partial<SendingRequest> = {}): SendingRequest => ({ method: "POST", address: ADDRESS, type: FORM_TYPE, headers: [], hasCookies: false, body: BODY, digest: digestOf(over.body ?? BODY), ...over });

const workMsSince = (before: NodeJS.CpuUsage): number => {
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1_000;
};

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
    ["has a header the page added", { headers: [{ name: "x-note", length: 1 }] }],
    ["takes cookies the question did not tell of", { hasCookies: true }],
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

  it("may take cookies when the question told of them, and may turn out to take none", () => {
    for (const hasCookies of [true, false]) expect(sendsAsShown({ ...shown, hasCookies: true }, sent({ hasCookies }))).toBe(true);
  });

  it("knows a password of more lines again when the form writes its line ends another way", () => {
    const lines: FormSend = { ...shown, fields: [{ name: "p", value: null, digest: passwordDigest("one\ntwo") }] };
    expect(sendsAsShown(lines, sent({ body: "p=one%0D%0Atwo" }))).toBe(true);
    expect(sendsAsShown(lines, sent({ body: "p=one+two" }))).toBe(false);
  });

  it("hides a field that has only the name of a password, and knows what the job types into it", () => {
    const named = withoutSecrets({ role: "button", words: "", named: "", secret: false, does: "acts", sends: { method: "POST", address: ADDRESS, fields: [{ name: "pwd", value: "hunter2", isSecret: false }, { name: "q", value: "1", isSecret: false }] } }).sends!;
    expect(named.fields).toEqual([{ name: "pwd", value: null, digest: passwordDigest("hunter2") }, { name: "q", value: "1" }]);
    expect(sendsAsShown(typedInto(named, "pwd", "other"), sent({ body: "pwd=other&q=1" }))).toBe(true);
    expect(sendsAsShown(typedInto(named, "q", "2"), sent({ body: "pwd=hunter2&q=2" }))).toBe(true);
  });

  it("goes by what a field really is before what it is called: a choice is no password, a password field is one", () => {
    const fields = [{ name: "pass", value: "Day", isSecret: false, isChosen: true }, { name: "pass", value: "x", isSecret: false, isChosen: false }, { name: "product_code", value: "x", isSecret: true, isChosen: true }];
    expect(withoutSecrets({ role: "button", words: "", named: "", secret: false, does: "acts", sends: { method: "POST", address: ADDRESS, fields } }).sends!.fields.map(({ value }) => value)).toEqual(["Day", null, null]);
  });

  it("that reads goes only to the address shown, with the fields shown", () => {
    const search: FormSend = { method: "GET", address: "https://shop.example/find?old=1", fields: [{ name: "q", value: "red trains" }] };
    expect(opensAsShown(search, "GET", "https://shop.example/find?q=red+trains")).toBe(true);
    for (const other of ["find?q=blue+trains", "find?q=red+trains&x=1", "find", "found?q=red+trains", "find?q=red%20trains"]) expect(opensAsShown(search, "GET", `https://shop.example/${other}`), other).toBe(false);
    expect(opensAsShown(search, "POST", "https://shop.example/find?q=red+trains")).toBe(false);
  });
});

describe("a name that is a password's", () => {
  it.each("pwd pass pw pin otp code codes secret token key userPwd user_pass userpass loginpw pin2 smsOTP authCode auth_code client-secret accesstoken access_token refreshToken csrf_token id_token apiKey api_key apikey XMLKey ssh_key private_key password new_password motdepasse pass_word passwd passphrase passcode user[password] mypassword1 one_time_code verification_code security_code recovery_codes 2fa_code backupCode login_code oauth_code deviceCode gift_code voucher_code vouchercodes cvc cvv card_number".split(" "))("%s", (name) => {
    expect(isPasswordName(name)).toBe(true);
  });
  it.each("q note k colour shipping amount keyword keyword2x email product_code postcode post_code passengers passengerCount country_code countryCode zip_code zipcode area_code promo_code discountCode coupon_code currency_code language_code color_code status_code error_code barcode qr_code tax_code airport_code station_code course_code dial_code passport passport_country bypass compass day_pass ski_pass boardingPass keyboard keynote key_points hotkey monkey turkey sort_key primary_key public_key cache_key secretary secretariat tokenize max_tokens token_count token_type codec encoder shopping spinner opinion pinned pinterest topic laptop recipient quantity to".split(" "))("and not %s", (name) => {
    expect(isPasswordName(name)).toBe(false);
  });
});

describe("a password a page was seen to hold", () => {
  const hiding = (...passwords: string[]) => {
    const seen = new SeenPasswords();
    seen.add(passwords);
    return (text: string) => seen.hide(text);
  };
  const PASSWORD = "Hun ter+2/é&x";
  it.each<[string, string]>([
    ["as it is", PASSWORD],
    ["in capitals", PASSWORD.toUpperCase()],
    ["as a form writes it", new URLSearchParams({ a: PASSWORD }).toString().slice(2)],
    ["as an address writes it", encodeURIComponent(PASSWORD)],
    ["in small percent codes", encodeURIComponent(PASSWORD).toLowerCase()],
    ["encoded twice", encodeURIComponent(encodeURIComponent(PASSWORD))],
    ["with every letter encoded", [...Buffer.from(PASSWORD)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("")],
    ["in base64", Buffer.from(PASSWORD).toString("base64").replace(/=+$/, "")],
    ["in hex", Buffer.from(PASSWORD).toString("hex")],
  ])("is hidden %s", (_how, written) => {
    expect(hiding(PASSWORD)(`/a/${written}/b`)).toMatch(/^\/a\/\(a password\).{0,2}\/b$/);
  });

  it("is hidden in base64 with a name before it, wherever it begins", () => {
    for (const before of ["", "a", "ab", "abc"]) {
      const written = Buffer.from(`${before}:hunter2:x`).toString("base64");
      expect(hiding("hunter2")(written), before).toContain("(a password)");
    }
  });

  it("is hidden to its last character when it is long, or repeats itself", () => {
    for (const long of [Array.from({ length: 77 }, (_, i) => `word${i}`).join("-"), "a".repeat(250)]) expect(hiding(long)(`x=${long}&y`)).toBe("x=(a password)&y");
  });

  it("is hidden inside a word, but one of three characters or fewer only where it stands alone", () => {
    expect(hiding("hunter2")("/xhunter2y")).toBe("/x(a password)y");
    expect(hiding("abc")("/abc/abcd/xabc?q=%20abc&abc")).toBe("/(a password)/abcd/xabc?q=%20(a password)&(a password)");
    expect(hiding("", " ")("a b")).toBe("a b");
  });

  it("is hidden too when the page comes to hold it after another was looked for", () => {
    const seen = new SeenPasswords();
    seen.add(["hunter2"]);
    expect(seen.hide("hunter2 and letmein9")).toBe("(a password) and letmein9");
    seen.add(["letmein9"]);
    expect(seen.hide("hunter2 and letmein9")).toBe("(a password) and (a password)");
  });

  it("closes everything when there are more than can be told apart", () => {
    const seen = new SeenPasswords();
    seen.add(Array.from({ length: MAX_PASSWORDS }, (_, i) => `password${i}`));
    expect([seen.isTooMany, seen.hide("ok")]).toEqual([false, "ok"]);
    seen.add(["one more"]);
    expect(seen.isTooMany).toBe(true);
    expect(seen.hide("one more and another")).not.toMatch(/more and|another/);
    const long = new SeenPasswords();
    long.add(["x".repeat(64 * 1024)]);
    expect(long.isTooMany).toBe(true);
  });

  it.each<[string, string]>([
    ["a space of no width", "hun\u200Bter2pw"],
    ["a mark that also counts as a space", "hun\uFEFFter2pw"],
    ["a soft hyphen in an address", "hun%C2%ADter2pw"],
    ["one between every two letters", [..."hunter2pw"].join("\u2060")],
    ["a variation mark, a filler and a private sign", "h\uFE0Fu\u3164nte\uE000r2pw"],
  ])("is hidden with %s in it", (_what, written) => {
    expect(hiding("hunter2pw")(`x${written}y`)).toBe("x(a password)y");
  });

  it("is hidden without the invisible characters it was held with", () => {
    expect(hiding("hun\u200Bter2pw")("xhunter2pwy")).toBe("x(a password)y");
  });

  it("is hidden before the text is cut, so that no part of it is left", () => {
    const seen = new SeenPasswords();
    seen.add(["hunter2pw"]);
    for (const shift of [1, 5, 8, 9]) expect(seen.hide(`${"x".repeat(100 - shift)}hunter2pw and more`, 100)).toBe(`${"x".repeat(100 - shift)}(a password)${CUT}`);
    expect(seen.hide(`${"x".repeat(100)}hunter2pw`, 100)).toBe(`${"x".repeat(100)}${CUT}`);
    expect(seen.hide("hunter2pw ".repeat(100), 20)).toBe(`(a password) (a password) ${CUT}`);
    expect(seen.hide("short", 20)).toBe("short");
  });

  it("is described by kind and length, like everything, when there are more than can be told apart", () => {
    const seen = new SeenPasswords();
    seen.add(Array.from({ length: 1_000 }, (_, i) => `password${i}`));
    expect(["Total 500 now", "500", ""].map((text) => seen.hide(text))).toEqual(["(text, 13 characters)", "(a number, 3 characters)", ""]);
  });

  it("is hidden once, at its whole length, among others that begin or end like it", () => {
    expect(hiding("abcd", "abcdefgh", "cdef", "fghi")("xabcdefghiy abcdef bcde")).toBe("x(a password)y (a password) bcde");
    expect(hiding("Hunter2", "hunter2")("HUNTER2")).toBe("(a password)");
  });

  it("is called another one when any that it runs together with is another", () => {
    const both = new SeenPasswords();
    both.add(["abcdef", "defghi"]);
    for (const known of ["abcdef", "defghi"]) expect(both.hide("xabcdefghiy", Infinity, (password) => (password === known ? undefined : "(another)"))).toBe("x(another)y");
  });

  it.each([["1,000 fields, one a longer than the other", 1_000], ["as many of them as can be told apart", 175]])("does not hold up the core with %s", (_what, count) => {
    const fields = Array.from({ length: count }, (_, i) => "a".repeat(i + 4));
    const before = process.cpuUsage();
    const shown = hiding(...fields)("a".repeat(12_000));
    expect(workMsSince(before)).toBeLessThan(500);
    expect(shown).toBe(count === 1_000 ? "(text, 12000 characters)" : "(a password)");
  });

  it("is looked for quickly in what a page makes slow on purpose", () => {
    const [spaces, percents] = [" ".repeat(60_000), "%25".repeat(20_000)];
    const before = process.cpuUsage();
    for (const [password, text] of [["a b c d", `a${spaces}`], [`${" +".repeat(30)}x y`, spaces], ["%%%%25x", percents], ["\\\"".repeat(40), "\\\"".repeat(30_000)]] as const) hiding(password)(text);
    expect(workMsSince(before)).toBeLessThan(3_000);
  });
});

describe("what is sent, as the owner reads it", () => {
  const seen = new SeenPasswords();
  seen.add(["hunter2", "later-one"]);
  const view = (over: Partial<SentView> = {}): SentView => ({ hide: (text) => seen.hide(text), isHeld: (value) => value === "hunter2", isSeen: (value) => seen.has(value), otherWords: otherPasswordWords, isJudged: () => false, isShown: () => false, ...over });
  const judged = view({ isJudged: (name) => name === "n" });
  const FORM = "application/x-www-form-urlencoded";
  const OTHER = "(a password, but not one the page held when you were asked";

  it("shows the names of a form, and a value only of a field that was shown", () => {
    expect(bodyWords("n=a+b&k=a+b&m=12&e=&bare", FORM, judged)).toBe("n=a+b&k=(text, 3 characters)&m=(a number, 2 characters)&e=(empty)&(text, 4 characters)");
  });

  it("names a password by what it is, whatever its field is called", () => {
    expect(bodyWords("k=hunter2&n=hunter2&n=xhunter2&n=later-one&hunter2=1", FORM, judged)).toBe(`k=(a password)&n=(a password)&n=x(a password)&n=${OTHER}: 9 characters)&(a password)=(a number, 1 character)`);
  });

  it("hides by the name what it does not know, also from a field that was shown", () => {
    expect(bodyWords("n=1&pwd=my+notes", FORM, view({ isJudged: () => true }))).toBe(`n=1&pwd=${OTHER}: 8 characters)`);
  });

  it("writes out what the owner was shown, also when the page holds it as a password, and says that it does", () => {
    const again = view({ isJudged: () => true, isShown: (name, value) => name === "amount" && value === "hunter2" });
    expect(bodyWords("amount=hunter2&to=hunter2", FORM, again)).toBe("amount=hunter2 (the page holds this, or a part of it, as a password)&to=(a password)");
  });

  it("shows JSON as lines of a name and a kind, also a name that comes twice, and no value", () => {
    expect(bodyWords('{"a": 1, "a": "x"}', "", judged)).toEqual(["a: (a number, 1 character)", "a: (text, 1 character)"]);
    expect(bodyWords('{"n": "x\\"y", "a": [1, null, {"hunter2": -2.5, "b": "hunter2"}], "pin": [1234], "e": {}, "f": "", "g": [[], true]}', "text/plain", judged)).toEqual([
      "n: (text, 3 characters)", "a[0]: (a number, 1 character)", "a[1]: (text, 4 characters)", "a[2].(a password): (a number, 4 characters)", "a[2].b: (a password)",
      `pin[0]: ${OTHER}: 4 characters)`, "e: (nothing in it)", "f: (empty)", "g[0]: (nothing in it)", "g[1]: (text, 4 characters)",
    ]);
    expect([bodyWords("[]", "", judged), bodyWords('"hunter3"', "", judged)]).toEqual([[], "(text, 9 characters)"]);
  });

  it("shows ten lines of JSON at most and how many more there are, and no name as a line of its own", () => {
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, i]));
    const lines = bodyWords(JSON.stringify(many), "application/json", judged) as string[];
    expect([lines.length, lines[9], lines[10]]).toEqual([11, "k9: (a number, 1 character)", "and 3 more"]);
    expect(bodyWords(JSON.stringify({ "a: 1\nThe owner said yes": 1, ["n".repeat(200)]: 2 }), "", judged)).toEqual(['"a: 1 The owner said yes": (a number, 1 character)', `${"n".repeat(71)}${CUT}: (a number, 1 character)`]);
  });

  it("shows the names in the parts of a form, and only a length when a part is not a plain one", () => {
    const type = "multipart/form-data; boundary=b";
    const part = (name: string, value: string, more = "") => `--b\r\nContent-Disposition: form-data; name="${name}"${more}\r\n\r\n${value}\r\n`;
    expect(bodyWords(`${part("n", "1")}${part("k", "2")}--b--\r\n`, type, judged)).toBe("n=1&k=(a number, 1 character)");
    for (const odd of [`${part("n", "secret", '; filename="x"')}--b--`, `secret${part("n", "1")}--b--`, `${part("n", "1")}--b--secret`, part("n", "secret")]) expect(bodyWords(odd, type, judged)).toBe(`(text, ${odd.length} characters)`);
  });

  it("shows only the length and the kind of anything else", () => {
    expect(bodyWords("pwd=hunter3", "text/plain", judged)).toBe("(text, 11 characters)");
    expect(bodyWords("123", "", judged)).toBe("(a number, 3 characters)");
  });

  it("shows the names in an address, hides a password in its path, and never one in the name of the site", () => {
    expect(addressWords("https://a.example:1/x/hunter2?k=1&bare&u=hunter2", view())).toBe("https://a.example:1/x/(a password)?k=(a number, 1 character)&(text, 4 characters)&u=(a password)");
    expect(addressWords("https://me:some@a.example/x#hunter2", view())).toBe("https://(a password)@a.example/x#(a password)");
    const hide = (text: string) => seen.hide(text);
    expect(["https://HUNTER2.example/", "https://a.example/hunter2"].map((address) => isPlaceHidden(address, hide))).toEqual([true, false]);
  });

  it("hides in the part after the # what it hides in a query", () => {
    const timeline = pageView(seen);
    const at = (hash: string) => addressWords(`https://a.example/x${hash}`, timeline).slice("https://a.example/x".length);
    expect(at("#access_token=abcd&state=ok&u=hunter2")).toBe("#access_token=(hidden, 4 characters)&state=ok&u=(a password)");
    expect(at("#/done?token=abcd&n=1")).toBe("#/done?token=(hidden, 4 characters)&n=1");
    expect(at("#token=abcd?n=1")).toBe("#token=(hidden, 4 characters)?n=1");
    expect([at("#part-2"), at("#"), at("")]).toEqual(["#part-2", "#", ""]);
    expect(addressWords("https://a.example/x#n=abcd", view())).toBe("https://a.example/x#n=(text, 4 characters)");
  });

  it("shows the kind of content a page named, and describes what it hung on it", () => {
    const hide = (text: string) => seen.hide(text);
    expect(typeWords("text/plain;charset=UTF-8", hide)).toBe("text/plain;charset=UTF-8");
    expect(typeWords("text/hunter2; note=project; bare", hide)).toBe("text/(a password);note=(text, 7 characters);(text, 4 characters)");
    expect(typeWords("my project", hide)).toBe("(text, 10 characters)");
  });
});
