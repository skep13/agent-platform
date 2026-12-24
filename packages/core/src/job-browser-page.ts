import { SECRET_FIELD } from "./browser.js";
import { MAX_PASSWORD_CHARS, MAX_PASSWORDS } from "./job-browser-passwords.js";

export interface Control {
  role: string;
  words: string;
  named: string;
  does: "opens" | "acts" | "types" | "chooses" | "uploads";
  secret: boolean;
  address?: string;
  field?: string;
  sends?: FormSend;
  value?: string;
  choices?: string[];
}

export interface FormField {
  name: string;
  value: string | null;
  digest?: string;
}

export interface FormSend {
  method: "GET" | "POST";
  address: string;
  fields: FormField[];
  hasCookies?: boolean;
}

export interface RawControl extends Omit<Control, "sends"> {
  sends?: Omit<FormSend, "fields"> & { fields: { name: string; value: string; isSecret: boolean; isChosen?: boolean }[] };
}

export interface RawLook {
  address: string;
  control: RawControl;
}

export interface ReadPage {
  address: string;
  title: string;
  text: string;
  controls: Control[];
  more: boolean;
}

export interface FormRead {
  values: string[];
  passwords: string[];
}

export type ActOutcome = { ok: true; read?: FormRead; needsEnter?: boolean } | { ok: false; why: "changed" | "gone" | "no choice" };

const MAX_CONTROLS = 150;
const TEXT_CHARS_READ = 13_000;
const MAX_WORDS_CHARS = 4_000;
const MAX_FIELDS = 1_000;
const MAX_CHOICES = 20;
const SCREENS_READ = 3;
const FOUND = "__controls";
const ASKED = "__asked";
const TYPED = "__typed";

const TIDY = `((text) => String(text || "").replace(/[\\p{C}\\p{Z}\\s]+/gu, " ").trim())`;

const FORM_SEND = `((el, form, isButton) => {
  const attribute = (of, name) => Element.prototype.getAttribute.call(of, name);
  const own = (name) => (isButton && attribute(el, "form" + name)) || attribute(form, name) || "";
  const kind = own("method").toLowerCase();
  if (kind === "dialog") return undefined;
  let address;
  try { address = new URL(own("action") || document.URL, document.baseURI).href; } catch { return undefined; }
  const elements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements").get.call(form);
  const secrets = new Set(Array.from(elements).filter((one) => (${SECRET_FIELD})(one)).map((one) => attribute(one, "name")));
  const isChosen = (one) => /^(select-one|select-multiple|checkbox|radio|range|color|date|datetime-local|month|week|time|email)$/.test(one.type);
  const typed = new Set(Array.from(elements).filter((one) => !isChosen(one)).map((one) => attribute(one, "name")));
  const names = new Set(Array.from(elements, (one) => attribute(one, "name")));
  const fields = Array.from(new FormData(form, isButton ? el : null), ([name, value]) => ({
    name: name.slice(0, ${MAX_WORDS_CHARS}),
    value: (typeof value === "string" ? value : value.name).slice(0, secrets.has(name) ? ${MAX_PASSWORD_CHARS} : ${MAX_WORDS_CHARS}),
    isSecret: secrets.has(name),
    isChosen: names.has(name) && !typed.has(name),
  }));
  return { method: kind === "post" ? "POST" : "GET", address, fields: fields.slice(0, ${MAX_FIELDS}) };
})`;

const FACTS = `((el, isSending) => {
  const tidy = ${TIDY};
  const cut = (text) => text.slice(0, ${MAX_WORDS_CHARS});
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();
  const isButton = tag === "button" || (tag === "input" && /^(submit|button|reset|image)$/.test(type));
  const isTick = tag === "input" && /^(checkbox|radio)$/.test(type);
  const isField = (tag === "input" && !isButton && !isTick) || tag === "textarea" || el.isContentEditable;
  const secret = Boolean((${SECRET_FIELD})(el));
  const label = Array.from(el.labels || [], (l) => l.innerText.replace(el.innerText, " ")).join(" ");
  const pictures = Array.from(el.querySelectorAll("img[alt]"), (i) => i.getAttribute("alt")).join(" ");
  const seen = isField || isTick || tag === "select" ? label : isButton && tag === "input" ? (el.value || el.getAttribute("alt") || type) : [el.innerText, pictures].join(" ");
  const names = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title")].map(tidy).filter(Boolean);
  const words = cut(tidy(seen));
  if (!words && !names.length) names.push(tidy(el.getAttribute("name")));
  const named = cut(tidy([...new Set(names)].filter((name) => name !== words).join(" / ")));
  const link = el.closest("a[href]");
  let address;
  if (link && !link.hasAttribute("download") && !isButton && !isField && !isTick && tag !== "select") {
    try {
      const url = new URL(link.href);
      const here = new URL(location.href);
      const samePage = url.origin === here.origin && url.pathname === here.pathname && url.search === here.search;
      if (/^https?:$/.test(url.protocol) && !samePage) address = url.href;
    } catch {}
  }
  const facts = { role: cut(el.getAttribute("role") || (tag === "a" ? "link" : isField ? (tag === "textarea" ? "text box" : tag === "input" ? el.type + " field" : "text field") : isTick ? type : tag === "select" ? "choice" : tag === "input" ? "button" : tag)), words, named, secret, does: "acts" };
  if (type === "file" && tag === "input") facts.does = "uploads";
  else if (address) { facts.does = "opens"; facts.address = address; }
  else if (tag === "select") { facts.does = "chooses"; facts.choices = Array.from(el.options, (o) => cut(tidy(o.text))).slice(0, ${MAX_CHOICES}); }
  else if (isField) facts.does = "types";
  const isSubmitter = isButton && (el.type === "submit" || el.type === "image");
  if (isSending && el.form && (isSubmitter || facts.does === "types" || facts.does === "chooses")) {
    facts.sends = (${FORM_SEND})(el, el.form, isSubmitter);
    facts.field = cut(el.getAttribute("name") || "");
  }
  if (!secret && (isField || tag === "select") && el.value) facts.value = tidy(tag === "select" ? el.selectedOptions[0]?.text : el.value).slice(0, ${MAX_WORDS_CHARS});
  return facts;
})`;

export const READ_PAGE = `(() => {
  const pick = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem], [role=option], [role=switch], [contenteditable=true], [onclick], summary';
  const facts = ${FACTS};
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05 && r.bottom > 0 && r.top < innerHeight * ${SCREENS_READ}; };
  const all = Array.from(document.querySelectorAll(pick)).filter((el) => !el.disabled && visible(el));
  globalThis.${FOUND} = all.slice(0, ${MAX_CONTROLS});
  return { address: location.href, title: ${TIDY}(document.title).slice(0, ${MAX_WORDS_CHARS}), text: (document.body ? document.body.innerText : "").replace(/\\n{3,}/g, "\\n\\n").slice(0, ${TEXT_CHARS_READ}), controls: globalThis.${FOUND}.map((el) => facts(el, false)), more: all.length > ${MAX_CONTROLS} };
})()`;

const located = (n: number) => `const el = (globalThis.${FOUND} || [])[${n - 1}]; if (!el || !el.isConnected)`;

const seenNow = (isSending: string): string => `JSON.stringify([location.href, (${FACTS})(el, ${isSending})])`;

export const factsOf = (n: number, isSending: boolean): string => `(() => {
  ${located(n)} return null;
  const seen = ${seenNow(String(isSending))};
  globalThis.${ASKED} = { isSending: ${isSending}, seen };
  const [address, control] = JSON.parse(seen);
  return { address, control };
})()`;

export const HELD_PASSWORDS = `(() => {
  const isSecret = ${SECRET_FIELD};
  const held = new Set();
  const note = (text) => { if (text && held.size <= ${MAX_PASSWORDS}) held.add(text.slice(0, ${MAX_PASSWORD_CHARS})); };
  const lookIn = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) lookIn(el.shadowRoot);
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && isSecret(el)) { note(el.value); note(el.defaultValue); }
    }
  };
  lookIn(document);
  for (const [el, text] of globalThis.${TYPED} || []) if (isSecret(el)) note(text);
  return [...held];
})()`;

const readingForms = (press: string): string => `(() => {
  const values = [];
  const note = ({ formData }) => { for (const [, value] of formData) if (typeof value === "string") values.push(value.slice(0, ${MAX_WORDS_CHARS})); };
  addEventListener("formdata", note, true);
  try { ${press} } finally { removeEventListener("formdata", note, true); }
  return { values, passwords: ${HELD_PASSWORDS} };
})()`;

const stillAsAsked = (n: number): string => `${located(n)} return { ok: false, why: "gone" };
  const asked = globalThis.${ASKED};
  if (!asked || asked.seen !== ${seenNow("asked.isSending")}) return { ok: false, why: "changed" };`;

export const clickOn = (n: number): string => `(() => {
  ${stillAsAsked(n)}
  el.scrollIntoView({ block: "center", inline: "center" });
  return { ok: true, read: ${readingForms("el.click();")} };
})()`;

export const typeInto = (n: number, text: string, submit: boolean): string => `(() => {
  ${stillAsAsked(n)}
  const text = ${JSON.stringify(text)};
  (globalThis.${TYPED} ||= []).push([el, text]);
  el.scrollIntoView({ block: "center", inline: "center" });
  el.focus();
  if (el.tagName === "SELECT") {
    const option = Array.from(el.options).find((o) => o.text.replace(/\\s+/g, " ").trim() === text.trim());
    if (!option) return { ok: false, why: "no choice" };
    el.value = option.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    if ("select" in el) el.select();
    else getSelection().selectAllChildren(el);
    document.execCommand(text ? "insertText" : "delete", false, text);
  }
  if (!${submit}) return { ok: true };
  if (el.form) return { ok: true, read: ${readingForms("HTMLFormElement.prototype.requestSubmit.call(el.form);")} };
  return { ok: true, needsEnter: document.activeElement === el };
})()`;

export const scrollBy = (screens: number): string => `window.scrollBy(0, innerHeight * ${screens})`;

export const wholePage = (maxChars: number): string => `document.documentElement.outerHTML.slice(0, ${maxChars + 1})`;

export const wholeText = (maxChars: number): string => `(document.body ? document.body.innerText : "").slice(0, ${maxChars + 1})`;
